import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { getViewerContext } from "@/lib/authz";
import { gradeForFeePricing, sumSlotTuitionHkdByLessonCount } from "@/lib/studentFeePricingGrade";
import {
  loadStudentFeeTierSettingsAdmin,
  resolveFeeTierSettingsForStudent,
} from "@/lib/studentFeeTierSettings";
import { SCHEDULE_CACHE_EXPIRE_PROFILE, SCHEDULE_CACHE_TAG_FEE_RECORD } from "@/lib/scheduleCacheTags";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import {
  resolveFeeMonthFromZohoLine,
  zohoLineItemDescriptionText,
} from "@/lib/zohoFeeMonthParse";
import { resolveFeeYearFromReceiptDate } from "@/lib/zohoFeeYearResolve";
import {
  isTopUpTuitionLineItem,
  isTuitionLineItem as isTuitionLineItemLib,
  resolveTopUpLessonCount,
} from "@/lib/zohoTuitionLine";
import {
  buildZohoReceiptTuitionSummary,
  getCachedZohoReceiptSummaries,
  setCachedZohoReceiptSummaries,
  zohoReceiptSummariesFromWire,
  zohoReceiptSummariesToWire,
  zohoReceiptSummaryCacheKey,
  type ZohoReceiptSummariesByStudent,
  type ZohoReceiptTuitionSummary,
} from "@/lib/zohoReceiptSummary";
import { reconcileStudentTuition } from "@/lib/zohoStudentFeeReconcile";
import { buildZohoSyncWindow } from "@/lib/zohoSyncWindow";
import { PICKER_MAX_YEAR, PICKER_MIN_YEAR } from "@/lib/pickerYearBounds";
import { getZohoAccessTokenCached } from "@/lib/zohoAccessToken";
import {
  getCachedZohoReceiptList,
  setCachedZohoReceiptList,
  zohoReceiptListCacheKey,
  type CachedZohoReceipt,
} from "@/lib/zohoReceiptListCache";
import {
  mergeZohoBatchTotals,
  monthAmountMapFromKeyMap,
  parseYearMonthKey,
  type MonthAmountMap,
} from "@/lib/zohoSyncAccumulate";

type ZohoSalesReceipt = {
  sales_receipt_id?: string;
  salesreceipt_id?: string;
  date?: string;
  receipt_date?: string;
  customer_id?: string;
  customer_name?: string;
  customer_name_formatted?: string;
  company_name?: string;
  notes?: string;
  note?: string;
  /** Receipt-level discount (Zoho `discount_total` / `discount_amount`). */
  discount_total?: number | string;
  discount_amount?: number | string;
  discount?: number | string;
  /** Discount description, e.g. "之前交了" / "新生二人同行首月減". */
  discount_description?: string;
  adjustment_description?: string;
  /** Receipt total actually collected (HKD). */
  total?: number | string;
  bcy_total?: number | string;
  sub_total?: number | string;
  line_items?: Array<{
    name?: string;
    item_name?: string;
    description?: string;
    quantity?: number | string;
    [key: string]: unknown;
  }>;
};

type ZohoSalesReceiptListResponse = {
  code?: number;
  salesreceipts?: ZohoSalesReceipt[];
  sales_receipts?: ZohoSalesReceipt[];
  page_context?: { has_more_page?: boolean };
};
type ZohoSalesReceiptDetailResponse = {
  code?: number;
  message?: string;
  sales_receipt?: ZohoSalesReceipt;
  salesreceipt?: ZohoSalesReceipt;
  sales_receipt_details?: ZohoSalesReceipt;
};
type SyncRequestBody = {
  year?: number;
  month?: number;
  studentIds?: string[];
  idOnly?: boolean;
  /** When false, use 1 Jan → target month + 1. Default / UI Sync: whole calendar year. */
  fullYear?: boolean;
  /** Slice matched receipts for detail fetch (client loops until done). */
  detailOffset?: number;
  detailBatchSize?: number;
  /**
   * Zoho totals from earlier batches in this Sync run (studentId → month → value).
   * Intermediate batches do not write DB; the final batch merges this with its own
   * deltas and replaces the year in one shot so a mid-sync abort cannot wipe paid.
   */
  priorAccumulatedAmounts?: MonthAmountMap;
  priorAccumulatedLessons?: MonthAmountMap;
  /**
   * Per-student receipt summaries from earlier batches in this Sync run, so the
   * final batch can reconcile cross-receipt discounts ("之前交了") against the
   * earlier receipt they supersede.
   */
  priorReceiptSummaries?: ZohoReceiptSummariesByStudent;
};

type StudentNameRow = {
  id: string;
  name_zh: string | null;
  name_en: string | null;
  nickname_en: string | null;
  grade: string | null;
};
type ExistingFeeRow = {
  student_id: string;
  year: number;
  month: number;
  submitted_amount: number | null;
  submitted_lesson_count: number | null;
  lesson_unit_price: number | null;
  fee_pricing_grade: string | null;
};

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function extractBillToCode(raw: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const m = s.match(/\b\d{2,6}\b/);
  if (!m) return null;
  return m[0];
}

function studentIdFromBillToCode(code: string, studentIdSet: Set<string>): string | null {
  const n = Number(code);
  if (!Number.isFinite(n) || n <= 0) return null;
  const raw = String(Math.trunc(n));
  const candidates = [raw.padStart(5, "0"), raw.padStart(4, "0"), raw.padStart(3, "0"), raw];
  for (const c of candidates) {
    if (studentIdSet.has(c)) return c;
  }
  return null;
}

/** Zoho 行 quantity＝已繳堂數（括號提示）；UI Amount 欄（item_total / amount）＝ Tuition Paid。 */
function parseZohoNumber(v: unknown): number {
  if (v == null) return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const x = parseFloat(String(v).replace(/,/g, ""));
  return Number.isFinite(x) ? x : NaN;
}

/**
 * Zoho Books line "Amount" column — prefer this over rate×qty / receipt-level
 * discount allocation so Tuition Paid matches what staff see on the receipt.
 */
