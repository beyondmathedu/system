import { describe, expect, it } from "vitest";
import {
  academicYearEndIso,
  academicYearStartIso,
  lessonEditWindowForYear,
  lessonYearStateWindowYears,
} from "@/lib/lessonAcademicYearWindow";

describe("lessonEditWindowForYear", () => {
  it("lets the 2026 page reach into AY 2026-27 (2027-01-02)", () => {
    const { yearMin, yearMax } = lessonEditWindowForYear(2026);
    expect(yearMin).toBe("2026-05-01");
    expect(yearMax).toBe("2027-08-31");
    expect("2027-01-02" >= yearMin && "2027-01-02" <= yearMax).toBe(true);
  });

  it("lets the 2027 page reach back into AY 2026-27 (2026-12-28)", () => {
    const { yearMin, yearMax } = lessonEditWindowForYear(2027);
    expect(yearMin).toBe("2026-09-01");
    expect(yearMax).toBe("2028-08-31");
    expect("2026-12-28" >= yearMin && "2026-12-28" <= yearMax).toBe(true);
  });

  it("keeps 2026-05-01 (lesson system start) editable on the 2026 page", () => {
    const { yearMin } = lessonEditWindowForYear(2026);
    expect(yearMin).toBe("2026-05-01");
  });

  it("never offers dates before the lesson system start", () => {
    const { yearMin } = lessonEditWindowForYear(2027);
    expect(yearMin >= "2026-05-01").toBe(true);
  });

  it("keeps the full calendar year editable (from the system start)", () => {
    for (const year of [2026, 2027, 2028]) {
      const { yearMin, yearMax } = lessonEditWindowForYear(year);
      // Jan–Apr 2026 predates the lesson system, so only the tail of 2026 is
      // offered; from 2027 on the whole calendar year is editable.
      const yearStart = year === 2026 ? "2026-05-01" : `${year}-01-01`;
      expect(yearStart >= yearMin).toBe(true);
      expect(`${year}-12-31` <= yearMax).toBe(true);
    }
  });
});

describe("academic year bounds", () => {
  it("starts 1 Sept and ends 31 Aug the following year", () => {
    expect(academicYearStartIso(2026)).toBe("2026-09-01");
    expect(academicYearEndIso(2026)).toBe("2027-08-31");
  });
});

describe("lessonYearStateWindowYears", () => {
  it("covers the calendar year and both neighbours", () => {
    expect(lessonYearStateWindowYears(2026)).toEqual([2025, 2026, 2027]);
    expect(lessonYearStateWindowYears(2027)).toEqual([2026, 2027, 2028]);
  });
});
