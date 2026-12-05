/**
 * Write-time routing tests.
 *
 * These guard the failure mode that would silently corrupt money: a cross-year
 * makeup stored in TWO rows (or in the wrong row) makes the fee sheet bill it
 * twice, or not at all.
 *
 * The core invariant under test:
 *   - a reschedule entry lives in the row of its ORIGINAL lesson date;
 *   - its tick (`reschedule:{id}`) lives in the same row;
 *   - a save from EITHER year page keeps exactly one copy.
 */
import { describe, expect, it } from "vitest";
import {
  lessonStateTouchesOtherYear,
  planLessonYearStateWrite,
} from "@/lib/lessonYearStateWritePlan";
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
};

describe("planLessonYearStateWrite — entries", () => {
  it("files a cross-year makeup in its owner year, not the page year", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({ rescheduleEntries: [crossYearReschedule] }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["rescheduleEntries"],
    });

    expect(plan.get(2026)?.rescheduleEntries).toHaveLength(1);
    expect(plan.get(2027)?.rescheduleEntries ?? []).toHaveLength(0);
  });

  it("keeps a single copy when saving from the owner year page", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({ rescheduleEntries: [crossYearReschedule] }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["rescheduleEntries"],
    });

    expect(plan.get(2026)?.rescheduleEntries).toHaveLength(1);
    expect(plan.get(2027)?.rescheduleEntries ?? []).toHaveLength(0);
  });

  it("files a moved extra under the year of its lesson date", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        extraEntries: [{ id: "e1", date: "2027-01-02", originDate: "2026-12-28" }],
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["extraEntries"],
    });

    expect(plan.get(2027)?.extraEntries).toHaveLength(1);
    expect(plan.get(2026)?.extraEntries ?? []).toHaveLength(0);
  });

  it("does not write a neighbour row that has not changed", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({ rescheduleEntries: [crossYearReschedule] }),
      dbRowsByYear: {
        2026: state({ rescheduleEntries: [crossYearReschedule] }),
        2027: state(),
      },
      fields: ["rescheduleEntries"],
    });

    // 2026 already holds the entry → no rewrite needed.
    expect(plan.get(2026)).toBeUndefined();
  });
});

describe("planLessonYearStateWrite — attendance", () => {
  it("routes a makeup tick to the row that owns the makeup", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({
        attendance: { "reschedule:rs-1": true },
        rescheduleEntries: [crossYearReschedule],
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["attendance"],
    });

    expect(plan.get(2026)?.attendance?.["reschedule:rs-1"]).toBe(true);
    expect(plan.get(2027)?.attendance?.["reschedule:rs-1"]).toBeUndefined();
  });

  it("routes a tick made on the owner-year page back to the owner row", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        attendance: { "reschedule:rs-1": true },
        rescheduleEntries: [crossYearReschedule],
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["attendance"],
    });

    expect(plan.get(2026)?.attendance?.["reschedule:rs-1"]).toBe(true);
    expect(plan.get(2027)).toBeUndefined();
  });

  it("keeps date-scoped ticks in the year of the date", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        attendance: { "regular:rule-a:2026-12-28": true, "regular:rule-a:2027-01-02": true },
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["attendance"],
    });

    expect(plan.get(2026)?.attendance?.["regular:rule-a:2026-12-28"]).toBe(true);
    expect(plan.get(2026)?.attendance?.["regular:rule-a:2027-01-02"]).toBeUndefined();
    expect(plan.get(2027)?.attendance?.["regular:rule-a:2027-01-02"]).toBe(true);
  });

  it("drops the tick when the makeup is deleted", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        attendance: { "reschedule:rs-1": true },
        rescheduleEntries: [],
      }),
      dbRowsByYear: {
        2026: state({
          attendance: { "reschedule:rs-1": true },
          rescheduleEntries: [crossYearReschedule],
        }),
        2027: state(),
      },
      fields: ["attendance", "rescheduleEntries"],
    });

    expect(plan.get(2026)?.attendance?.["reschedule:rs-1"]).toBeUndefined();
    expect(plan.get(2026)?.rescheduleEntries).toHaveLength(0);
  });

  it("never leaves two copies of the same tick", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({
        attendance: { "reschedule:rs-1": true },
        rescheduleEntries: [crossYearReschedule],
      }),
      dbRowsByYear: {
        2026: state({ attendance: { "reschedule:rs-1": false } }),
        2027: state({ attendance: { "reschedule:rs-1": false } }),
      },
      fields: ["attendance"],
    });

    const owners = [...plan.entries()].filter(([, row]) =>
      Object.prototype.hasOwnProperty.call(row.attendance ?? {}, "reschedule:rs-1"),
    );
    expect(owners).toHaveLength(1);
    expect(owners[0][0]).toBe(2026);
  });
});

