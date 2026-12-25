import { describe, expect, it } from "vitest";
import {
  attendanceRecordDelta,
  buildAttendancePatchFromKeys,
  buildLessonYearStateUpsertRow,
  hasAttendancePatchChanges,
  lessonYearStateFieldsUnchanged,
  mergeOverridesPatch,
} from "@/lib/lessonYearStatePatchCore";
import {
  DEFAULT_LESSON_YEAR_STATE,
  lessonYearStateFieldsFromPatch,
} from "@/lib/lessonYearStateShared";

describe("lesson year state patch upsert", () => {
  it("builds partial row for attendance-only save", () => {
    const row = buildLessonYearStateUpsertRow(
      "S00001",
      2026,
      {
        attendance: { "regular:abc": true },
        overrides: { "2026-05-01": { tutor: "Li" } },
      },
      ["attendance"],
    );

    expect(row).toMatchObject({
      student_id: "S00001",
      year: 2026,
      attendance: { "regular:abc": true },
    });
    expect(row).not.toHaveProperty("overrides");
    expect(row).not.toHaveProperty("hidden_dates");
    expect(row).not.toHaveProperty("reschedule_entries");
    expect(row).not.toHaveProperty("extra_entries");
  });

  it("derives dirty fields from patch object keys", () => {
    expect(
      lessonYearStateFieldsFromPatch({
        overrides: { "2026-05-01": { lessonSummary: "test" } },
      }),
    ).toEqual(["overrides"]);
  });

  it("detects unchanged dirty fields", () => {
    const state = {
      ...DEFAULT_LESSON_YEAR_STATE,
      attendance: { a: true },
      overrides: { d: { tutor: "Li" } },
    };
    expect(lessonYearStateFieldsUnchanged(state, ["attendance"], state)).toBe(true);
    expect(
      lessonYearStateFieldsUnchanged(
        { ...state, attendance: { a: false } },
        ["attendance"],
        state,
      ),
    ).toBe(false);
  });

  it("builds minimal attendance RPC patch from dirty keys", () => {
    expect(
      buildAttendancePatchFromKeys(
        { "regular:abc": true, "regular:def": false },
        ["regular:abc"],
      ),
    ).toEqual({ "regular:abc": true });
  });

  it("computes attendance delta without false noise", () => {
    expect(attendanceRecordDelta({ a: false, b: true }, {})).toEqual({ b: true });
    expect(attendanceRecordDelta({ a: true }, { a: false })).toEqual({ a: true });
    expect(attendanceRecordDelta({ a: true }, { a: true })).toEqual({});
  });

  it("does not call the attendance RPC with an empty patch", () => {
    expect(hasAttendancePatchChanges({})).toBe(false);
    expect(hasAttendancePatchChanges({ "regular:x": true })).toBe(true);
  });

  it("merges a lesson summary into a room-overridden slot without losing the room", () => {
    const key = "slot:1797582434319-1:2026-12-25";
    expect(
      mergeOverridesPatch(
        { [key]: { room: "M前" }, "slot:other:2026-12-25": { tutor: "Li" } },
        { [key]: { lessonSummary: "ETQ Quadrilaterals LQ" } },
      ),
    ).toEqual({
      [key]: { room: "M前", lessonSummary: "ETQ Quadrilaterals LQ" },
      "slot:other:2026-12-25": { tutor: "Li" },
    });
  });
});
