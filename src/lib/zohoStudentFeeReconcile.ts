/**
 * Reconcile a student's Zoho tuition receipts into per-month tuition paid.
 *
 * Background
 * ----------
 * Zoho lets staff apply a discount at the *receipt* level (entity_level), not
 * per line. Two flavours appear in this school's 2026 books:
 *
 *   1. "之前交了" — the lessons on this receipt were already billed AND
 *      collected on an *earlier* receipt. Example (student 00196):
 *        SR-01097 (04 Jul)  "Jul Sat"  4 × $230 = $920
 *        SR-01252 (01 Aug)  "Jul"      9 × $210 = $1,890
 *                          "Aug"      8 × $210 = $1,680
 *                          receipt discount $920  ("$3570 − $920(之前交了) = $2650")
 *      The Jul line's 9 lessons *include* the 4 lessons already paid by
 *      SR-01097, so SR-01097 must not be counted again: July's tuition paid
 *      is $1,890 / 9 lessons, not $1,890 + $920 / 13 lessons.
 *
 *   2. "新生二人同行首月減" — a sibling-discount concession. The money was
 *      never collected, but the school *grants* it, so the month still counts
 *      as fully paid (gross).
 *
 * Why this matters
 * ----------------
 * Summing each line's `item_total` (what the sync used to do) attributes the
 * whole gross to the months and then adds the earlier receipt on top, so the
 * affected month shows Tuition Paid *above* the tuition due — the fee sheet
 * renders a phantom credit and the student looks over-paid.
 *
 * This module keeps the receipt-level deduction honest: a "previously paid"
 * discount supersedes the earlier receipt it paid for.
 */

import {
  classifyZohoDiscount,
  type ZohoDiscountKind,
} from "@/lib/zohoReceiptDiscount";

/** One tuition line of a receipt, already resolved to a fee year + month. */
export type ZohoReceiptTuitionLine = {
  /** Fee calendar year (e.g. Jan receipt for "Dec" → 2026). */
  year: number;
  /** Fee month (1–12). */
  month: number;
  /** Line amount before any receipt-level discount (HKD). */
  amount: number;
  /** Line quantity = lessons covered by this line. */
  lessons: number;
};

/** Compact per-receipt tuition summary (carried across sync batches). */
export type ZohoReceiptTuitionSummary = {
  receiptId: string;
  /** Receipt date (YYYY-MM-DD) — used to order receipts chronologically. */
  date: string;
  /** Receipt total actually collected (HKD), after receipt-level discount. */
  total: number;
  /** Receipt-level discount (HKD). */
  discount: number;
  /** Receipt-level discount classification. */
  discountKind: ZohoDiscountKind;
  /** Tuition lines of this receipt. */
  lines: ZohoReceiptTuitionLine[];
};

export type StudentTuitionReconciliation = {
  /** Per-year/month tuition paid (HKD). */
  paidByYearMonth: Record<number, Record<number, number>>;
  /** Per-year/month lesson count. */
  lessonsByYearMonth: Record<number, Record<number, number>>;
  /** Receipt ids that were superseded by a "previously paid" discount. */
  supersededReceiptIds: string[];
  /** Year:month keys whose totals changed because of a superseded receipt. */
  adjustedYearMonths: string[];
};

/** Amount match tolerance (HKD) when pairing a discount with an earlier receipt. */
const AMOUNT_MATCH_TOLERANCE = 0.51;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function yearMonthKey(year: number, month: number): string {
  return `${year}:${month}`;
}

function addTo(
  map: Record<number, Record<number, number>>,
  year: number,
  month: number,
  value: number,
): void {
  const byMonth = map[year] ?? {};
  byMonth[month] = round2((byMonth[month] ?? 0) + value);
  map[year] = byMonth;
}

function getFrom(
  map: Record<number, Record<number, number>>,
  year: number,
  month: number,
): number {
  return map[year]?.[month] ?? 0;
}

function setIn(
  map: Record<number, Record<number, number>>,
  year: number,
  month: number,
  value: number,
): void {
  const byMonth = map[year] ?? {};
  byMonth[month] = round2(value);
  map[year] = byMonth;
}

function receiptMonths(receipt: ZohoReceiptTuitionSummary): Set<string> {
  return new Set(receipt.lines.map((l) => yearMonthKey(l.year, l.month)));
}

/**
 * Find the earlier receipt that a "previously paid" discount pays for.
 *
 * A receipt is only superseded when the discount amount matches an earlier
 * receipt's collected total (within tolerance). That exact match is what makes
 * the pair unambiguous: the staff wrote "之前交了 $X" meaning "the $X I already
 * collected on the receipt for $X".
 *
 * Preference order:
 *   1. Amount matches the discount and the months overlap.
 *   2. Amount matches the discount (any month).
 *
 * If nothing matches exactly, nothing is superseded — a discount that cannot be
 * paired with an earlier receipt is treated as a concession (the school granted
 * it), so the month's gross stays. This keeps us from silently under-reporting
 * tuition paid for receipts whose notes mention a previous payment but whose
 * Zoho discount field only holds a different (sibling) discount.
 */
