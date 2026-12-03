import { describe, expect, it } from "vitest";
import { inferGradeAtSheetEnd, inferGradeOnDate } from "@/lib/inferStudentGrade";

/** Today is fixed so the forward/backward projection is deterministic. */
const TODAY = "2026-12-03";

describe("inferGradeAtSheetEnd — past months (roll back)", () => {
  it("keeps the current grade for months after the last Sept 1 promotion", () => {
    // Today is Dec 2026, so Sept 1 2026 already happened.
    expect(inferGradeAtSheetEnd("F3", 2026, 12, null, TODAY)).toBe("F3");
    expect(inferGradeAtSheetEnd("F3", 2026, 9, null, TODAY)).toBe("F3");
  });

  it("rolls back for months before the last Sept 1 promotion", () => {
    // A student who is F4 now (AY 2026-27) was F3 in AY 2025-26 (Jan-Aug 2026).
    expect(inferGradeAtSheetEnd("F4", 2026, 1, null, TODAY)).toBe("F3");
    expect(inferGradeAtSheetEnd("F4", 2026, 6, null, TODAY)).toBe("F3");
    expect(inferGradeAtSheetEnd("F4", 2026, 8, null, TODAY)).toBe("F3");
    // Sept-Dec 2026 is after the promotion → current grade.
    expect(inferGradeAtSheetEnd("F4", 2026, 9, null, TODAY)).toBe("F4");
  });
});

describe("inferGradeAtSheetEnd — future months (roll forward)", () => {
  it("projects the Sept 2027 promotion for AY 2027-28 months", () => {
    // Jan-Aug 2027 is still AY 2026-27 → current grade (F3).
    expect(inferGradeAtSheetEnd("F3", 2027, 1, null, TODAY)).toBe("F3");
    expect(inferGradeAtSheetEnd("F3", 2027, 8, null, TODAY)).toBe("F3");
    // Sept 2027 onwards is AY 2027-28 → promoted to F4.
    expect(inferGradeAtSheetEnd("F3", 2027, 9, null, TODAY)).toBe("F4");
    expect(inferGradeAtSheetEnd("F3", 2027, 12, null, TODAY)).toBe("F4");
  });

  it("projects two promotions for AY 2028-29", () => {
    expect(inferGradeAtSheetEnd("F3", 2028, 8, null, TODAY)).toBe("F4");
    expect(inferGradeAtSheetEnd("F3", 2028, 9, null, TODAY)).toBe("F5");
  });

  it("caps the projected grade at F6", () => {
    expect(inferGradeAtSheetEnd("F6", 2027, 9, null, TODAY)).toBe("F6");
    expect(inferGradeAtSheetEnd("F5", 2027, 9, null, TODAY)).toBe("F6");
  });

  it("respects held-back years in the future projection", () => {
    // 2027 Sept promotion is skipped (留班), so still F3 in Sept 2027.
    expect(inferGradeAtSheetEnd("F3", 2027, 9, [2027], TODAY)).toBe("F3");
    expect(inferGradeAtSheetEnd("F3", 2028, 9, [2027], TODAY)).toBe("F4");
  });

  it("does not project a promotion for a sheet month before today", () => {
    expect(inferGradeAtSheetEnd("F3", 2026, 12, null, TODAY)).toBe("F3");
  });
});

describe("inferGradeOnDate — future dates", () => {
  it("returns the projected grade for a future date", () => {
    expect(inferGradeOnDate("F3", "2027-09-15", null, TODAY)).toBe("F4");
    expect(inferGradeOnDate("F3", "2027-06-15", null, TODAY)).toBe("F3");
    // June 2026 is before the Sept 2026 promotion → rolled back one level.
    expect(inferGradeOnDate("F3", "2026-06-15", null, TODAY)).toBe("F2");
  });
});
