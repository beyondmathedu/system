/**
 * Correct student 00196's 2026 Jul/Aug paid rows after Zoho receipt SR-01252.
 *
 * Why:
 *   SR-01097 (2026-07-04) paid Jul Sat 4 lessons = $920.
 *   SR-01252 (2026-08-01) line items:
 *     - "F.3 Math Course (2 Lessons per Week)" / desc "Jul"  9.00 × $210 = $1,890.00
 *     - "F.3 Math Course (2 Lessons per Week)" / desc "Aug"  8.00 × $210 = $1,680.00
 *   The receipt carries a receipt-level discount of $920 labelled
 *   "之前交了" (previously paid) — i.e. the 4 Jul Sat lessons already
 *   settled by SR-01097 are NOT extra lessons; the Jul line's 9 lessons
 *   already include them.
 *
 *   So the correct tuition paid is:
 *     Jul = $1,890 / 9 lessons  (matches the fee sheet's expected $1,890 for 9 slots)
 *     Aug = $1,680 / 8 lessons  (matches the fee sheet's expected $1,680 for 8 slots)
 *
 *   The DB instead held Jul = $4,490 / 21 lessons and Aug = $0, because the
 *   older sync attributed the whole $3,570 receipt to Jul (notes month) and
 *   then also summed SR-01097 on top.
 *
 * Usage:
 *   npx tsx scripts/fix-00196-jul-aug-paid.mjs          # dry-run (default)
 *   npx tsx scripts/fix-00196-jul-aug-paid.mjs --apply  # write to Supabase
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

function loadEnv() {
  for (const f of [".env.local", ".env"]) {
    try {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) process.env[key] = val;
      }
    } catch {
      /* optional */
    }
  }
}

loadEnv();

const apply = process.argv.includes("--apply");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key);

const STUDENT_ID = "00196";
const YEAR = 2026;

/** Target tuition paid rows, derived from Zoho receipt SR-01252. */
const TARGETS = [
  { month: 7, submitted_amount: 1890, submitted_lesson_count: 9 },
  { month: 8, submitted_amount: 1680, submitted_lesson_count: 8 },
];

const { data: student } = await supabase
  .from("students")
  .select("id,name_zh,name_en,grade")
  .eq("id", STUDENT_ID)
  .maybeSingle();

if (!student) {
  console.error(`Student ${STUDENT_ID} not found`);
  process.exit(1);
}

console.log(
  `Target: ${STUDENT_ID} (${student.name_zh} ${student.name_en ?? ""}) grade=${student.grade}\n`,
);

const { data: existing } = await supabase
  .from("student_monthly_fee_records")
  .select("year,month,submitted_amount,submitted_lesson_count,fee_pricing_grade,remarks")
  .eq("student_id", STUDENT_ID)
  .eq("year", YEAR)
  .order("month");

const existingByMonth = new Map((existing ?? []).map((r) => [Number(r.month), r]));

let changed = 0;
for (const t of TARGETS) {
  const before = existingByMonth.get(t.month);
  const beforeAmt = Number(before?.submitted_amount ?? 0) || 0;
  const beforeLs = before?.submitted_lesson_count ?? null;
  if (beforeAmt === t.submitted_amount && beforeLs === t.submitted_lesson_count) {
    console.log(
      `  ${YEAR}-${String(t.month).padStart(2, "0")}: already correct ($${beforeAmt} / ${beforeLs} 堂) — skip`,
    );
    continue;
  }
  changed += 1;
  console.log(
    `  ${YEAR}-${String(t.month).padStart(2, "0")}: $${beforeAmt} / ${beforeLs ?? "-"} 堂  ->  $${t.submitted_amount} / ${t.submitted_lesson_count} 堂`,
  );
  if (apply) {
    const { error } = await supabase.from("student_monthly_fee_records").upsert(
      {
        student_id: STUDENT_ID,
        year: YEAR,
        month: t.month,
        submitted_amount: t.submitted_amount,
        submitted_lesson_count: t.submitted_lesson_count,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "student_id,year,month" },
    );
    if (error) {
      console.error(`  upsert failed: ${error.message}`);
      process.exit(1);
    }
    console.log("    written to Supabase");
  }
}

console.log(
  `\n${apply ? "Applied" : "Dry-run"}: ${changed} row(s) ${apply ? "written" : "would change"}.`,
);
if (!apply && changed > 0) {
  console.log("Re-run with --apply to write.");
}
console.log(
  "Reminder: bump SCHEDULE_CACHE_TAG_FEE_RECORD (or POST /api/revalidate-schedule-cache { scope: 'fee' }) so the fee sheet drops stale Tuition Paid.",
);
