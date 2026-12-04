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

/** One tuition line of a receipt, already resolved to a fee month. */
export type ZohoReceiptTuitionLine = {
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
  /** Per-month tuition paid (HKD). */
  paidByMonth: Record<number, number>;
  /** Per-month lesson count. */
  lessonsByMonth: Record<number, number>;
  /** Receipt ids that were superseded by a "previously paid" discount. */
  supersededReceiptIds: string[];
  /** Months whose totals changed because of a superseded receipt. */
  adjustedMonths: number[];
};

/** Amount match tolerance (HKD) when pairing a discount with an earlier receipt. */
const AMOUNT_MATCH_TOLERANCE = 0.51;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function addTo(map: Record<number, number>, month: number, value: number): void {
  map[month] = round2((map[month] ?? 0) + value);
}

function receiptMonths(receipt: ZohoReceiptTuitionSummary): Set<number> {
  return new Set(receipt.lines.map((l) => l.month));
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
  const paidByMonth: Record<number, number> = {};
  const lessonsByMonth: Record<number, number> = {};
  const supersededReceiptIds: string[] = [];
  const adjustedMonths = new Set<number>();

  const usable = receipts.filter((r) => r.lines.length > 0);
  const ordered = [...usable].sort((a, b) =>
    a.date === b.date ? a.receiptId.localeCompare(b.receiptId) : a.date.localeCompare(b.date),
  );

  for (const receipt of ordered) {
    for (const line of receipt.lines) {
      addTo(paidByMonth, line.month, Math.max(0, Number(line.amount) || 0));
      addTo(lessonsByMonth, line.month, Math.max(0, Number(line.lessons) || 0));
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
        paidByMonth[line.month] = round2(
          Math.max(0, (paidByMonth[line.month] ?? 0) - Math.max(0, Number(line.amount) || 0)),
        );
        lessonsByMonth[line.month] = Math.max(
          0,
          round2((lessonsByMonth[line.month] ?? 0) - Math.max(0, Number(line.lessons) || 0)),
        );
        adjustedMonths.add(line.month);
      }
    }
  }

  for (const month of Object.keys(paidByMonth)) {
    const m = Number(month);
    if (Math.abs(paidByMonth[m] ?? 0) < 0.005) delete paidByMonth[m];
  }
  for (const month of Object.keys(lessonsByMonth)) {
    const m = Number(month);
    if ((lessonsByMonth[m] ?? 0) <= 0) delete lessonsByMonth[m];
  }

  return {
    paidByMonth,
    lessonsByMonth,
    supersededReceiptIds,
    adjustedMonths: [...adjustedMonths].sort((a, b) => a - b),
  };
}

/** Convenience wrapper: classify a receipt's discount from its free-text. */
export function discountKindFromText(text: string): ZohoDiscountKind {
  return classifyZohoDiscount(text);
}