function lineItemAmountHkd(li: Record<string, unknown>): number {
  for (const key of ["item_total", "amount", "bcy_amount", "line_item_total"]) {
    const n = parseZohoNumber(li[key]);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return 0;
}

function lineItemDescriptionText(li: Record<string, unknown>): string {
  return zohoLineItemDescriptionText(li);
}

/**
 * F.1–F.6 / P.1–P.6 課程行（含 "Math Course"）＋「學費」字眼行（補交學費）；
 * 排除文具。詳見 @/lib/zohoTuitionLine。
 */
function isTuitionLineItem(li: Record<string, unknown>): boolean {
  return isTuitionLineItemLib(li);
}

function tuitionLineGrossFromItems(
  lineItems: Array<NonNullable<ZohoSalesReceipt["line_items"]>[number]>,
): number {
  let gross = 0;
  for (const li of lineItems) {
    const liRec = li as Record<string, unknown>;
    if (!isTuitionLineItem(liRec)) continue;
    gross += lineItemGrossHkd(liRec);
  }
  return Math.round(gross * 100) / 100;
}

/** List API 常缺折扣後 total；有課程行就拉 detail 取實收 Total HKD。 */
function shouldFetchReceiptDetail(
  receiptId: string,
  lineItems: Array<NonNullable<ZohoSalesReceipt["line_items"]>[number]>,
  receiptNet: number,
): boolean {
  if (!receiptId) return false;
  if (lineItems.length === 0 || receiptNet <= 0) return true;
  const tuitionGross = tuitionLineGrossFromItems(lineItems);
  if (tuitionGross > 0) return true;
  return false;
}

function matchStudentIdFromReceipt(
  r: ZohoSalesReceipt,
  studentIdSet: Set<string>,
  byName: Map<string, string>,
  idOnly: boolean,
  narrowStudents?: StudentNameRow[],
): string | null {
  for (const field of [r.company_name, r.customer_name, r.customer_name_formatted]) {
    const code = extractBillToCode(String(field ?? ""));
    if (!code) continue;
    const sid = studentIdFromBillToCode(code, studentIdSet);
    if (sid) return sid;
  }

  const keyA = normalizeName(String(r.customer_name ?? ""));
  const keyB = normalizeName(String(r.customer_name_formatted ?? ""));

  if (!idOnly) {
    return byName.get(keyA) ?? byName.get(keyB) ?? null;
  }

  if (!narrowStudents?.length) return null;
  const byId = byName.get(keyA) ?? byName.get(keyB);
  if (byId) return byId;

  const blob = normalizeName(
    [r.customer_name, r.customer_name_formatted, r.company_name]
      .map((x) => String(x ?? ""))
      .join(" "),
  );
  if (!blob) return null;

  let found: string | null = null;
  for (const s of narrowStudents) {
    const id = String(s.id ?? "").trim();
    if (!id || !studentIdSet.has(id)) continue;
    const idNorm = normalizeName(id);
    const zh = normalizeName(String(s.name_zh ?? ""));
    const nick = normalizeName(String(s.nickname_en ?? ""));
    const en = normalizeName(String(s.name_en ?? ""));

    if (idNorm && blob.includes(idNorm)) {
      if (found && found !== id) return null;
      found = id;
      continue;
    }
    if (zh.length >= 2 && blob.includes(zh)) {
      if (!nick || blob.includes(nick) || blob.includes(idNorm)) {
        if (found && found !== id) return null;
        found = id;
        continue;
      }
    }
    const alias = nick || en;
    if (alias.length >= 4 && blob.includes(alias)) {
      if (found && found !== id) return null;
      found = id;
    }
  }
  return found;
}

function lineItemLessonCount(li: Record<string, unknown>): number {
  const qty = parseZohoNumber(li.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return Math.round(qty * 100) / 100;
}

/** Receipt header Total HKD（折扣後實收）。 */
function receiptTotalHkd(receipt: Record<string, unknown>): number {
  const total = parseZohoNumber(receipt.total ?? receipt.bcy_total ?? receipt.grand_total);
  const subTotal = parseZohoNumber(receipt.sub_total ?? receipt.bcy_sub_total);
  const discount = parseZohoNumber(
    receipt.discount_total ?? receipt.discount_amount ?? receipt.total_discount ?? receipt.discount,
  );
  if (Number.isFinite(total) && total > 0) {
    if (
      Number.isFinite(subTotal) &&
      Number.isFinite(discount) &&
      discount > 0 &&
      Math.abs(subTotal - discount - total) < 0.02
    ) {
      return Math.round(total * 100) / 100;
    }
    return Math.round(total * 100) / 100;
  }
  if (Number.isFinite(subTotal) && Number.isFinite(discount) && discount > 0 && subTotal > discount) {
    return Math.round((subTotal - discount) * 100) / 100;
  }
  if (Number.isFinite(subTotal) && subTotal > 0) {
    return Math.round(subTotal * 100) / 100;
  }
  return 0;
}

/** Line gross before receipt-level discount (Amount column, else rate×qty). */
function lineItemGrossHkd(li: Record<string, unknown>): number {
  const fromAmount = lineItemAmountHkd(li);
  if (fromAmount > 0) return fromAmount;
  const rate = parseZohoNumber(li.rate);
  const qty = parseZohoNumber(li.quantity);
  if (Number.isFinite(rate) && Number.isFinite(qty) && rate > 0 && qty > 0) {
    return Math.round(rate * qty * 100) / 100;
  }
  return 0;
}

/**
 * Line net for Tuition Paid: always prefer Zoho Amount column.
 * Do not scale Amount by receipt Total — paid must match the line Amount.
 */
function lineItemNetHkd(li: Record<string, unknown>): number {
  const fromAmount = lineItemAmountHkd(li);
  if (fromAmount > 0) return fromAmount;
  const rate = parseZohoNumber(li.rate);
  const qty = parseZohoNumber(li.quantity);
  if (Number.isFinite(rate) && Number.isFinite(qty) && rate > 0 && qty > 0) {
    const gross = Math.round(rate * qty * 100) / 100;
    const discount = parseZohoNumber(li.discount_amount ?? li.discount);
    if (Number.isFinite(discount) && discount > 0 && gross > discount) {
      return Math.round((gross - discount) * 100) / 100;
    }
    return gross;
  }
  return 0;
}

function lineItemLessonCountWithFallback(li: Record<string, unknown>, receiptNotes: string): number {
  const qty = lineItemLessonCount(li);
  if (qty > 0) return qty;
  const blob = [receiptNotes, lineItemDescriptionText(li), JSON.stringify(li)].join(" ");
  const zh = /(\d+(?:\.\d+)?)\s*堂/.exec(blob);
  if (zh) return Math.round(Number(zh[1]) * 100) / 100;
  const en = /\bqty\b[^0-9]*(\d+(?:\.\d+)?)/i.exec(blob);
  if (en) return Math.round(Number(en[1]) * 100) / 100;
  return 0;
}

async function getZohoAccessToken(): Promise<string> {
  return getZohoAccessTokenCached();
}

function receiptDateYear(receipt: Record<string, unknown>): number | null {
  const d = String(receipt.date ?? receipt.receipt_date ?? "").trim();
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(d);
  return m ? Number(m[1]) : null;
}

function monthFromReceiptDate(receipt: Record<string, unknown>, targetYear: number): number | null {
  const d = String(receipt.date ?? receipt.receipt_date ?? "").trim();
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(d);
  if (!m) return null;
  if (Number(m[1]) !== targetYear) return null;
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12 ? mo : null;
}

/** Smaller = closer to the fee sheet month (used to prioritize Zoho detail fetches). */
function receiptMonthDistance(
  receipt: { date?: string; receipt_date?: string },
  year: number,
  targetMonth: number,
): number {
  const d = String(receipt.date ?? receipt.receipt_date ?? "").trim();
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(d);
  if (!m) return 10_000;
  return Math.abs((Number(m[1]) - year) * 12 + (Number(m[2]) - targetMonth));
}

async function fetchAllReceipts(
  accessToken: string,
  orgId: string,
  dateStart: string,
  dateEnd: string,
): Promise<ZohoSalesReceipt[]> {
  const cacheKey = zohoReceiptListCacheKey(orgId, dateStart, dateEnd);
  const cached = getCachedZohoReceiptList(cacheKey);
  if (cached) {
    return cached as ZohoSalesReceipt[];
  }

  const out: ZohoSalesReceipt[] = [];
  let page = 1;
  while (page <= 25) {
    const url =
      `https://www.zohoapis.com/books/v3/salesreceipts?organization_id=${encodeURIComponent(orgId)}` +
      `&date_start=${dateStart}&date_end=${dateEnd}&per_page=200&page=${page}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
      cache: "no-store",
    });
    const json = (await resp.json()) as ZohoSalesReceiptListResponse;
    if (json.code === 45) {
      throw new Error("ZOHO_RATE_LIMIT_EXCEEDED");
    }
    if (!resp.ok || json.code !== 0) {
      const blob = JSON.stringify(json).toLowerCase();
      if (blob.includes("too many requests") || blob.includes("access denied")) {
        throw new Error("ZOHO_BOOKS_RATE_LIMITED");
      }
      throw new Error(`Zoho salesreceipts error: ${JSON.stringify(json)}`);
    }
    const rows = (json.sales_receipts ?? json.salesreceipts ?? []) as ZohoSalesReceipt[];
    out.push(...rows);
    const hasMore = Boolean(json.page_context?.has_more_page);
    if (!hasMore || rows.length === 0) break;
    page += 1;
    // Soft-pace list pagination — full-year Sync used to re-hit this every batch.
    await new Promise((r) => setTimeout(r, 250));
  }
  setCachedZohoReceiptList(cacheKey, out as CachedZohoReceipt[]);
  return out;
}

async function fetchReceiptDetail(
  accessToken: string,
  orgId: string,
  receiptId: string,
): Promise<{ receipt: ZohoSalesReceipt | null; errorCode?: number; errorMessage?: string }> {
  const url = `https://www.zohoapis.com/books/v3/salesreceipts/${encodeURIComponent(receiptId)}?organization_id=${encodeURIComponent(orgId)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    cache: "no-store",
  });
  const rawText = await resp.text();
  let json: ZohoSalesReceiptDetailResponse | null = null;
  try {
    json = JSON.parse(rawText) as ZohoSalesReceiptDetailResponse;
  } catch {
    return {
      receipt: null,
      errorCode: resp.status,
      errorMessage: `non_json_response:${rawText.slice(0, 180)}`,
    };
  }
  if (json.code === 45) {
    throw new Error("ZOHO_RATE_LIMIT_EXCEEDED");
  }
  if (!resp.ok || json.code !== 0) {
    return {
      receipt: null,
      errorCode: Number(json.code ?? resp.status ?? -1),
      errorMessage: String(json.message ?? `http_${resp.status}`),
    };
  }
  const receipt = json.sales_receipt ?? json.salesreceipt ?? json.sales_receipt_details ?? null;
  if (!receipt) {
    return {
      receipt: null,
      errorCode: Number(json.code ?? resp.status ?? -1),
      errorMessage: `missing_receipt_key:${Object.keys(json).join(",")}`,
    };
  }
  return { receipt };
}

function pickLineItems(
  receipt: ZohoSalesReceipt | null | undefined,
): Array<NonNullable<ZohoSalesReceipt["line_items"]>[number]> {
  if (!receipt || typeof receipt !== "object") return [];
  const raw = receipt as ZohoSalesReceipt & { lineitems?: ZohoSalesReceipt["line_items"] };
  if (Array.isArray(raw.line_items)) return raw.line_items;
  if (Array.isArray(raw.lineitems)) return raw.lineitems;
  return [];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const i = cursor;
      cursor += 1;
      if (i >= items.length) return;
      result[i] = await worker(items[i], i);
    }
  }
  const jobs = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => run());
  await Promise.all(jobs);
  return result;
}

