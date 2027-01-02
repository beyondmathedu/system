import { describe, expect, it } from "vitest";
import { patchFromLessonYearState } from "@/lib/lessonYearStatePatchCore";
import { lessonYearStateFieldsFromPatch, DEFAULT_LESSON_YEAR_STATE } from "@/lib/lessonYearStateShared";

describe("pending makeup save patch", () => {
  it("marks both overrides and rescheduleEntries dirty when saving a pending makeup", () => {
    const pendingEntry = {
      id: "rs-pending",
      fromDate: "2027-01-02",
      toDate: "",
      time: "",
      room: "",
      pending: true,
      fromScheduleRuleId: "bulk-20260501-sat1300-00153-5",
      fromTime: "01:00 PM",
      fromRoom: "Hope",
    };
    const patch = {
      rescheduleEntries: [pendingEntry],
      overrides: {},
    };

    const fields = lessonYearStateFieldsFromPatch(patch);
    expect(fields).toEqual(["overrides", "rescheduleEntries"]);
    expect(patchFromLessonYearState({ ...DEFAULT_LESSON_YEAR_STATE, ...patch }, fields)).toEqual(patch);
  });
});
