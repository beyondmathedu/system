import { describe, expect, it } from "vitest";
import { hydrateFeeRecordBootstrap } from "./feeRecordBootstrapHydrate";

const STUDENTS = [
  {
    id: "00049",
    name_zh: "測試",
    name_en: "Test",
    nickname_en: "T",
    grade: "F3",
    student_phone: "",
    created_at: "2026-01-01",
  },
];

function feeRow(year: number, month: number, amount: number, grade: string | null = null) {
  return {
    student_id: "00049",
    year,
    month,
    submitted_amount: amount,
    submitted_lesson_count: null,
    lesson_unit_price: 0,
    fee_pricing_grade: grade,
    remarks: "",
    makeup_remarks: "",
    balance_due_remarks: "",
  };
}

describe("hydrateFeeRecordBootstrap", () => {
  it("keeps prior-year paid amounts on a 2027 sheet", () => {
    const hydrated = hydrateFeeRecordBootstrap(
      {
        ok: true,
        students: STUDENTS,
        feeRows: [
          feeRow(2026, 5, 800),
          feeRow(2026, 6, 800),
          feeRow(2026, 12, 800),
          feeRow(2027, 1, 820),
        ],
        feeStartMonth: 1,
        endMonthForPricing: 0,
      },
      2027,
      2,
    );

    const byMonth = hydrated.submittedByStudentMonth["00049"] ?? {};
    expect(byMonth["2026-05"]).toBe(800);
    expect(byMonth["2026-06"]).toBe(800);
    expect(byMonth["2026-12"]).toBe(800);
    expect(byMonth["2027-01"]).toBe(820);
  });

  it("carries the 2026 opening balance into a 2027 sheet", () => {
    const hydrated = hydrateFeeRecordBootstrap(
      {
        ok: true,
        students: STUDENTS,
        openingResult: { balances: { "00049": 240 } },
      },
      2027,
      3,
    );
    expect(hydrated.openingBalanceByStudentId["00049"]).toBe(240);
  });

  it("keeps prior-month pricing locks for 2026 months on a 2027 sheet", () => {
    const hydrated = hydrateFeeRecordBootstrap(
      {
        ok: true,
        students: STUDENTS,
        feeRows: [feeRow(2026, 6, 800, "F4"), feeRow(2027, 1, 820, "F3")],
        feeStartMonth: 1,
        endMonthForPricing: 12,
      },
      2027,
      2,
    );
    const hist = hydrated.historicalMonthFeeByStudentId["00049"] ?? {};
    expect(hist["2026-06"]?.feePricingGrade).toBe("F4");
    expect(hist["2027-01"]?.feePricingGrade).toBe("F3");
  });

  it("still reads the sheet month record from the sheet year row", () => {
    const hydrated = hydrateFeeRecordBootstrap(
      {
        ok: true,
        students: STUDENTS,
        feeRows: [feeRow(2026, 12, 800), feeRow(2027, 2, 900, "F4")],
        feeStartMonth: 1,
        endMonthForPricing: 1,
      },
      2027,
      2,
    );
    expect(hydrated.recordsByStudentId["00049"]?.submitted).toBe(900);
    expect(hydrated.recordsByStudentId["00049"]?.feePricingGrade).toBe("F4");
  });

  it("does not load the opening balance before the fee system start", () => {
    const hydrated = hydrateFeeRecordBootstrap(
      {
        ok: true,
        students: STUDENTS,
        openingResult: { balances: { "00049": 240 } },
      },
      2025,
      3,
    );
    expect(hydrated.openingBalanceByStudentId["00049"]).toBeUndefined();
  });
});