describe("planLessonYearStateWrite — overrides and hidden dates", () => {
  it("files a makeup slot override with its entry, not with its date", () => {
    // The override key carries the MAKEUP date (2027-01-02), but it describes
    // the makeup, which is owned by the 2026 row (original lesson date). It
    // must follow the entry, otherwise the makeup renders with the wrong room.
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        overrides: { "slot:rs:rs-1:2027-01-02": { room: "C" } },
        rescheduleEntries: [crossYearReschedule],
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["overrides"],
    });

    expect(plan.get(2026)?.overrides?.["slot:rs:rs-1:2027-01-02"]).toEqual({ room: "C" });
    expect(plan.get(2027)?.overrides?.["slot:rs:rs-1:2027-01-02"]).toBeUndefined();
  });

  it("files a regular slot override under the year of its date", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({ overrides: { "slot:rule-a:2027-01-02": { room: "C" } } }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["overrides"],
    });

    expect(plan.get(2027)?.overrides?.["slot:rule-a:2027-01-02"]).toEqual({ room: "C" });
    expect(plan.get(2026)?.overrides?.["slot:rule-a:2027-01-02"]).toBeUndefined();
  });

  it("files hidden dates under the year of the date", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({ hiddenDates: { "2026-12-28": true } }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["hiddenDates"],
    });

    expect(plan.get(2026)?.hiddenDates?.["2026-12-28"]).toBe(true);
    expect(plan.get(2027)?.hiddenDates?.["2026-12-28"]).toBeUndefined();
  });

  it("keeps a neighbour row's own overrides that the page cannot see", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2027,
      viewState: state({ overrides: {} }),
      dbRowsByYear: {
        2026: state({ overrides: { "slot:rule-a:2026-12-28": { room: "Z" } } }),
        2027: state(),
      },
      fields: ["overrides"],
    });

    // The 2026 row is untouched → no rewrite queued.
    expect(plan.get(2026)).toBeUndefined();
  });
});

describe("planLessonYearStateWrite — field isolation", () => {
  it("does not rewrite a column the save does not own", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({
        attendance: { "reschedule:rs-1": true },
        overrides: { "slot:rule-a:2026-12-28": { room: "C" } },
        rescheduleEntries: [crossYearReschedule],
      }),
      dbRowsByYear: { 2026: state(), 2027: state() },
      fields: ["rescheduleEntries"],
    });

    expect(plan.get(2026)?.attendance).toBeUndefined();
    expect(plan.get(2026)?.overrides).toBeUndefined();
    expect(plan.get(2026)?.rescheduleEntries).toHaveLength(1);
  });
});

describe("planLessonYearStateWrite — legacy data safety", () => {
  it("keeps a legacy entry with no derivable owner year", () => {
    const legacy = { id: "old-1", time: "04:30 PM", room: "B" };
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({ rescheduleEntries: [legacy] }),
      dbRowsByYear: { 2026: state({ rescheduleEntries: [legacy] }), 2027: state() },
      fields: ["rescheduleEntries"],
    });

    expect(plan.get(2026)?.rescheduleEntries).toHaveLength(1);
  });

  it("keeps a legacy attendance key whose shape is unknown", () => {
    const plan = planLessonYearStateWrite({
      viewYear: 2026,
      viewState: state({ attendance: { "weird:legacy:key": true } }),
      dbRowsByYear: { 2026: state({ attendance: { "weird:legacy:key": true } }), 2027: state() },
      fields: ["attendance"],
    });

    expect(plan.get(2026)?.attendance?.["weird:legacy:key"]).toBe(true);
  });
});

describe("lessonStateTouchesOtherYear", () => {
  it("detects a makeup owned by the neighbouring year", () => {
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2027,
        patch: { rescheduleEntries: [crossYearReschedule] },
        fields: ["rescheduleEntries"],
      }),
    ).toBe(true);
  });

  it("does not flag a same-year makeup", () => {
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2026,
        patch: { rescheduleEntries: [crossYearReschedule] },
        fields: ["rescheduleEntries"],
      }),
    ).toBe(false);
  });

  it("flags a tick on a date outside this year", () => {
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2026,
        patch: { attendance: { "regular:rule-a:2027-01-02": true } },
        fields: ["attendance"],
      }),
    ).toBe(true);
  });

  it("does not flag a same-year regular tick", () => {
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2026,
        patch: { attendance: { "regular:rule-a:2026-12-28": true } },
        fields: ["attendance"],
      }),
    ).toBe(false);
  });

  it("flags a tick on a makeup owned by the neighbouring year", () => {
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2027,
        patch: { attendance: { "reschedule:rs-1": true } },
        fields: ["attendance"],
        fullState: state({ rescheduleEntries: [crossYearReschedule] }),
      }),
    ).toBe(true);
  });

  it("does not flag a tick when only the changed key is same-year", () => {
    // The room page ticks ONE regular key; the rest of the map may hold keys
    // from other years, but that must not drag the save into the cross-year
    // path.
    expect(
      lessonStateTouchesOtherYear({
        viewYear: 2026,
        patch: {
          attendance: {
            "regular:rule-a:2026-12-28": true,
            "regular:rule-b:2027-01-02": true,
          },
        },
        fields: ["attendance"],
        changedAttendanceKeys: ["regular:rule-a:2026-12-28"],
      }),
    ).toBe(false);
  });
});
