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

const { getZohoAccessTokenCached } = await import("../src/lib/zohoAccessToken.ts");
const { isTuitionLineItem } = await import("../src/lib/zohoTuitionLine.ts");
const { resolveFeeMonthFromZohoLine } = await import("../src/lib/zohoFeeMonthParse.ts");
const token = await getZohoAccessTokenCached();
const orgId = process.env.ZOHO_ORG_ID;

async function listReceipts(dateStart, dateEnd) {
  const out = [];
  let page = 1;
  while (page <= 40) {
    const url =
      `https://www.zohoapis.com/books/v3/salesreceipts?organization_id=${encodeURIComponent(orgId)}` +
      `&date_start=${dateStart}&date_end=${dateEnd}&per_page=200&page=${page}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Zoho-oauthtoken ${token}` },
      cache: "no-store",
    });
    const json = await resp.json();
    if (json.code !== 0) throw new Error(JSON.stringify(json).slice(0, 300));
    const rows = json.sales_receipts ?? json.salesreceipts ?? [];
    out.push(...rows);
    if (!json.page_context?.has_more_page || rows.length === 0) break;
    page += 1;
    await new Promise((r) => setTimeout(r, 200));
  }
  return out;
}

async function detail(id) {
  const url = `https://www.zohoapis.com/books/v3/salesreceipts/${encodeURIComponent(id)}?organization_id=${encodeURIComponent(orgId)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Zoho-oauthtoken ${token}` },
    cache: "no-store",
  });
  const json = await resp.json();
  return json.sales_receipt_details ?? null;
}

const list = await listReceipts("2026-01-01", "2026-12-31");
console.log("total receipts:", list.length);

let withDiscount = 0;
const discountSamples = [];
const byMonthMulti = [];

for (const r of list) {
  const rid = String(r.sales_receipt_id ?? r.salesreceipt_id ?? "");
  if (!rid) continue;
  const d = await detail(rid);
  if (!d) continue;
  const disc = Number(d.discount_total ?? d.discount_amount ?? 0);
  if (!(disc > 0.005)) continue;
  withDiscount += 1;
  const li = d.line_items ?? [];
  const tuition = li.filter((x) => isTuitionLineItem(x));
  const months = new Set();
  for (const item of tuition) {
    const m = resolveFeeMonthFromZohoLine({ lineItem: item, receiptNotes: d.notes ?? "" });
    if (m) months.add(m);
  }
  const rec = {
    receipt_number: d.receipt_number,
    date: d.date,
    discount: disc,
    sub_total: d.sub_total,
    total: d.total,
    tuitionLines: tuition.length,
    months: [...months].sort((a, b) => a - b),
    notes: String(d.notes ?? "").slice(0, 120),
  };
  discountSamples.push(rec);
  if (months.size > 1) byMonthMulti.push(rec);
  await new Promise((x) => setTimeout(x, 120));
}

console.log("receipts with discount:", withDiscount);
console.log("\n=== multi-month tuition lines WITH discount ===");
for (const r of byMonthMulti) console.log(JSON.stringify(r));
console.log("\n=== count single-month with discount ===");
console.log(discountSamples.length - byMonthMulti.length);
console.log("\n=== sample of single-month discount receipts ===");
for (const r of discountSamples.filter((x) => x.months.length <= 1).slice(0, 15)) {
  console.log(JSON.stringify(r));
}