export function findSupersededReceipts(params: {
  /** The receipt carrying the "previously paid" discount. */
  receipt: ZohoReceiptTuitionSummary;
  /** Earlier receipts of the same student, chronologically before `receipt`. */
  earlierReceipts: ZohoReceiptTuitionSummary[];
}): ZohoReceiptTuitionSummary[] {
  const { receipt, earlierReceipts } = params;
  const discount = receipt.discount;
  if (discount <= 0.005) return [];

  const months = receiptMonths(receipt);
  const byAmount = earlierReceipts.filter(
    (r) => Math.abs((Number(r.total) || 0) - discount) <= AMOUNT_MATCH_TOLERANCE,
  );
  const amountAndMonth = byAmount.filter((r) =>
    [...receiptMonths(r)].some((m) => months.has(m)),
  );
  if (amountAndMonth.length > 0) return [amountAndMonth[0]!];
  if (byAmount.length > 0) return [byAmount[0]!];

  // No exact amount match → the discount cannot be paired with an earlier
  // receipt. Leave the month's gross alone rather than guessing.
  return [];
}

/**
 * Reconcile one student's receipts into per-month tuition paid + lesson count.
 */
export function reconcileStudentTuition(
  receipts: ZohoReceiptTuitionSummary[],
): StudentTuitionReconciliation {
  const paidByYearMonth: Record<number, Record<number, number>> = {};
  const lessonsByYearMonth: Record<number, Record<number, number>> = {};
  const supersededReceiptIds: string[] = [];
  const adjustedYearMonths = new Set<string>();

  const usable = receipts.filter((r) => r.lines.length > 0);
  const ordered = [...usable].sort((a, b) =>
    a.date === b.date ? a.receiptId.localeCompare(b.receiptId) : a.date.localeCompare(b.date),
  );

  for (const receipt of ordered) {
    for (const line of receipt.lines) {
      addTo(paidByYearMonth, line.year, line.month, Math.max(0, Number(line.amount) || 0));
      addTo(lessonsByYearMonth, line.year, line.month, Math.max(0, Number(line.lessons) || 0));
    }
  }

  for (const [index, receipt] of ordered.entries()) {
    if (receipt.discountKind !== "previously_paid") continue;
    if (receipt.discount <= 0.005) continue;
    const earlier = ordered.slice(0, index);
    const superseded = findSupersededReceipts({ receipt, earlierReceipts: earlier });
    if (superseded.length === 0) continue;

    for (const old of superseded) {
      if (supersededReceiptIds.includes(old.receiptId)) continue;
      supersededReceiptIds.push(old.receiptId);
      for (const line of old.lines) {
        setIn(
          paidByYearMonth,
          line.year,
          line.month,
          Math.max(0, getFrom(paidByYearMonth, line.year, line.month) - Math.max(0, Number(line.amount) || 0)),
        );
        setIn(
          lessonsByYearMonth,
          line.year,
          line.month,
          Math.max(0, getFrom(lessonsByYearMonth, line.year, line.month) - Math.max(0, Number(line.lessons) || 0)),
        );
        adjustedYearMonths.add(yearMonthKey(line.year, line.month));
      }
    }
  }

  for (const [year, byMonth] of Object.entries(paidByYearMonth)) {
    for (const [month, amount] of Object.entries(byMonth)) {
      if (Math.abs(amount ?? 0) < 0.005) delete paidByYearMonth[Number(year)][Number(month)];
    }
    if (Object.keys(paidByYearMonth[Number(year)]).length === 0) delete paidByYearMonth[Number(year)];
  }
  for (const [year, byMonth] of Object.entries(lessonsByYearMonth)) {
    for (const [month, lessons] of Object.entries(byMonth)) {
      if ((lessons ?? 0) <= 0) delete lessonsByYearMonth[Number(year)][Number(month)];
    }
    if (Object.keys(lessonsByYearMonth[Number(year)]).length === 0) {
      delete lessonsByYearMonth[Number(year)];
    }
  }

  return {
    paidByYearMonth,
    lessonsByYearMonth,
    supersededReceiptIds,
    adjustedYearMonths: [...adjustedYearMonths].sort(),
  };
}

/** Convenience wrapper: classify a receipt's discount from its free-text. */
export function discountKindFromText(text: string): ZohoDiscountKind {
  return classifyZohoDiscount(text);
}
