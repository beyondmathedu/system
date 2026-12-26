/**
 * Turn raw Zoho sales-receipt payloads into a compact tuition summary that can
 * be carried across sync batches and reconciled afterwards.
 *
 * The sync runs in batches (Zoho allows ~1,000 detail calls/day), so each
 * batch only sees part of a student's receipts. Reconciliation therefore
 * happens once every receipt has been seen — see
 * `@/lib/zohoStudentFeeReconcile`.
 */

import {
  classifyZohoDiscount,
  type ZohoDiscountKind,
} from "@/lib/zohoReceiptDiscount";
import type {
  ZohoReceiptTuitionLine,
  ZohoReceiptTuitionSummary,
} from "@/lib/zohoStudentFeeReconcile";

export type { ZohoReceiptTuitionSummary, ZohoReceiptTuitionLine };

function parseNumber(v: unknown): number {
  if (v == null) return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const x = parseFloat(String(v).replace(/,/g, ""));
  return Number.isFinite(x) ? x : NaN;
}

/** Receipt-level discount (HKD). */
export function zohoReceiptDiscount(receipt: Record<string, unknown>): number {
  for (const key of ["discount_total", "discount_amount", "discount"]) {
    const n = parseNumber(receipt[key]);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return 0;
}

/** Receipt total actually collected (HKD). */
export function zohoReceiptTotal(receipt: Record<string, unknown>): number {
  for (const key of ["total", "bcy_total", "grand_total"]) {
    const n = parseNumber(receipt[key]);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return 0;
}

/** Free-text that explains the discount: description + receipt notes. */
export function zohoReceiptDiscountText(receipt: Record<string, unknown>): string {
  return [
    receipt.discount_description,
    receipt.adjustment_description,
    receipt.notes,
    receipt.note,
  ]
    .map((x) => String(x ?? ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * Build a tuition summary for one receipt.
 *
 * @param receiptId Zoho receipt id (stable unique key).
 * @param date      receipt date (YYYY-MM-DD).
 * @param lines     tuition lines already resolved to a fee month.
 * @param receipt   raw receipt payload (for discount / total / notes).
 */
export function buildZohoReceiptTuitionSummary(params: {
  receiptId: string;
  date: string;
  lines: ZohoReceiptTuitionLine[];
  receipt: Record<string, unknown>;
}): ZohoReceiptTuitionSummary {
  const { receiptId, date, lines, receipt } = params;
  const discount = zohoReceiptDiscount(receipt);
  const discountKind: ZohoDiscountKind = classifyZohoDiscount(zohoReceiptDiscountText(receipt));
  const total = zohoReceiptTotal(receipt);
  return {
    receiptId,
    date,
    total,
    discount,
    discountKind,
      lines: lines.map((l) => ({
        year: l.year,
        month: l.month,
        amount: Math.round((Number(l.amount) || 0) * 100) / 100,
        lessons: Math.max(0, Number(l.lessons) || 0),
      })),
  };
}

/**
 * Merge a batch's receipt summaries into an accumulator.
 * Summaries are keyed by receipt id so a receipt re-fetched across batches
 * (the list API can repeat rows) is not counted twice.
 */
export function mergeZohoReceiptSummaries(
  target: Map<string, ZohoReceiptTuitionSummary>,
  incoming: ZohoReceiptTuitionSummary[],
): void {
  for (const summary of incoming) {
    if (!summary?.receiptId) continue;
    target.set(summary.receiptId, summary);
  }
}

/** Per-student wire format: studentId → receipt summaries. */
export type ZohoReceiptSummariesByStudent = Record<string, ZohoReceiptTuitionSummary[]>;

/** Serialise a student-keyed accumulator for the client checkpoint / request body. */
export function zohoReceiptSummariesToWire(
  summaries: Map<string, ZohoReceiptTuitionSummary[]>,
): ZohoReceiptSummariesByStudent {
  const out: ZohoReceiptSummariesByStudent = {};
  for (const [studentId, list] of summaries) {
    if (!studentId || !list?.length) continue;
    out[studentId] = list;
  }
  return out;
}

/** Rebuild a student-keyed accumulator from the wire format. */
export function zohoReceiptSummariesFromWire(
  raw: unknown,
): Map<string, ZohoReceiptTuitionSummary[]> {
  const out = new Map<string, ZohoReceiptTuitionSummary[]>();
  if (!raw || typeof raw !== "object") return out;
  for (const [studentId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!studentId || !Array.isArray(value)) continue;
    const list = value.filter(
      (s): s is ZohoReceiptTuitionSummary =>
        Boolean(s) && typeof s === "object" && Array.isArray((s as ZohoReceiptTuitionSummary).lines),
    );
    if (list.length > 0) out.set(studentId, list);
  }
  return out;
}

/**
 * Process-local cache of receipt summaries.
 *
 * A full-year sync sees ~2,000 receipts; sending their summaries through the
 * browser on every batch would be wasteful. The server keeps them here for the
 * length of the sync (same lifetime as the receipt-list cache) and the client
 * only carries them when the server cache is cold (e.g. a resumed sync after a
 * server restart).
 */
const summaryCache = new Map<string, SummaryCacheEntry>();
const SUMMARY_CACHE_TTL_MS = 60 * 60 * 1000;

type SummaryCacheEntry = {
  summaries: Map<string, ZohoReceiptTuitionSummary[]>;
  expiresAtMs: number;
};

export function getCachedZohoReceiptSummaries(
  key: string,
): Map<string, ZohoReceiptTuitionSummary[]> | null {
  const hit = summaryCache.get(key);
  if (!hit) return null;
  if (hit.expiresAtMs <= Date.now()) {
    summaryCache.delete(key);
    return null;
  }
  return hit.summaries;
}

export function setCachedZohoReceiptSummaries(
  key: string,
  summaries: Map<string, ZohoReceiptTuitionSummary[]>,
): void {
  summaryCache.set(key, { summaries, expiresAtMs: Date.now() + SUMMARY_CACHE_TTL_MS });
}

export function clearCachedZohoReceiptSummaries(): void {
  summaryCache.clear();
}

/** Cache key for one sync run (year + target month + student scope). */
export function zohoReceiptSummaryCacheKey(params: {
  year: number;
  month: number;
  studentScope: string;
}): string {
  return `${params.year}|${params.month}|${params.studentScope}`;
}
