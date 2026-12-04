/**
 * Allocate a receipt-level discount across a receipt's tuition line items.
 *
 * Zoho applies some discounts at the receipt level (entity_level), not per line:
 *   - "之前交了"  — lessons already settled by an earlier receipt (NOT extra lessons)
 *   - "新生二人同行首月減" — a sibling-discount concession
 *
 * The naive approach (sum each line's `item_total`) attributes the whole gross
 * to the months, so a receipt like:
 *   line 1: "Jul" 9 lessons × $210 = $1,890
 *   line 2: "Aug" 8 lessons × $210 = $1,680
 *   receipt discount: $920 ("之前交了")
 * would record $3,570 for July — but the $920 was already collected on an
 * earlier receipt, so the real tuition paid is only the receipt's net amount,
 * spread across the months the lines cover.
 *
 * This module computes that split so the fee sheet's "Tuition Paid" reflects
 * what was actually collected per month.
 *
 * Key rule: a discount never adds lessons. The lesson count comes from the
 * line quantity, and the earlier receipt's lessons are already counted by
 * that receipt — so they must not be added again here.
 */

export type ZohoTuitionLine = {
  /** Fee month (1–12) the line belongs to, from Item & Description. */
  month: number;
  /** Gross line amount (rate × qty) before any receipt-level discount. */
  gross: number;
  /** Line quantity = lessons covered by this line. */
  lessons: number;
};

export type ZohoDiscountKind = "previously_paid" | "concession" | "unknown";

export type ZohoDiscountAllocation = {
  kind: ZohoDiscountKind;
  /** Total receipt-level discount (HKD). */
  discount: number;
  /** Per-month gross amounts before discount. */
  grossByMonth: Record<number, number>;
  /** Per-month discount share (HKD). */
  discountByMonth: Record<number, number>;
  /** Per-month net tuition paid (HKD) after discount. */
  netByMonth: Record<number, number>;
  /** Per-month lessons, untouched by the discount (a discount never adds lessons). */
  lessonsByMonth: Record<number, number>;
};

/**
 * Classify a receipt-level discount from its description / receipt notes.
 *
 * - "新生二人同行" / "首月減" / sibling discount → a concession on this
 *   receipt's own lines.
 * - "之前交了" / "之前已交" / "previously paid" → the lessons are already
 *   settled on an earlier receipt; the discount only removes money from THIS
 *   receipt.
 *
 * Order matters: a receipt can mention both ("$1680－$280(之前已交)－$300(新生
 * 二人或以上同行首月減)=$1100"). Such a receipt carries a sibling concession,
 * and its Zoho `discount_total` holds that concession — the "之前已交" part is
 * only mentioned in free text. Treating it as a sibling concession is the safe
 * choice: concessions never supersede an earlier receipt, so no tuition paid is
 * silently dropped.
 */
export function classifyZohoDiscount(text: string): ZohoDiscountKind {
  const t = String(text ?? "").toLowerCase();
  if (/新生|同行|首月|discount|concession/.test(t)) return "concession";
  if (/之前.{0,4}交|previously\s+paid|already\s+paid/.test(t)) return "previously_paid";
  return "unknown";
}

/**
 * Split a receipt-level discount across the receipt's tuition lines.
 *
 * The discount is spread proportionally to each month's share of the
 * receipt's tuition gross, capped so no month goes negative, and the rounding
 * drift is pushed onto the largest month so the shares always sum back to the
 * applicable discount (no lost cents).
 *
 * @param lines   tuition lines of the receipt, already resolved to fee months
 * @param discount receipt-level discount amount (HKD), >= 0
 */
export function allocateZohoReceiptDiscount(params: {
  lines: ZohoTuitionLine[];
  discount: number;
  kind?: ZohoDiscountKind;
}): ZohoDiscountAllocation {
  const { lines, discount: rawDiscount, kind = "unknown" } = params;
  const discount = Math.max(0, Number(rawDiscount) || 0);

  const grossByMonth: Record<number, number> = {};
  const lessonsByMonth: Record<number, number> = {};
  for (const line of lines) {
    if (!Number.isFinite(line.month) || line.month < 1 || line.month > 12) continue;
    const gross = Math.max(0, Number(line.gross) || 0);
    const lessons = Math.max(0, Number(line.lessons) || 0);
    grossByMonth[line.month] = (grossByMonth[line.month] ?? 0) + gross;
    lessonsByMonth[line.month] = (lessonsByMonth[line.month] ?? 0) + lessons;
  }

  const months = Object.keys(grossByMonth)
    .map((m) => Number(m))
    .sort((a, b) => a - b);
  const grossTotal = months.reduce((sum, m) => sum + (grossByMonth[m] ?? 0), 0);

  const discountByMonth: Record<number, number> = {};
  const netByMonth: Record<number, number> = {};

  if (discount <= 0.005 || months.length === 0 || grossTotal <= 0.005) {
    for (const m of months) {
      discountByMonth[m] = 0;
      netByMonth[m] = Math.round((grossByMonth[m] ?? 0) * 100) / 100;
    }
    return {
      kind,
      discount,
      grossByMonth,
      discountByMonth,
      netByMonth,
      lessonsByMonth,
    };
  }

  // Cap the discount at the receipt's tuition gross — a receipt cannot give
  // away more than it bills (e.g. 帶不夠現金 partial payments).
  const applicable = Math.min(discount, grossTotal);

  // Proportional split by gross, with the remainder pushed onto the largest
  // month so the shares always sum back to `applicable` (no lost cents).
  let allocated = 0;
  const shares = new Map<number, number>();
  for (const m of months) {
    const gross = grossByMonth[m] ?? 0;
    const share = Math.round((applicable * (gross / grossTotal)) * 100) / 100;
    shares.set(m, share);
    allocated += share;
  }
  const drift = Math.round((applicable - allocated) * 100) / 100;
  if (Math.abs(drift) >= 0.005) {
    let biggest = months[0]!;
    for (const m of months) {
      if ((grossByMonth[m] ?? 0) > (grossByMonth[biggest] ?? 0)) biggest = m;
    }
    shares.set(biggest, Math.round(((shares.get(biggest) ?? 0) + drift) * 100) / 100);
  }

  for (const m of months) {
    const gross = grossByMonth[m] ?? 0;
    const share = Math.max(0, Math.min(gross, shares.get(m) ?? 0));
    discountByMonth[m] = Math.round(share * 100) / 100;
    netByMonth[m] = Math.round((gross - share) * 100) / 100;
  }

  return {
    kind,
    discount,
    grossByMonth,
    discountByMonth,
    netByMonth,
    lessonsByMonth,
  };
}
