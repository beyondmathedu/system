import { describe, expect, it } from "vitest";
import { expandFeeYearSnapshots } from "./studentFeeYearSnapshot";

describe("expandFeeYearSnapshots", () => {
  it("expands monthly snapshot JSON into normalized feeRows", () => {
    const rows = expandFeeYearSnapshots([
      {
        year: 2026,
        student_id: "00151",
        months: {
          "05": {
            submitted_amount: 280,
            submitted_lesson_count: 1,
            fee_pricing_grade: "F6",
            remarks: "paid early",
          },
          "11": {
            submitted_amount: 1280,
            submitted_lesson_count: 4,
            lesson_unit_price: 320,
            fee_pricing_grade: null,
            remarks: "",
            makeup_remarks: "",
            balance_due_remarks: "",
          },
          bad: { submitted_amount: 999 },
        },
      },
    ]);
    expect(rows).toHaveLength(2);
    const may = rows.find((r) => r.month === 5);
    const nov = rows.find((r) => r.month === 11);
    expect(may).toMatchObject({
      student_id: "00151",
      year: 2026,
      month: 5,
      submitted_amount: 280,
      submitted_lesson_count: 1,
      fee_pricing_grade: "F6",
      remarks: "paid early",
    });
    expect(nov).toMatchObject({
      student_id: "00151",
      year: 2026,
      month: 11,
      submitted_amount: 1280,
      lesson_unit_price: 320,
    });
  });

  it("ignores null / empty snapshot payloads", () => {
    expect(
      expandFeeYearSnapshots([
        { year: 2026, student_id: "00001", months: null },
        { year: 2026, student_id: "00002", months: {} },
      ]),
    ).toEqual([]);
  });
});