export async function POST(request: Request) {
  const viewer = await getViewerContext();
  if (!viewer.userId) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (viewer.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as SyncRequestBody;
    const sheetYear = Number(body?.year);
    if (
      !Number.isFinite(sheetYear) ||
      sheetYear < PICKER_MIN_YEAR ||
      sheetYear > PICKER_MAX_YEAR
    ) {
      return NextResponse.json({ ok: false, error: "invalid_year" }, { status: 400 });
    }
    // A sync for sheet 2027/01 can legitimately write Dec 2026 paid amounts
    // (receipts dated Jan 2027 paying "Dec" tuition) and clear stale months
    // in either neighbouring calendar year.
    const crossYearUpsertYears = [sheetYear - 1, sheetYear, sheetYear + 1];
    const upsertYearsSet = new Set(crossYearUpsertYears);
    const targetMonth = Number(body?.month);
    if (!Number.isFinite(targetMonth) || targetMonth < 1 || targetMonth > 12) {
      return NextResponse.json({ ok: false, error: "invalid_month" }, { status: 400 });
    }
    const idOnly = Boolean(body?.idOnly);
    const requestedStudentIds = Array.isArray(body?.studentIds)
      ? Array.from(
          new Set(
            body.studentIds
              .map((v) => String(v ?? "").trim())
              .filter(Boolean),
          ),
        )
      : null;
    const orgId = process.env.ZOHO_ORG_ID ?? "";
    if (!orgId) {
      return NextResponse.json({ ok: false, error: "missing_org_id" }, { status: 500 });
    }

    const admin = getSupabaseAdmin();
    let studentsQuery = admin.from("students").select("id, name_zh, name_en, nickname_en, grade");
    if (requestedStudentIds && requestedStudentIds.length > 0) {
      studentsQuery = studentsQuery.in("id", requestedStudentIds);
    }
    const { data: students, error: stErr } = await studentsQuery.returns<StudentNameRow[]>();
    if (stErr) {
      return NextResponse.json({ ok: false, error: stErr.message }, { status: 500 });
    }

    const narrowNameMatch = Boolean(requestedStudentIds?.length);
    const narrowStudents = narrowNameMatch ? (students ?? []) : undefined;

    const byName = new Map<string, string>();
    const studentIdSet = new Set<string>();
    const gradeByStudentId = new Map<string, string>();
    for (const s of students ?? []) {
      const id = String(s.id ?? "").trim();
      if (!id) continue;
      studentIdSet.add(id);
      gradeByStudentId.set(id, String(s.grade ?? "").trim());
      if (idOnly && !narrowNameMatch) continue;
      const zh = String(s.name_zh ?? "").trim();
      const en = String(s.name_en ?? "").trim();
      const nick = String(s.nickname_en ?? "").trim();
      const variants = [
        id,
        zh,
        en,
        nick,
        `${zh} ${en}`,
        `${zh} ${nick}`,
        `${zh}${en}`,
        `${zh}${nick}`,
        `${zh} (${id})`,
        `${zh}${nick} (${id})`,
      ];
      for (const v of variants) {
        const key = normalizeName(v);
        if (key) byName.set(key, id);
      }
    }

    const accessToken = await getZohoAccessToken();
    // Default / UI Sync: full calendar year so Jul-dated "Aug Fri" lines are always included.
    // fullYear:false keeps the shorter 1 Jan → target+1 window.
    const widenWindow = body?.fullYear !== false;
    const { dateStart, dateEnd } = buildZohoSyncWindow(sheetYear, targetMonth, widenWindow);
    const receipts = await fetchAllReceipts(accessToken, orgId, dateStart, dateEnd);
    let detailCalls = 0;
    let skippedDetailByLimit = 0;
    let detailFetchSuccess = 0;
    let detailFetchEmpty = 0;
    let detailFetchError = 0;
    const detailErrorSamples: string[] = [];

    const lessonsByStudentYearMonth = new Map<string, number>();
    const amountByStudentYearMonth = new Map<string, number>();
    /** Per-student receipt summaries (with receipt-level discounts) for cross-receipt reconciliation. */
    const receiptSummariesByStudentId = new Map<string, ZohoReceiptTuitionSummary[]>();
    /** Debug samples of receipts superseded by a "之前交了" discount. */
    const supersededReceiptSamples: string[] = [];
    let unmatchedReceipts = 0;
    let parsedMonthLineItems = 0;
    let totalLineItems = 0;
    let skippedZeroQuantity = 0;
    let skippedNonCourseLineItems = 0;
    let skippedNoMonthLineItems = 0;
    let detailFetchPreDiscount = 0;
    const zohoMatchedKeys = new Set<string>();
    const zohoMissingNetKeys = new Set<string>();
    /** Student IDs that matched ≥1 receipt this run — rebuild their year from Zoho. */
    const touchedStudentIds = new Set<string>();
    /**
     * Receipt-date months that got no tuition lines after Item & Description parsing
     * (e.g. Jul-dated receipt whose only line is "Aug Fri"). Clear stale paid cells.
     */
    const staleReceiptDateKeys = new Set<string>();

    const matchedReceipts: Array<{ receipt: ZohoSalesReceipt; studentId: string }> = [];
    /** List API can repeat the same receipt; never sum a sales_receipt_id twice. */
    const seenMatchedReceiptIds = new Set<string>();
    for (const r of receipts) {
      const studentId = matchStudentIdFromReceipt(
        r,
        studentIdSet,
        byName,
        idOnly,
        narrowStudents,
      );
      if (!studentId) {
        unmatchedReceipts += 1;
        continue;
      }
      const rid = String(r.sales_receipt_id ?? r.salesreceipt_id ?? "").trim();
      if (rid) {
        if (seenMatchedReceiptIds.has(rid)) continue;
        seenMatchedReceiptIds.add(rid);
      }
      touchedStudentIds.add(studentId);
      matchedReceipts.push({ receipt: r, studentId });
    }

    // List API returns no line items; detail fetches are batched so the browser can
    // loop without timing out (~1500 receipts × detail). Prefer receipts near the sheet month.
    // Tie-break by date then id so detailOffset resume stays stable for the same targetMonth.
    matchedReceipts.sort((a, b) => {
      const da = receiptMonthDistance(a.receipt, sheetYear, targetMonth);
      const db = receiptMonthDistance(b.receipt, sheetYear, targetMonth);
      if (da !== db) return da - db;
      const dateCmp = String(b.receipt.date ?? "").localeCompare(String(a.receipt.date ?? ""));
      if (dateCmp !== 0) return dateCmp;
      const idA = String(a.receipt.sales_receipt_id ?? a.receipt.salesreceipt_id ?? "");
      const idB = String(b.receipt.sales_receipt_id ?? b.receipt.salesreceipt_id ?? "");
      return idA.localeCompare(idB);
    });

    const batching = body?.detailOffset != null || body?.detailBatchSize != null;
    const detailOffset = batching ? Math.max(0, Math.floor(Number(body?.detailOffset ?? 0)) || 0) : 0;
    const detailBatchSize = batching
      ? Math.min(80, Math.max(30, Math.floor(Number(body?.detailBatchSize ?? 60)) || 60))
      : matchedReceipts.length;
    const batchReceipts = matchedReceipts.slice(detailOffset, detailOffset + detailBatchSize);
    const nextDetailOffset = detailOffset + batchReceipts.length;
    const syncDone = nextDetailOffset >= matchedReceipts.length;

    const maxDetailCalls = Math.max(batchReceipts.length + 10, 50);
    const withItems = await mapWithConcurrency(batchReceipts, 3, async ({ receipt, studentId }) => {
      let activeReceipt: Record<string, unknown> = receipt as Record<string, unknown>;
      let lineItems = pickLineItems(receipt);
      const receiptId = String(receipt.sales_receipt_id ?? receipt.salesreceipt_id ?? "").trim();
      let receiptNet = receiptTotalHkd(activeReceipt);
      const needsDetail = shouldFetchReceiptDetail(receiptId, lineItems, receiptNet);
      if (needsDetail && lineItems.length > 0 && receiptNet > 0) {
        detailFetchPreDiscount += 1;
      }
      if (needsDetail) {
        if (detailCalls >= maxDetailCalls) {
          skippedDetailByLimit += 1;
        } else {
          detailCalls += 1;
          const detail = await fetchReceiptDetail(accessToken, orgId, receiptId);
          if (detail.receipt) {
            detailFetchSuccess += 1;
            activeReceipt = detail.receipt as Record<string, unknown>;
            lineItems = pickLineItems(detail.receipt);
            receiptNet = receiptTotalHkd(activeReceipt);
            if (!lineItems.length) detailFetchEmpty += 1;
          } else {
            detailFetchError += 1;
            if (detailErrorSamples.length < 5) {
              detailErrorSamples.push(
                `${receiptId}:${String(detail.errorCode ?? "unknown")}:${String(detail.errorMessage ?? "detail_failed")}`,
              );
            }
          }
        }
      }
      return { studentId, lineItems, receiptNet, activeReceipt, detailFetched: needsDetail && detailCalls > 0 };
    });

    for (const { studentId, lineItems, receiptNet, activeReceipt } of withItems) {
      type ParsedLine = { year: number; month: number; lessonCount: number; gross: number; net: number };
      const parsed: ParsedLine[] = [];
      let nonMathGross = 0;
      const receiptNotes = String(activeReceipt.notes ?? activeReceipt.note ?? "");
      const receiptMonthFallback = monthFromReceiptDate(activeReceipt, sheetYear);

      for (const li of lineItems) {
        totalLineItems += 1;
        const liRec = li as Record<string, unknown>;
        if (!isTuitionLineItem(liRec)) {
          skippedNonCourseLineItems += 1;
          nonMathGross += lineItemGrossHkd(liRec);
          continue;
        }
        // Month ONLY from Item & Description (or receipt notes) — never receipt date.
        let month = resolveFeeMonthFromZohoLine({
          lineItem: liRec,
          receiptNotes,
        });
        // 補交學費行冇月份（item 名淨係「補交學費」）→ 用收據日期月份。
        // 補交通常就係交當月／上月欠費，收據日期係最合理嘅歸屬。
        if (month == null && isTopUpTuitionLineItem(liRec)) {
          month = receiptMonthFallback;
        }
        if (month == null) {
          skippedNoMonthLineItems += 1;
          continue;
        }
        // Resolve calendar year from the receipt date relative to the school
        // academic year (Sep–Aug). Jan 2027 "Dec" → Dec 2026, Dec 2026 "1月" → Jan 2027.
        const year = resolveFeeYearFromReceiptDate(activeReceipt, month, sheetYear);
        const key = `${studentId}:${year}:${month}`;
        parsedMonthLineItems += 1;
        // Tuition Paid = Zoho Amount column (not receipt Total / discount allocation).
        const gross = lineItemGrossHkd(liRec);
        const net = lineItemNetHkd(liRec);
        // 補交學費行嘅 quantity 係「一筆補交」唔係堂數 → 由收據備註推堂數。
        const lessonCount = isTopUpTuitionLineItem(liRec)
          ? resolveTopUpLessonCount({
              receiptNotes,
              month,
              fallbackQty: lineItemLessonCount(liRec),
            })
          : lineItemLessonCountWithFallback(liRec, receiptNotes);
        const lessons = lessonCount ?? 0;
        if (lessons <= 0 && gross <= 0 && net <= 0) {
          skippedZeroQuantity += 1;
          continue;
        }
        parsed.push({ year, month, lessonCount: lessons, gross, net });
        zohoMatchedKeys.add(key);
      }

      // If every tuition line landed on a different month than the receipt date,
      // mark receipt-date month stale so full-year rebuild can clear wrong cells.
      if (parsed.length > 0 && receiptMonthFallback) {
        const resolvedMonths = new Set(parsed.map((row) => row.month));
        if (!resolvedMonths.has(receiptMonthFallback)) {
          const receiptYear = receiptDateYear(activeReceipt) ?? sheetYear;
          staleReceiptDateKeys.add(`${studentId}:${receiptYear}:${receiptMonthFallback}`);
        }
      }

      const totalNet = parsed.reduce((s, r) => s + r.net, 0);
      const mathOnlyNet =
        receiptNet > 0 ? Math.max(0, Math.round((receiptNet - nonMathGross) * 100) / 100) : 0;
      if (parsed.length > 0 && mathOnlyNet <= 0 && totalNet <= 0) {
        for (const row of parsed) {
          zohoMissingNetKeys.add(`${studentId}:${row.year}:${row.month}`);
        }
      }

      // Tuition Paid = each line's Amount. Do not scale by receipt Total.
      for (const row of parsed) {
        const paid = row.net;
        const key = `${studentId}:${row.year}:${row.month}`;
        if (row.lessonCount > 0) {
          lessonsByStudentYearMonth.set(key, (lessonsByStudentYearMonth.get(key) ?? 0) + row.lessonCount);
        }
        if (paid > 0) {
          amountByStudentYearMonth.set(key, (amountByStudentYearMonth.get(key) ?? 0) + paid);
        }
      }

      // Keep a per-receipt summary so a receipt-level discount ("之前交了") can
      // supersede the earlier receipt it paid for. Without this, July gets both
      // the earlier receipt AND the later receipt's Jul line → paid > due.
      if (parsed.length > 0) {
        const receiptId = String(
          activeReceipt.sales_receipt_id ?? activeReceipt.salesreceipt_id ?? "",
        );
        const summary = buildZohoReceiptTuitionSummary({
          receiptId: receiptId || `${studentId}:${receiptMonthFallback ?? 0}:${parsed.length}`,
          date: String(activeReceipt.date ?? activeReceipt.receipt_date ?? ""),
          lines: parsed.map((row) => ({
            year: row.year,
            month: row.month,
            amount: row.gross,
            lessons: row.lessonCount,
          })),
          receipt: activeReceipt,
        });
        const list = receiptSummariesByStudentId.get(studentId) ?? [];
        list.push(summary);
        receiptSummariesByStudentId.set(studentId, list);
      }
    }

    const batchDeltaAmounts = monthAmountMapFromKeyMap(amountByStudentYearMonth, sheetYear);
    const batchDeltaLessons = monthAmountMapFromKeyMap(lessonsByStudentYearMonth, sheetYear);

    /**
     * Receipt-level "之前交了" discounts supersede the earlier receipt they paid
     * for. Reconcile across ALL receipts seen so far (prior batches + this one)
     * so the affected month is not counted twice.
     *
    /**
     * Returns per-student-year-month corrected values; only students whose
     * receipts were superseded are affected. Keys use `studentId:year:month`.
     */
    const computeReceiptReconciliation = (
      allSummaries: Map<string, ZohoReceiptTuitionSummary[]>,
    ): Map<string, { paid: number | null; lessons: number }> => {
      const adjustments = new Map<string, { paid: number | null; lessons: number }>();
      for (const [studentId, summaries] of allSummaries) {
        if (!summaries?.length) continue;
        const result = reconcileStudentTuition(summaries);
        if (result.supersededReceiptIds.length === 0) continue;
        for (const key of result.adjustedYearMonths) {
          const [yStr, mStr] = key.split(":");
          const adjustedYear = Number(yStr);
          const month = Number(mStr);
          adjustments.set(`${studentId}:${key}`, {
            paid: result.paidByYearMonth[adjustedYear]?.[month] ?? null,
            lessons: result.lessonsByYearMonth[adjustedYear]?.[month] ?? 0,
          });
        }
        supersededReceiptSamples.push(
          `${studentId}:${result.supersededReceiptIds.join(",")}→${result.adjustedYearMonths.join(",")}`,
        );
      }
      return adjustments;
    };

    /** Merge prior batches' receipt summaries with this batch's. */
    const mergeReceiptSummaries = (): Map<string, ZohoReceiptTuitionSummary[]> => {
      const merged = zohoReceiptSummariesFromWire(body?.priorReceiptSummaries);
      for (const [studentId, list] of receiptSummariesByStudentId) {
        const existing = merged.get(studentId) ?? [];
        const byId = new Map<string, ZohoReceiptTuitionSummary>();
        for (const s of existing) byId.set(s.receiptId, s);
        for (const s of list) byId.set(s.receiptId, s);
        merged.set(studentId, [...byId.values()]);
      }
      return merged;
    };

    /**
     * Server-side cache of receipt summaries for this sync run. The browser
     * only has to carry them when this cache is cold (e.g. a resumed sync after
     * a server restart), which keeps the per-batch payload small.
     */
    const summaryCacheKey = zohoReceiptSummaryCacheKey({
      year: sheetYear,
      month: targetMonth,
      studentScope: requestedStudentIds?.length
        ? requestedStudentIds.slice().sort().join(",")
        : "all",
    });
    const cachedSummaries = getCachedZohoReceiptSummaries(summaryCacheKey);
    if (cachedSummaries) {
      for (const [studentId, list] of cachedSummaries) {
        receiptSummariesByStudentId.set(studentId, list);
      }
    }

    /** Persist the accumulated summaries so the next batch sees them. */
    const persistSummaryCache = () => {
      const merged = mergeReceiptSummaries();
      setCachedZohoReceiptSummaries(summaryCacheKey, merged);
      return merged;
    };

    if (batching && skippedDetailByLimit > 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            `今日 Zoho 查詢額度不足，尚有 ${skippedDetailByLimit} 張收據未讀詳情。已繳金額未改動，請稍後再 Sync。`,
          syncDone: false,
          deferredWrite: true,
          detailOffset,
          nextDetailOffset,
          matchedReceiptTotal: matchedReceipts.length,
          batchDeltaByStudentMonth: batchDeltaAmounts,
          batchDeltaLessonCountByStudentMonth: batchDeltaLessons,
          receiptSummariesByStudent: zohoReceiptSummariesToWire(persistSummaryCache()),
        },
        { status: 429 },
      );
    }

    // Intermediate batches only return deltas — never touch DB. A mid-sync abort then
    // leaves existing Tuition Paid intact instead of wiping months that were not yet
    // re-fetched.
    if (batching && !syncDone) {
      return NextResponse.json({
        ok: true,
        syncWindow: { dateStart, dateEnd },
        fetchedReceipts: receipts.length,
        syncedRows: 0,
        unmatchedReceipts,
        detailOffset,
        nextDetailOffset,
        matchedReceiptTotal: matchedReceipts.length,
        syncDone: false,
        deferredWrite: true,
        batchDeltaByStudentMonth: batchDeltaAmounts,
        batchDeltaLessonCountByStudentMonth: batchDeltaLessons,
        receiptSummariesByStudent: zohoReceiptSummariesToWire(persistSummaryCache()),
        debug: {
          matchedReceipts: matchedReceipts.length,
          batchSize: batchReceipts.length,
          totalLineItems,
          parsedMonthLineItems,
          skippedZeroQuantity,
          skippedNonCourseLineItems,
          skippedNoMonthLineItems,
          detailFetchPreDiscount,
          zohoMatchedKeys: zohoMatchedKeys.size,
          zohoMissingNetKeys: zohoMissingNetKeys.size,
          touchedStudents: touchedStudentIds.size,
          fullYearRebuild: widenWindow,
          deferredWrite: true,
          detailCalls,
          skippedDetailByLimit,
          detailFetchSuccess,
          detailFetchEmpty,
          detailFetchError,
          detailErrorSamples,
        },
        unmatchedExamples: receipts
          .filter((r) => !matchStudentIdFromReceipt(r, studentIdSet, byName, idOnly, narrowStudents))
          .slice(0, 5)
          .map((r) =>
            String(
              r.company_name
                ? `${r.customer_name || r.customer_name_formatted || ""} (${r.company_name})`
                : r.customer_name_formatted || r.customer_name || r.customer_id || "",
            ),
          ),
        monthSubmittedByStudentId: {},
        monthSubmittedLessonCountByStudentId: {},
        submittedByStudentMonth: {},
      });
    }

    const feeTierBundle = await loadStudentFeeTierSettingsAdmin(admin);

    // Final batched pass: merge prior client totals + this batch, then replace the whole
    // year for every matched student in one write.
    if (batching && syncDone) {
      const finalAmounts = mergeZohoBatchTotals(
        body?.priorAccumulatedAmounts,
        amountByStudentYearMonth,
        sheetYear,
      );
      const finalLessons = mergeZohoBatchTotals(
        body?.priorAccumulatedLessons,
        lessonsByStudentYearMonth,
        sheetYear,
      );

      const finalizeStudentIds = Array.from(touchedStudentIds);
      const { data: existingFinalize } = finalizeStudentIds.length
        ? await admin
            .from("student_monthly_fee_records")
            .select(
              "student_id, year, month, submitted_amount, submitted_lesson_count, lesson_unit_price, fee_pricing_grade",
            )
            .in("year", crossYearUpsertYears)
            .in("student_id", finalizeStudentIds)
            .returns<ExistingFeeRow[]>()
        : { data: [] as ExistingFeeRow[] };
      const existingFinalizeMap = new Map<string, ExistingFeeRow>();
      for (const row of existingFinalize ?? []) {
        const sid = String(row.student_id ?? "");
        const yr = Number(row.year ?? 0);
        const mo = Number(row.month ?? 0);
        if (!sid || !yr || !mo) continue;
        existingFinalizeMap.set(`${sid}:${yr}:${mo}`, row);
      }

      const upserts: Array<{
        student_id: string;
        year: number;
        month: number;
        submitted_amount: number;
        submitted_lesson_count: number | null;
        updated_at: string;
      }> = [];
      const clearedStaleMonths: string[] = [];

      // Reconcile cross-receipt "之前交了" discounts before writing, so a month
      // is never charged twice for the same lessons.
      const reconciliation = computeReceiptReconciliation(persistSummaryCache());
      for (const [key, adj] of reconciliation) {
        if (adj.paid == null) {
          finalAmounts.delete(key);
        } else {
          finalAmounts.set(key, adj.paid);
        }
        if (adj.lessons > 0) {
          finalLessons.set(key, adj.lessons);
        } else {
          finalLessons.delete(key);
        }
      }

      const finalizeKeys = new Set<string>([
        ...Array.from(finalAmounts.keys()),
        ...Array.from(finalLessons.keys()),
      ]);
      for (const student_id of finalizeStudentIds) {
        finalizeKeys.add(`${student_id}:${sheetYear}:${targetMonth}`);
      }
      for (const [key, row] of existingFinalizeMap) {
        const parsed = parseYearMonthKey(key);
        if (!parsed || !touchedStudentIds.has(parsed.studentId)) continue;
        if (Number(row.submitted_amount ?? 0) > 0.005) {
          finalizeKeys.add(key);
        }
      }
      const nowIso = new Date().toISOString();
      for (const key of finalizeKeys) {
        const parsed = parseYearMonthKey(key);
        if (!parsed) continue;
        const { studentId: student_id, year, month } = parsed;
        if (year != null && !upsertYearsSet.has(year)) continue;
        const sheetYearForKey = year ?? sheetYear;
        let submitted = finalAmounts.get(key) ?? 0;
        const lessonCount = finalLessons.get(key) ?? 0;
        const existingRow = existingFinalizeMap.get(key);
        const existingAmt = Number(existingRow?.submitted_amount ?? 0) || 0;
        if (submitted <= 0 && lessonCount > 0) {
          const gradeFor = gradeForFeePricing(
            gradeByStudentId.get(student_id) ?? "",
            sheetYearForKey,
            month,
            existingRow?.fee_pricing_grade ?? "",
          );
          const tier = resolveFeeTierSettingsForStudent(
            feeTierBundle,
            student_id,
            sheetYearForKey,
            month,
          );
          submitted =
            Math.round(
              sumSlotTuitionHkdByLessonCount({ lessonCount, gradeFor, feeTierSettings: tier }) *
                100,
            ) / 100;
        }
        if (existingAmt > 0.005 && submitted <= 0 && lessonCount <= 0) {
          clearedStaleMonths.push(`${student_id}:${sheetYearForKey}:${month}:was$${existingAmt}`);
        }
        if (
          submitted <= 0 &&
          lessonCount <= 0 &&
          existingAmt <= 0.005 &&
          !(upsertYearsSet.has(year ?? sheetYear))
        ) {
          continue;
        }
        upserts.push({
          student_id,
          year: sheetYearForKey,
          month,
          submitted_amount: Math.round(submitted * 100) / 100,
          submitted_lesson_count: lessonCount > 0 ? lessonCount : null,
          updated_at: nowIso,
        });
      }

      if (upserts.length > 0) {
        let { error: upErr } = await admin
          .from("student_monthly_fee_records")
          .upsert(upserts, { onConflict: "student_id,year,month" });
        if (
          upErr &&
          /submitted_lesson_count/i.test(upErr.message) &&
          /column|schema cache/i.test(upErr.message)
        ) {
          ({ error: upErr } = await admin.from("student_monthly_fee_records").upsert(
            upserts.map((row) => {
              const next = { ...row };
              delete (next as { submitted_lesson_count?: number }).submitted_lesson_count;
              return next;
            }),
            { onConflict: "student_id,year,month" },
          ));
        }
        if (upErr) {
          return NextResponse.json({ ok: false, error: upErr.message }, { status: 500 });
        }
        revalidateTag(SCHEDULE_CACHE_TAG_FEE_RECORD, SCHEDULE_CACHE_EXPIRE_PROFILE);
      }

      const monthSubmittedByStudentId: Record<string, number> = {};
      const monthSubmittedLessonCountByStudentId: Record<string, number> = {};
      const submittedByStudentMonth: Record<string, Record<number, number>> = {};
      for (const row of upserts) {
        if (!submittedByStudentMonth[row.student_id]) submittedByStudentMonth[row.student_id] = {};
        submittedByStudentMonth[row.student_id]![row.month] = row.submitted_amount;
        if (row.month !== targetMonth) continue;
        monthSubmittedByStudentId[row.student_id] = row.submitted_amount;
        if (row.submitted_lesson_count != null && row.submitted_lesson_count > 0) {
          monthSubmittedLessonCountByStudentId[row.student_id] = row.submitted_lesson_count;
        }
      }

      return NextResponse.json({
        ok: true,
        syncWindow: { dateStart, dateEnd },
        fetchedReceipts: receipts.length,
        syncedRows: upserts.length,
        unmatchedReceipts,
        detailOffset,
        nextDetailOffset,
        matchedReceiptTotal: matchedReceipts.length,
        syncDone: true,
        deferredWrite: false,
        batchDeltaByStudentMonth: batchDeltaAmounts,
        batchDeltaLessonCountByStudentMonth: batchDeltaLessons,
        debug: {
          matchedReceipts: matchedReceipts.length,
          batchSize: batchReceipts.length,
          totalLineItems,
          parsedMonthLineItems,
          skippedZeroQuantity,
          skippedNonCourseLineItems,
          skippedNoMonthLineItems,
          detailFetchPreDiscount,
          zohoMatchedKeys: zohoMatchedKeys.size,
          zohoMissingNetKeys: zohoMissingNetKeys.size,
          touchedStudents: touchedStudentIds.size,
          fullYearRebuild: widenWindow,
          deferredWriteFinalized: true,
          supersededReceipts: supersededReceiptSamples.length,
          supersededReceiptSamples: supersededReceiptSamples.slice(0, 8),
          preservedExistingMonths: 0,
          preservedExistingSamples: [],
          clearedStaleMonths: clearedStaleMonths.length,
          clearedStaleSamples: clearedStaleMonths.slice(0, 8),
          tierAmountSamples: upserts
            .filter((row) => row.submitted_amount > 0)
            .slice(0, 5)
            .map((row) => {
              const lessons = row.submitted_lesson_count ?? 0;
              return `${row.student_id}:${row.month}:${lessons}堂=$${row.submitted_amount}`;
            }),
          detailCalls,
          skippedDetailByLimit,
          detailFetchSuccess,
          detailFetchEmpty,
          detailFetchError,
          detailErrorSamples,
        },
        unmatchedExamples: receipts
          .filter((r) => !matchStudentIdFromReceipt(r, studentIdSet, byName, idOnly, narrowStudents))
          .slice(0, 5)
          .map((r) =>
            String(
              r.company_name
                ? `${r.customer_name || r.customer_name_formatted || ""} (${r.company_name})`
                : r.customer_name_formatted || r.customer_name || r.customer_id || "",
            ),
          ),
        monthSubmittedByStudentId,
        monthSubmittedLessonCountByStudentId,
        submittedByStudentMonth,
      });
    }

    const studentIds = Array.from(
      new Set([
        ...Array.from(touchedStudentIds),
        ...Array.from(lessonsByStudentYearMonth.keys()).map((k) => k.split(":")[0]),
        ...Array.from(amountByStudentYearMonth.keys()).map((k) => k.split(":")[0]),
        ...Array.from(staleReceiptDateKeys).map((k) => k.split(":")[0]),
      ]),
    );
    const { data: existing } = studentIds.length
      ? await admin
          .from("student_monthly_fee_records")
          .select(
            "student_id, year, month, submitted_amount, submitted_lesson_count, lesson_unit_price, fee_pricing_grade",
          )
          .in("year", crossYearUpsertYears)
          .in("student_id", studentIds)
          .returns<ExistingFeeRow[]>()
      : { data: [] as ExistingFeeRow[] };

    const existingMap = new Map<
      string,
      {
        submitted_amount: number;
        submitted_lesson_count: number;
        lesson_unit_price: number | null;
        fee_pricing_grade: string | null;
      }
    >();
    for (const row of existing ?? []) {
      const sid = String(row.student_id ?? "");
      const yr = Number(row.year ?? 0);
      const mo = Number(row.month ?? 0);
      if (!sid || !yr || !mo) continue;
      existingMap.set(`${sid}:${yr}:${mo}`, {
        submitted_amount: Number(row.submitted_amount ?? 0) || 0,
        submitted_lesson_count: Number(row.submitted_lesson_count ?? 0) || 0,
        lesson_unit_price:
          row.lesson_unit_price == null || Number.isNaN(Number(row.lesson_unit_price))
            ? null
            : Number(row.lesson_unit_price),
        fee_pricing_grade: row.fee_pricing_grade == null ? null : String(row.fee_pricing_grade),
      });
    }

    // Single-shot sync: clear paid months Zoho no longer attributes for matched students.
    if (widenWindow) {
      for (const [key, row] of existingMap) {
        const parsed = parseYearMonthKey(key);
        if (!parsed || !touchedStudentIds.has(parsed.studentId)) continue;
        if (zohoMatchedKeys.has(key)) continue;
        if ((row.submitted_amount ?? 0) > 0.005) {
          lessonsByStudentYearMonth.set(key, lessonsByStudentYearMonth.get(key) ?? 0);
        }
      }
    } else {
      for (const key of staleReceiptDateKeys) {
        if (zohoMatchedKeys.has(key)) continue;
        lessonsByStudentYearMonth.set(key, lessonsByStudentYearMonth.get(key) ?? 0);
      }
    }

    const upserts: Array<{
      student_id: string;
      year: number;
      month: number;
      submitted_amount: number;
      submitted_lesson_count: number | null;
      updated_at: string;
    }> = [];
    const skippedPreserveExisting: string[] = [];
    const clearedStaleMonths: string[] = [];
    const allKeys = new Set([
      ...Array.from(lessonsByStudentYearMonth.keys()),
      ...Array.from(amountByStudentYearMonth.keys()),
      ...Array.from(staleReceiptDateKeys),
    ]);

    // Reconcile cross-receipt "之前交了" discounts before writing, so a month is
    // never charged twice for the same lessons.
    const singleShotReconciliation = computeReceiptReconciliation(persistSummaryCache());
    for (const [key, adj] of singleShotReconciliation) {
      if (adj.paid == null) {
        amountByStudentYearMonth.delete(key);
      } else {
        amountByStudentYearMonth.set(key, adj.paid);
      }
      if (adj.lessons > 0) {
        lessonsByStudentYearMonth.set(key, adj.lessons);
      } else {
        lessonsByStudentYearMonth.delete(key);
      }
      allKeys.add(key);
    }

    const nowIso = new Date().toISOString();
    for (const key of allKeys) {
      const parsed = parseYearMonthKey(key);
      if (!parsed) continue;
      const { studentId: student_id, year, month } = parsed;
      const rowYear = year ?? sheetYear;
      if (!upsertYearsSet.has(rowYear)) continue;
      const lessonCount = lessonsByStudentYearMonth.get(key) ?? 0;
      let submitted = amountByStudentYearMonth.get(key) ?? 0;
      const existingRow = existingMap.get(key);
      const existingAmt = Number(existingRow?.submitted_amount ?? 0) || 0;
      const touched = touchedStudentIds.has(student_id);
      const zohoTouchedMonth = zohoMatchedKeys.has(key);

      // Sheet month always refreshes from Zoho. Full-year sync also clears paid months
      // for matched students that Zoho no longer attributes (fixes Jul swallowing Aug).
      // Otherwise preserve non-zero amounts when Zoho did not touch that month.
      if (
        !(rowYear === sheetYear && month === targetMonth) &&
        existingAmt > 0.005 &&
        !zohoTouchedMonth &&
        !(widenWindow && touched) &&
        !staleReceiptDateKeys.has(key)
      ) {
        skippedPreserveExisting.push(`${student_id}:${rowYear}:${month}:keep$${existingAmt}`);
        continue;
      }
      if (submitted <= 0 && lessonCount > 0) {
        if (zohoTouchedMonth) {
          continue;
        }
        const gradeFor = gradeForFeePricing(
          gradeByStudentId.get(student_id) ?? "",
          rowYear,
          month,
          existingRow?.fee_pricing_grade ?? "",
        );
        const tier = resolveFeeTierSettingsForStudent(feeTierBundle, student_id, rowYear, month);
        submitted =
          Math.round(
            sumSlotTuitionHkdByLessonCount({ lessonCount, gradeFor, feeTierSettings: tier }) * 100,
          ) / 100;
      }
      if (submitted <= 0 && lessonCount <= 0) {
        const clearPaid =
          existingAmt > 0.005 &&
          (staleReceiptDateKeys.has(key) || (widenWindow && touched));
        const clearSheetMonth = rowYear === sheetYear && month === targetMonth;
        if (!clearPaid && !clearSheetMonth) continue;
        if (clearPaid) clearedStaleMonths.push(`${student_id}:${rowYear}:${month}:was$${existingAmt}`);
        upserts.push({
          student_id,
          year: rowYear,
          month,
          submitted_amount: 0,
          submitted_lesson_count: null,
          updated_at: nowIso,
        });
        continue;
      }
      upserts.push({
        student_id,
        year: rowYear,
        month,
        submitted_amount: Math.round(submitted * 100) / 100,
        submitted_lesson_count: lessonCount > 0 ? lessonCount : null,
        updated_at: nowIso,
      });
    }

    if (upserts.length > 0) {
      let { error: upErr } = await admin
        .from("student_monthly_fee_records")
        .upsert(upserts, { onConflict: "student_id,year,month" });
      if (upErr && /submitted_lesson_count/i.test(upErr.message) && /column|schema cache/i.test(upErr.message)) {
        ({ error: upErr } = await admin.from("student_monthly_fee_records").upsert(
          upserts.map((row) => {
            const next = { ...row };
            delete (next as { submitted_lesson_count?: number }).submitted_lesson_count;
            return next;
          }),
          { onConflict: "student_id,year,month" },
        ));
      }
      if (upErr) {
        return NextResponse.json({ ok: false, error: upErr.message }, { status: 500 });
      }
      // Bust fee-sheet bootstrap cache so Sep view immediately sees updated Aug (etc.) paid amounts.
      revalidateTag(SCHEDULE_CACHE_TAG_FEE_RECORD, SCHEDULE_CACHE_EXPIRE_PROFILE);
    }

    const monthSubmittedByStudentId: Record<string, number> = {};
    const monthSubmittedLessonCountByStudentId: Record<string, number> = {};
    const submittedByStudentMonth: Record<string, Record<number, number>> = {};
    for (const row of upserts) {
      if (!submittedByStudentMonth[row.student_id]) submittedByStudentMonth[row.student_id] = {};
      submittedByStudentMonth[row.student_id]![row.month] =
        (submittedByStudentMonth[row.student_id]![row.month] ?? 0) + row.submitted_amount;
      if (row.month !== targetMonth) continue;
      monthSubmittedByStudentId[row.student_id] =
        (monthSubmittedByStudentId[row.student_id] ?? 0) + row.submitted_amount;
      if (row.submitted_lesson_count != null && row.submitted_lesson_count > 0) {
        monthSubmittedLessonCountByStudentId[row.student_id] =
          (monthSubmittedLessonCountByStudentId[row.student_id] ?? 0) + row.submitted_lesson_count;
      }
    }

    return NextResponse.json({
      ok: true,
      syncWindow: { dateStart, dateEnd },
      fetchedReceipts: receipts.length,
      syncedRows: upserts.length,
      unmatchedReceipts,
      detailOffset,
      nextDetailOffset,
      matchedReceiptTotal: matchedReceipts.length,
      syncDone,
      debug: {
        matchedReceipts: matchedReceipts.length,
        batchSize: batchReceipts.length,
        totalLineItems,
        parsedMonthLineItems,
        skippedZeroQuantity,
        skippedNonCourseLineItems,
        skippedNoMonthLineItems,
        detailFetchPreDiscount,
        zohoMatchedKeys: zohoMatchedKeys.size,
        zohoMissingNetKeys: zohoMissingNetKeys.size,
        touchedStudents: touchedStudentIds.size,
        fullYearRebuild: widenWindow,
        preservedExistingMonths: skippedPreserveExisting.length,
        preservedExistingSamples: skippedPreserveExisting.slice(0, 8),
        supersededReceipts: supersededReceiptSamples.length,
        supersededReceiptSamples: supersededReceiptSamples.slice(0, 8),
        clearedStaleMonths: clearedStaleMonths.length,
        clearedStaleSamples: clearedStaleMonths.slice(0, 8),
        tierAmountSamples: upserts.slice(0, 5).map((row) => {
          const lessons = row.submitted_lesson_count ?? 0;
          return `${row.student_id}:${row.month}:${lessons}堂=$${row.submitted_amount}`;
        }),
        detailCalls,
        skippedDetailByLimit,
        detailFetchSuccess,
        detailFetchEmpty,
        detailFetchError,
        detailErrorSamples,
      },
      unmatchedExamples: receipts
        .filter((r) => !matchStudentIdFromReceipt(r, studentIdSet, byName, idOnly, narrowStudents))
        .slice(0, 5)
        .map((r) =>
          String(
            r.company_name
              ? `${r.customer_name || r.customer_name_formatted || ""} (${r.company_name})`
              : r.customer_name_formatted || r.customer_name || r.customer_id || "",
          ),
        ),
      monthSubmittedByStudentId,
      monthSubmittedLessonCountByStudentId,
      submittedByStudentMonth,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("ZOHO_TOKEN_RATE_LIMITED")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "ZOHO_TOKEN_RATE_LIMITED: Zoho 暫時拒絕換取 token。已繳未改動。請再等數小時；若已等過一日仍失敗，請重新授權換新 refresh_token。",
        },
        { status: 429 },
      );
    }
    if (message.includes("ZOHO_BOOKS_RATE_LIMITED") || message.includes("too many requests")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "ZOHO_BOOKS_RATE_LIMITED: Zoho Books API 暫時限流。已繳未改動；進度已保存。請等 1–2 小時後再 Sync 續跑。",
        },
        { status: 429 },
      );
    }
    if (message.includes("ZOHO_RATE_LIMIT_EXCEEDED")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "ZOHO_DAILY_QUOTA: Zoho 今日詳情配額已用完（約 1000）。已繳未改動；請明天再 Sync，會由斷點繼續。",
        },
        { status: 429 },
      );
    }
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
