/**
 * Resolve the calendar fee year for a tuition line month, using the Zoho receipt
 * date as the anchor.
 *
 * School tuition months run Sep → Aug. A receipt dated in Jan–Aug normally pays
 * for that academic year (Sep of the previous calendar year through Aug of the
 * receipt year); a receipt dated Sep–Dec pays for the current academic year
 * (Sep–Dec of the receipt year, or occasionally Jan–Aug of the next year when
 * paid in advance).
 *
 * Examples:
 *   - receipt 2027-01-05, "12月學費"  → Dec 2026 (not Dec 2027)
 *   - receipt 2026-12-28, "1月學費"   → Jan 2027 (not Jan 2026)
 *   - receipt 2026-09-01, "Sep"       → Sep 2026
 *   - receipt 2026-09-01, "Aug"       → Aug 2026 (same AY, already elapsed)
 *   - receipt 2027-02-01, "Feb"       → Feb 2027
 */
export function resolveFeeYearFromReceiptDate(
  receipt: { date?: string; receipt_date?: string },
  feeMonth: number,
  fallbackYear: number,
): number {
  const raw = String(receipt.date ?? receipt.receipt_date ?? "").trim();
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(raw);
  if (!m) return fallbackYear;
  const receiptYear = Number(m[1]);
  const receiptMonth = Number(m[2]);
  if (!Number.isFinite(receiptYear) || receiptMonth < 1 || receiptMonth > 12) {
    return fallbackYear;
  }
  if (!Number.isInteger(feeMonth) || feeMonth < 1 || feeMonth > 12) return fallbackYear;

  const academicYearOfReceipt = receiptMonth >= 9 ? receiptYear : receiptYear - 1;
  const feeMonthInAcademicYear = feeMonth >= 9 ? academicYearOfReceipt : academicYearOfReceipt + 1;
  // A receipt in Sep–Dec may prepay Jan–Aug of the next calendar year.
  if (receiptMonth >= 9 && feeMonth >= 1 && feeMonth <= 8 && feeMonthInAcademicYear < receiptYear) {
    return receiptYear + 1;
  }
  return feeMonthInAcademicYear;
}
