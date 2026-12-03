/**
 * Fee sheet period helpers (pure).
 *
 * The fee system starts in 2026/05. The record sheet can be opened for any
 * calendar year, so a 2027 sheet must carry forward everything that happened
 * since 2026/05 — otherwise the 2026 arrears simply disappear when the user
 * switches the sheet year to 2027.
 *
 * These helpers describe *which* months belong to the "prior period" of a
 * sheet month, so server bootstrap and client math agree on the same list.
 */

/** First month the fee system bills (calendar). */
export const FEE_SHEET_SYSTEM_START_YEAR = 2026;
export const FEE_SHEET_SYSTEM_START_MONTH = 5;

export type FeeSheetMonthRef = { year: number; month: number };

/** Stable key for a year+month pair, e.g. `2026-05`. */
export function feeSheetMonthKey(year: number, month: number): string {
  return `${Math.floor(year)}-${String(Math.floor(month)).padStart(2, "0")}`;
}

/** Parse `2026-05` back into its parts. */
export function parseFeeSheetMonthKey(key: string): FeeSheetMonthRef | null {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  return { year, month };
}

/** First billable month of a given sheet year (2026 starts in May). */
export function feeSheetStartMonthForYear(year: number): number {
  return year === FEE_SHEET_SYSTEM_START_YEAR ? FEE_SHEET_SYSTEM_START_MONTH : 1;
}

/**
 * Every month from the fee system start up to (but excluding) the sheet month.
 *
 * For sheet 2026/12 → 2026-05 … 2026-11.
 * For sheet 2027/03 → 2026-05 … 2026-12, 2027-01 … 2027-02.
 */
export function priorFeeSheetMonths(sheetYear: number, sheetMonth: number): FeeSheetMonthRef[] {
  const out: FeeSheetMonthRef[] = [];
  const endYear = Math.floor(sheetYear);
  const endMonth = Math.floor(sheetMonth);
  for (let year = FEE_SHEET_SYSTEM_START_YEAR; year <= endYear; year += 1) {
    const from = feeSheetStartMonthForYear(year);
    const to = year === endYear ? endMonth - 1 : 12;
    for (let month = from; month <= to; month += 1) {
      out.push({ year, month });
    }
  }
  return out;
}

/** Every month from the fee system start up to and including the sheet month. */
export function feeSheetMonthsUpTo(sheetYear: number, sheetMonth: number): FeeSheetMonthRef[] {
  const out: FeeSheetMonthRef[] = [];
  const endYear = Math.floor(sheetYear);
  const endMonth = Math.floor(sheetMonth);
  for (let year = FEE_SHEET_SYSTEM_START_YEAR; year <= endYear; year += 1) {
    const from = feeSheetStartMonthForYear(year);
    const to = year === endYear ? endMonth : 12;
    for (let month = from; month <= to; month += 1) {
      out.push({ year, month });
    }
  }
  return out;
}

/** Years the fee sheet needs data for (system start year → sheet year). */
export function feeSheetYears(sheetYear: number): number[] {
  const endYear = Math.floor(sheetYear);
  const out: number[] = [];
  for (let year = FEE_SHEET_SYSTEM_START_YEAR; year <= endYear; year += 1) out.push(year);
  return out;
}
