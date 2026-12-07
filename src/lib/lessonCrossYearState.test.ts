/**
 * Cross-year lesson state: ownership, read-time merge, write-time split.
 *
 * These tests guard the two failure modes that would corrupt tutor payroll:
 *   1. A makeup booked across New Year (2026-12-28 → 2027-01-02) must appear
 *      in BOTH year views, and the 2026 view must still show the cancelled
 *      original so the 0·Single guarantee keeps its stable slot.
 *   2. The entry must be stored in exactly ONE row (never duplicated), and a
 *      write from either page must land back in the owner row.
 */
import { describe, expect, it } from "vitest";
import {
  extraEntryOwnerYear,
  mergeLessonYearStatesForView,
  rescheduleEntryOwnerYear,
  splitEntriesByOwnerYear,
} from "@/lib/lessonCrossYearState";
import type { StudentLesson2026State } from "@/lib/lessonYearStateShared";

function state(partial: Partial<StudentLesson2026State> = {}): StudentLesson2026State {
  return {
    attendance: {},
    hiddenDates: {},
    overrides: {},
    rescheduleEntries: [],
    extraEntries: [],
    ...partial,
  };
}

const crossYearReschedule = {
  id: "rs-1",
  fromDate: "2026-12-28",
  toDate: "2027-01-02",
  time: "04:30 PM",
  room: "B",
  pending: false,
};

describe("owner year", () => {
  it("owns a reschedule by its original lesson date", () => {
    expect(rescheduleEntryOwnerYear(crossYearReschedule)).toBe(2026);
  });

  it("owns a pending makeup by its original lesson date", () => {
    expect(
      rescheduleEntryOwnerYear({ id: "x", fromDate: "2026-12-28", toDate: "" }),
    ).toBe(2026);
  });

  it("owns an extra by its lesson date, not its origin date", () => {
    expect(
      extraEntryOwnerYear({ id: "e1", date: "2027-01-02", originDate: "2026-12-28" }),
    ).toBe(2027);
  });

  it("falls back to the origin date when an extra has no date", () => {
    expect(extraEntryOwnerYear({ id: "e1", date: "", originDate: "2026-12-28" })).toBe(2026);
  });
});

describe("mergeLessonYearStatesForView", () => {
  it("shows a cross-year makeup in the next year's view", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({ rescheduleEntries: [crossYearReschedule] }),
      2027: state(),
    });
    expect(merged.rescheduleEntries).toHaveLength(1);
    expect((merged.rescheduleEntries[0] as { id: string }).id).toBe("rs-1");
  });

  it("keeps the cross-year makeup visible in its owner year", () => {
    const merged = mergeLessonYearStatesForView(2026, {
      2026: state({ rescheduleEntries: [crossYearReschedule] }),
      2027: state(),
    });
    expect(merged.rescheduleEntries).toHaveLength(1);
  });

  it("carries the makeup tick from the owner row", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({
        rescheduleEntries: [crossYearReschedule],
        attendance: { "reschedule:rs-1": true },
      }),
      2027: state(),
    });
    expect(merged.attendance["reschedule:rs-1"]).toBe(true);
  });

  it("carries the makeup's room override with the entry", () => {
    // The override key holds the MAKEUP date (2027-01-02), but the makeup is
    // owned by the 2026 row. Without carrying it, the 2027 page would show
    // the makeup with the wrong room.
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({
        rescheduleEntries: [crossYearReschedule],
        overrides: { "slot:rs:rs-1:2027-01-02": { room: "C" } },
      }),
      2027: state(),
    });
    expect(merged.overrides["slot:rs:rs-1:2027-01-02"]).toEqual({ room: "C" });
  });

  it("does not duplicate an entry that exists in both rows", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({ rescheduleEntries: [crossYearReschedule] }),
      2027: state({ rescheduleEntries: [crossYearReschedule] }),
    });
    expect(merged.rescheduleEntries).toHaveLength(1);
  });

  it("carries date-scoped attendance only into its own year", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({ attendance: { "regular:rule-a:2026-12-28": true } }),
      2027: state(),
    });
    expect(merged.attendance["regular:rule-a:2026-12-28"]).toBeUndefined();
  });

  it("carries date-scoped attendance into the year that owns the date", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({ attendance: { "regular:rule-a:2027-01-02": true } }),
      2027: state(),
    });
    expect(merged.attendance["regular:rule-a:2027-01-02"]).toBe(true);
  });

  it("carries hidden dates and overrides by their date", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({
        hiddenDates: { "2027-01-02": true },
        overrides: { "slot:rule-a:2027-01-02": { room: "C" } },
      }),
      2027: state(),
    });
    expect(merged.hiddenDates["2027-01-02"]).toBe(true);
    expect(merged.overrides["slot:rule-a:2027-01-02"]).toEqual({ room: "C" });
  });

  it("does not carry a year-unrelated hidden date across", () => {
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({ hiddenDates: { "2026-12-28": true } }),
      2027: state(),
    });
    expect(merged.hiddenDates["2026-12-28"]).toBeUndefined();
  });

  it("ignores an entry whose owner year does not match the row it sits in", () => {
    // Defensive: a 2027-owned entry parked in the 2026 row must not leak.
    const merged = mergeLessonYearStatesForView(2027, {
      2026: state({
        rescheduleEntries: [{ id: "bad", fromDate: "2027-05-01", toDate: "2027-06-01" }],
      }),
      2027: state(),
    });
    expect(merged.rescheduleEntries).toHaveLength(0);
  });

  it("returns the own-year state untouched when there are no neighbours", () => {
    const own = state({ rescheduleEntries: [crossYearReschedule] });
    const merged = mergeLessonYearStatesForView(2026, { 2026: own });
    expect(merged.rescheduleEntries).toHaveLength(1);
  });
});

describe("splitEntriesByOwnerYear", () => {
  it("writes a cross-year makeup back to its owner year", () => {
    const { rescheduleByYear } = splitEntriesByOwnerYear([crossYearReschedule], []);
    expect(rescheduleByYear.get(2026)).toHaveLength(1);
    expect(rescheduleByYear.get(2027)).toBeUndefined();
  });

  it("writes a moved extra to the year of its lesson date", () => {
    const { extraByYear } = splitEntriesByOwnerYear(
      [],
      [{ id: "e1", date: "2027-01-02", originDate: "2026-12-28" }],
    );
    expect(extraByYear.get(2027)).toHaveLength(1);
    expect(extraByYear.get(2026)).toBeUndefined();
  });

  it("splits entries across several years", () => {
    const { rescheduleByYear } = splitEntriesByOwnerYear(
      [
        { id: "a", fromDate: "2026-12-28", toDate: "2027-01-02" },
        { id: "b", fromDate: "2027-01-05", toDate: "2027-02-01" },
        { id: "c", fromDate: "2028-01-05", toDate: "2028-02-01" },
      ],
      [],
    );
    expect(rescheduleByYear.get(2026)).toHaveLength(1);
    expect(rescheduleByYear.get(2027)).toHaveLength(1);
    expect(rescheduleByYear.get(2028)).toHaveLength(1);
  });
});
