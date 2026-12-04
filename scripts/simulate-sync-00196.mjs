/**
 * End-to-end simulation of the Zoho sync pipeline for student 00196 using the
 * real receipt payloads captured from Zoho Books.
 *
 * Verifies that after the fix, a full sync would write:
 *   Jul = $1,890 / 9 lessons
 *   Aug = $1,680 / 8 lessons
 * (before the fix it wrote Jul = $2,810 / 13 and Aug = $1,680 / 8)
 */
import { readFileSync } from "node:fs";

function loadEnv() {
  for (const f of [".env.local", ".env"]) {
    try {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq <= 0) continue;
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (!process.env[k]) process.env[k] = v;
      }
    } catch {}
  }
}
loadEnv();

const { resolveFeeMonthFromZohoLine } = await import("../src/lib/zohoFeeMonthParse.ts");
const { isTuitionLineItem, isTopUpTuitionLineItem } = await import(
  "../src/lib/zohoTuitionLine.ts"
);
const { buildZohoReceiptTuitionSummary } = await import("../src/lib/zohoReceiptSummary.ts");
const { reconcileStudentTuition } = await import("../src/lib/zohoStudentFeeReconcile.ts");

function parseZohoNumber(v) {
  if (v == null) return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const x = parseFloat(String(v).replace(/,/g, ""));
  return Number.isFinite(x) ? x : NaN;
}
function lineItemAmountHkd(li) {
  for (const key of ["item_total", "amount", "bcy_amount", "line_item_total"]) {
    const n = parseZohoNumber(li[key]);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return 0;
}
function lineItemNetHkd(li) {
  const fromAmount = lineItemAmountHkd(li);
  if (fromAmount > 0) return fromAmount;
  const rate = parseZohoNumber(li.rate);
  const qty = parseZohoNumber(li.quantity);
  if (Number.isFinite(rate) && Number.isFinite(qty) && rate > 0 && qty > 0) {
    return Math.round(rate * qty * 100) / 100;
  }
  return 0;
}
function lineItemLessonCount(li) {
  const qty = parseZohoNumber(li.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return Math.round(qty * 100) / 100;
}

// Real Zoho receipts for 00196 (蔡鴻耀), captured from the Books API.
const receipts = [
  {
    id: "8098153000000643017",
    date: "2026-06-06",
    notes: "",
    discount_total: 0,
    total: 920,
    line_items: [{ name: "F.3 Math Course", description: "Jun Sat", quantity: 4, rate: 230, item_total: 920 }],
  },
  {
    id: "8098153000000814282",
    date: "2026-07-04",
    notes: "",
    discount_total: 0,
    total: 920,
    line_items: [{ name: "F.3 Math Course", description: "Jul Sat", quantity: 4, rate: 230, item_total: 920 }],
  },
  {
    id: "8098153000001027280",
    date: "2026-08-01",
    notes:
      "蔡鴻耀Henry\n\n7月9堂＋8月逢星期六(5堂)＋8月3堂(13，20，27/8)\n＄210×17＝＄3570\n\ntotal\n＄3570－＄920(之前交了)＝＄2650\n\n謝謝",
    discount_total: 920,
    total: 2650,
    line_items: [
      { name: "F.3 Math Course (2 Lessons per Week)", description: "Jul", quantity: 9, rate: 210, item_total: 1890 },
      { name: "F.3 Math Course (2 Lessons per Week)", description: "Aug", quantity: 8, rate: 210, item_total: 1680 },
    ],
  },
  {
    id: "8098153000001315031",
    date: "2026-08-29",
    notes: "",
    discount_total: 0,
    total: 1280,
    line_items: [{ name: "F.4 Math Course", description: "Sep Sat", quantity: 4, rate: 320, item_total: 1280 }],
  },
  {
    id: "8098153000001541015",
    date: "2026-09-26",
    notes: "",
    discount_total: 0,
    total: 2400,
    line_items: [
      { name: "F.4 Math Course (2 Lessons per Week)", description: "Oct Sat", quantity: 5, rate: 300, item_total: 1500 },
      { name: "F.4 Math Course (2 Lessons per Week)", description: "Oct 3,10,17", quantity: 3, rate: 300, item_total: 900 },
    ],
  },
  {
    id: "8098153000002038015",
    date: "2026-11-14",
    notes: "",
    discount_total: 0,
    total: 1280,
    line_items: [{ name: "F.4 Math Course", description: "Nov Sat", quantity: 4, rate: 320, item_total: 1280 }],
  },
];

// --- Reproduce the sync's per-line accumulation (the "before" behaviour) ---
const amountByMonth = new Map();
const lessonsByMonth = new Map();
const summaries = [];

for (const r of receipts) {
  const parsed = [];
  for (const li of r.line_items) {
    if (!isTuitionLineItem(li)) continue;
    let month = resolveFeeMonthFromZohoLine({ lineItem: li, receiptNotes: r.notes });
    if (month == null && isTopUpTuitionLineItem(li)) month = Number(r.date.slice(5, 7));
    if (month == null) continue;
    parsed.push({
      month,
      net: lineItemNetHkd(li),
      gross: lineItemGross(li),
      lessons: lineItemLessonCount(li),
    });
  }
  for (const p of parsed) {
    amountByMonth.set(p.month, (amountByMonth.get(p.month) ?? 0) + p.net);
    lessonsByMonth.set(p.month, (lessonsByMonth.get(p.month) ?? 0) + p.lessons);
  }
  summaries.push(
    buildZohoReceiptTuitionSummary({
      receiptId: r.id,
      date: r.date,
      lines: parsed.map((p) => ({ month: p.month, amount: p.gross, lessons: p.lessons })),
      receipt: r,
    }),
  );
}

function lineItemGross(li) {
  const amount = lineItemAmountHkd(li);
  if (amount > 0) return amount;
  return Math.round((parseZohoNumber(li.rate) || 0) * (parseZohoNumber(li.quantity) || 0) * 100) / 100;
}

console.log("=== BEFORE (naive per-line sum) ===");
for (let m = 6; m <= 12; m++) {
  console.log(
    `  2026-${String(m).padStart(2, "0")}: $${(amountByMonth.get(m) ?? 0).toFixed(2)} / ${lessonsByMonth.get(m) ?? 0} 堂`,
  );
}

// --- Apply the fix ---
const result = reconcileStudentTuition(summaries);
for (const month of result.adjustedMonths) {
  const paid = result.paidByMonth[month];
  if (paid == null) amountByMonth.delete(month);
  else amountByMonth.set(month, paid);
  const lessons = result.lessonsByMonth[month] ?? 0;
  if (lessons > 0) lessonsByMonth.set(month, lessons);
  else lessonsByMonth.delete(month);
}

console.log("\n=== AFTER (with reconciliation) ===");
for (let m = 6; m <= 12; m++) {
  console.log(
    `  2026-${String(m).padStart(2, "0")}: $${(amountByMonth.get(m) ?? 0).toFixed(2)} / ${lessonsByMonth.get(m) ?? 0} 堂`,
  );
}
console.log("\nsuperseded:", result.supersededReceiptIds);
console.log("adjusted months:", result.adjustedMonths);

// Expected tuition (fee sheet) for comparison
const expected = { 6: 920, 7: 1890, 8: 1680, 9: 1280, 10: 2400, 11: 1280 };
console.log("\n=== vs fee sheet expected ===");
for (const [m, exp] of Object.entries(expected)) {
  const paid = amountByMonth.get(Number(m)) ?? 0;
  const diff = Math.abs(paid - exp);
  console.log(
    `  2026-${m.padStart(2, "0")}: paid=$${paid.toFixed(2)} expected=$${exp} ${diff < 0.01 ? "OK" : "MISMATCH"}`,
  );
}
