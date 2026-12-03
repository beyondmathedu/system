import { describe, expect, it } from "vitest";
import {
  FEE_SHEET_SYSTEM_START_MONTH,
  FEE_SHEET_SYSTEM_START_YEAR,
  feeSheetMonthKey,
  feeSheetMonthsUpTo,
  feeSheetStartMonthForYear,
  feeSheetYears,
  parseFeeSheetMonthKey,
  priorFeeSheetMonths,
} from "./feeSheetPeriods";

describe("feeSheetPeriods", () => {
  it("starts the fee system in 2026/05", () => {
    expect(FEE_SHEET_SYSTEM_START_YEAR).toBe(2026);
    expect(FEE_SHEET_SYSTEM_START_MONTH).toBe(5);
    expect(feeSheetStartMonthForYear(2026)).toBe(5);
    expect(feeSheetStartMonthForYear(2027)).toBe(1);
  });

  it("builds stable month keys", () => {
    expect(feeSheetMonthKey(2026, 5)).toBe("2026-05");
    expect(feeSheetMonthKey(2027, 12)).toBe("2027-12");
    expect(parseFeeSheetMonthKey("2026-05")).toEqual({ year: 2026, month: 5 });
    expect(parseFeeSheetMonthKey("bad")).toBeNull();
  });

  it("lists prior months within 2026 only", () => {
    const prior = priorFeeSheetMonths(2026, 12);
    expect(prior).toHaveLength(7);
    expect(prior[0]).toEqual({ year: 2026, month: 5 });
    expect(prior[prior.length - 1]).toEqual({ year: 2026, month: 11 });
  });

  it("carries 2026 arrears forward into a 2027 sheet", () => {
    const prior = priorFeeSheetMonths(2027, 3);
    // 2026-05 … 2026-12 (8 months) + 2027-01, 2027-02 (2 months)
    expect(prior).toHaveLength(10);
    expect(prior[0]).toEqual({ year: 2026, month: 5 });
    expect(prior[7]).toEqual({ year: 2026, month: 12 });
    expect(prior[8]).toEqual({ year: 2027, month: 1 });
    expect(prior[9]).toEqual({ year: 2027, month: 2 });
  });

  it("excludes the sheet month itself from prior months", () => {
    const prior = priorFeeSheetMonths(2026, 5);
    expect(prior).toHaveLength(0);
  });

  it("lists months up to and including the sheet month", () => {
    const months = feeSheetMonthsUpTo(2027, 1);
    expect(months).toHaveLength(9);
    expect(months[0]).toEqual({ year: 2026, month: 5 });
    expect(months[months.length - 1]).toEqual({ year: 2027, month: 1 });
  });

  it("lists the years the sheet needs", () => {
    expect(feeSheetYears(2026)).toEqual([2026]);
    expect(feeSheetYears(2027)).toEqual([2026, 2027]);
    expect(feeSheetYears(2029)).toEqual([2026, 2027, 2028, 2029]);
  });
});
