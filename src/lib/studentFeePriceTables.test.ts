import { describe, expect, it } from "vitest";
import {
  academicStartYearForMonth,
  resolveFeePriceTable,
  resolveFeeTierForStudentInMonth,
  sortFeePriceTables,
  toFeeMonthKey,
  type FeePriceTable,
} from "@/lib/studentFeePriceTables";
import { resolveFeeTierSettingsForStudent } from "@/lib/studentFeePricingGrade";
import type { StudentFeeTierBundle } from "@/lib/studentFeeTierSettings";

const tiers = (a: number) => ({
  f_low_tier_1_8: a,
  f_low_tier_9_plus: a - 20,
  f_high_tier_1_8: a + 50,
  f_high_tier_9_plus: a + 30,
  lesson_tier_break_after: 8,
});

const table = (over: Partial<FeePriceTable> & { academicStartYear: number }): FeePriceTable => ({
  effectiveFrom: `${over.academicStartYear}-09`,
  globalPriceSwitchDate: `${over.academicStartYear}-09-01`,
  legacy: tiers(230),
  current: tiers(270),
  currentPriceStudentIds: "",
  ...over,
});

describe("fee price tables", () => {
  it("normalises month keys and academic years", () => {
    expect(toFeeMonthKey("2027-01-15")).toBe("2027-01");
    expect(toFeeMonthKey("2027-01")).toBe("2027-01");
    expect(toFeeMonthKey("")).toBe("");
    expect(academicStartYearForMonth(2026, 9)).toBe(2026);
    expect(academicStartYearForMonth(2027, 1)).toBe(2026);
    expect(academicStartYearForMonth(2027, 8)).toBe(2026);
    expect(academicStartYearForMonth(2027, 9)).toBe(2027);
  });

  it("picks the table whose effectiveFrom covers the month", () => {
    const tables = sortFeePriceTables([
      table({ academicStartYear: 2025, effectiveFrom: "2026-05", legacy: tiers(230) }),
      table({ academicStartYear: 2026, effectiveFrom: "2026-09", legacy: tiers(240) }),
      table({ academicStartYear: 2027, effectiveFrom: "2027-09", legacy: tiers(250) }),
    ]);
    expect(resolveFeePriceTable(tables, 2026, 5)?.academicStartYear).toBe(2025);
    expect(resolveFeePriceTable(tables, 2026, 9)?.academicStartYear).toBe(2026);
    expect(resolveFeePriceTable(tables, 2027, 3)?.academicStartYear).toBe(2026);
    expect(resolveFeePriceTable(tables, 2027, 9)?.academicStartYear).toBe(2027);
    // Before the first table → no match.
    expect(resolveFeePriceTable(tables, 2026, 4)).toBeNull();
  });

  it("keeps 2027 unchanged when the 2028 table is raised", () => {
    const tables = sortFeePriceTables([
      table({ academicStartYear: 2026, effectiveFrom: "2026-09", current: tiers(270) }),
      table({ academicStartYear: 2027, effectiveFrom: "2027-09", current: tiers(300) }),
      table({ academicStartYear: 2028, effectiveFrom: "2028-09", current: tiers(330) }),
    ]);
    const bundle: StudentFeeTierBundle = {
      legacy: tiers(230),
      current: tiers(270),
      currentPriceStudentIds: "",
      globalPriceSwitchDate: "2026-09-01",
      priceTables: tables,
    };

    // 2027 stays at its own price.
    expect(resolveFeeTierSettingsForStudent(bundle, "00001", 2027, 10).f_low_tier_1_8).toBe(300);
    expect(resolveFeeTierSettingsForStudent(bundle, "00001", 2028, 10).f_low_tier_1_8).toBe(330);
    expect(resolveFeeTierSettingsForStudent(bundle, "00001", 2026, 10).f_low_tier_1_8).toBe(270);
  });

  it("does not let a later year's raise change earlier arrears", () => {
    const before: StudentFeeTierBundle = {
      legacy: tiers(230),
      current: tiers(270),
      currentPriceStudentIds: "",
      globalPriceSwitchDate: "2026-09-01",
      priceTables: sortFeePriceTables([
        table({ academicStartYear: 2026, effectiveFrom: "2026-09", current: tiers(270) }),
      ]),
    };
    const after: StudentFeeTierBundle = {
      ...before,
      priceTables: sortFeePriceTables([
        table({ academicStartYear: 2026, effectiveFrom: "2026-09", current: tiers(270) }),
        table({ academicStartYear: 2028, effectiveFrom: "2028-09", current: tiers(330) }),
      ]),
    };

    for (const [y, m] of [[2026, 5], [2026, 10], [2027, 3]] as const) {
      expect(resolveFeeTierSettingsForStudent(after, "00001", y, m).f_low_tier_1_8).toBe(
        resolveFeeTierSettingsForStudent(before, "00001", y, m).f_low_tier_1_8,
      );
    }
  });

  it("keeps the whitelist rule inside each academic year", () => {
    const tables = sortFeePriceTables([
      table({
        academicStartYear: 2025,
        effectiveFrom: "2026-05",
        globalPriceSwitchDate: "2026-09-01",
        current: tiers(270),
        currentPriceStudentIds: "00150",
      }),
    ]);
    // Before the switch date the listed student is on current, others on legacy.
    const listed = resolveFeeTierForStudentInMonth(tables, "00150", 2026, 6);
    expect(listed?.f_low_tier_1_8).toBe(270);
    const other = resolveFeeTierForStudentInMonth(tables, "00149", 2026, 6);
    expect(other?.f_low_tier_1_8).toBe(230);
    // From the switch date everyone is on current.
    const after = resolveFeeTierForStudentInMonth(tables, "00149", 2026, 9);
    expect(after?.f_low_tier_1_8).toBe(270);
  });

  it("falls back to the legacy bundle when no table covers the month", () => {
    const bundle: StudentFeeTierBundle = {
      legacy: tiers(230),
      current: tiers(270),
      currentPriceStudentIds: "",
      globalPriceSwitchDate: "2026-09-01",
      priceTables: [table({ academicStartYear: 2026, effectiveFrom: "2026-09" })],
    };
    // 2026-04 is before the first table → legacy/current switch rules apply.
    expect(resolveFeeTierSettingsForStudent(bundle, "00001", 2026, 4).f_low_tier_1_8).toBe(230);
    expect(resolveFeeTierSettingsForStudent(bundle, "00001", 2026, 9).f_low_tier_1_8).toBe(270);
  });

  it("supports a mid-year price change without touching the previous year", () => {
    const tables = sortFeePriceTables([
      table({ academicStartYear: 2027, effectiveFrom: "2027-09", current: tiers(270) }),
      table({ academicStartYear: 2028, effectiveFrom: "2028-01", current: tiers(330) }),
    ]);
    expect(resolveFeePriceTable(tables, 2027, 12)?.academicStartYear).toBe(2027);
    expect(resolveFeePriceTable(tables, 2028, 1)?.academicStartYear).toBe(2028);
  });
});
