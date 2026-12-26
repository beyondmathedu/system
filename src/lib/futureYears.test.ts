import { describe, expect, it } from "vitest";
import {
  availableLessonYears,
  defaultLessonYear,
  lessonYearPickerMax,
  parseLessonYear,
} from "@/lib/lessonCalendar";
import { feeSheetMonthsUpTo, feeSheetYears } from "@/lib/feeSheetPeriods";
import { getHomeUntickedWindow } from "@/lib/homeUntickedWindow";
import { resolveFeeYearFromReceiptDate } from "@/lib/zohoFeeYearResolve";
import { clampPickerYear, pickerDateBounds } from "@/lib/pickerYearBounds";
import { resolveFeeTierForStudentInMonth } from "@/lib/studentFeePriceTables";

describe("future academic years (2028, 2029 and beyond)", () => {
  it("opens each next calendar year in December and scales available lesson years", () => {
    const dec2027 = new Date("2027-12-05T12:00:00+08:00");
    expect(lessonYearPickerMax(dec2027)).toBe(2028);
    expect(availableLessonYears(dec2027)).toContain(2028);

    const dec2028 = new Date("2028-12-05T12:00:00+08:00");
    expect(lessonYearPickerMax(dec2028)).toBe(2029);
    expect(availableLessonYears(dec2028)).toContain(2029);
    expect(parseLessonYear("2032", defaultLessonYear(dec2028))).toBe(2032);
  });

  it("carries all prior fee-sheet months forward into 2028 and 2029", () => {
    expect(feeSheetYears(2028)).toEqual([2026, 2027, 2028]);
    expect(feeSheetYears(2029)).toEqual([2026, 2027, 2028, 2029]);
    const months = feeSheetMonthsUpTo(2028, 3);
    expect(months[0]).toEqual({ year: 2026, month: 5 });
    expect(months).toContainEqual({ year: 2027, month: 12 });
    expect(months.at(-1)).toEqual({ year: 2028, month: 3 });
  });

  it("anchors the home overdue window to the previous June in 2028/2029", () => {
    expect(getHomeUntickedWindow("2028-01-10")).toEqual({
      startIso: "2027-06-01",
      endIso: "2028-01-09",
    });
    expect(getHomeUntickedWindow("2029-05-01")).toEqual({
      startIso: "2028-06-01",
      endIso: "2029-04-30",
    });
  });

  it("resolves cross-year Zoho tuition between 2027/2028 and 2028/2029", () => {
    expect(resolveFeeYearFromReceiptDate({ date: "2028-01-05" }, 12, 2028)).toBe(2027);
    expect(resolveFeeYearFromReceiptDate({ date: "2027-12-28" }, 1, 2027)).toBe(2028);
    expect(resolveFeeYearFromReceiptDate({ date: "2029-01-05" }, 12, 2029)).toBe(2028);
    expect(resolveFeeYearFromReceiptDate({ date: "2028-12-28" }, 1, 2028)).toBe(2029);
  });

  it("allows picker and Zoho sync years well past 2035 without a fixed ceiling", () => {
    expect(clampPickerYear(2028)).toBe(2028);
    expect(clampPickerYear(2036)).toBe(2036);
    expect(clampPickerYear(2042)).toBe(2042);
    expect(pickerDateBounds().maxDate).toBe("2099-12-31");
  });

  it("falls back from an AY table to the latest available table for 2028+", () => {
    const tables = [
      {
        academicStartYear: 2026,
        effectiveFrom: "2026-09" as const,
        globalPriceSwitchDate: "2026-09-01",
        legacy: {
          f_low_tier_1_8: 230,
          f_low_tier_9_plus: 210,
          f_high_tier_1_8: 280,
          f_high_tier_9_plus: 250,
          lesson_tier_break_after: 8,
        },
        current: {
          f_low_tier_1_8: 270,
          f_low_tier_9_plus: 250,
          f_high_tier_1_8: 320,
          f_high_tier_9_plus: 300,
          lesson_tier_break_after: 8,
        },
        currentPriceStudentIds: "",
      },
    ];
    expect(resolveFeeTierForStudentInMonth(tables, "00001", 2028, 9)?.f_low_tier_1_8).toBe(270);
    expect(resolveFeeTierForStudentInMonth(tables, "00001", 2029, 3)?.f_high_tier_1_8).toBe(320);
  });
});
