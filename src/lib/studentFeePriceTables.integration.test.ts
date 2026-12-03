import { describe, expect, it } from "vitest";
import { resolveFeeTierSettingsForStudent } from "@/lib/studentFeePricingGrade";
import { coerceFeePriceTables } from "@/lib/studentFeePriceTables";
import type { StudentFeeTierBundle } from "@/lib/studentFeeTierSettings";

/**
 * End-to-end scenario: the user raises the 2028 price and 2026/2027 arrears
 * must stay exactly the same.
 */
describe("price raise isolation", () => {
  it("2028 raise does not change 2026 or 2027 expected tuition", () => {
    const baseRows = [
      {
        academic_start_year: 2025,
        effective_from: "2026-05-01",
        global_price_switch_date: "2026-09-01",
        legacy_f_low_tier_1_8: 230,
        legacy_f_low_tier_9_plus: 210,
        legacy_f_high_tier_1_8: 280,
        legacy_f_high_tier_9_plus: 250,
        current_f_low_tier_1_8: 270,
        current_f_low_tier_9_plus: 250,
        current_f_high_tier_1_8: 320,
        current_f_high_tier_9_plus: 300,
        current_price_student_ids: "",
        lesson_tier_break_after: 8,
      },
      {
        academic_start_year: 2026,
        effective_from: "2026-09-01",
        global_price_switch_date: "2026-09-01",
        legacy_f_low_tier_1_8: 230,
        legacy_f_low_tier_9_plus: 210,
        legacy_f_high_tier_1_8: 280,
        legacy_f_high_tier_9_plus: 250,
        current_f_low_tier_1_8: 270,
        current_f_low_tier_9_plus: 250,
        current_f_high_tier_1_8: 320,
        current_f_high_tier_9_plus: 300,
        current_price_student_ids: "",
        lesson_tier_break_after: 8,
      },
    ];

    const before: StudentFeeTierBundle = {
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
      globalPriceSwitchDate: "2026-09-01",
      priceTables: coerceFeePriceTables(baseRows),
    };

    // User adds a 2028 table with higher prices.
    const after: StudentFeeTierBundle = {
      ...before,
      priceTables: coerceFeePriceTables([
        ...baseRows,
        {
          ...baseRows[1],
          academic_start_year: 2028,
          effective_from: "2028-09-01",
          global_price_switch_date: "2028-09-01",
          current_f_low_tier_1_8: 330,
          current_f_low_tier_9_plus: 310,
          current_f_high_tier_1_8: 380,
          current_f_high_tier_9_plus: 360,
        },
      ]),
    };

    // 2026 and 2027 months must be identical before and after.
    for (const [y, m] of [
      [2026, 5],
      [2026, 9],
      [2026, 12],
      [2027, 3],
      [2027, 9],
      [2027, 12],
    ] as const) {
      const b = resolveFeeTierSettingsForStudent(before, "00001", y, m);
      const a = resolveFeeTierSettingsForStudent(after, "00001", y, m);
      expect(a).toEqual(b);
    }

    // 2028 uses the new (higher) prices.
    const t2028 = resolveFeeTierSettingsForStudent(after, "00001", 2028, 10);
    expect(t2028.f_low_tier_1_8).toBe(330);
    expect(t2028.f_high_tier_1_8).toBe(380);
  });
});
