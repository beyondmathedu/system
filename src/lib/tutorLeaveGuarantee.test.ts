/**
 * Tutor 0·Single guarantee for slots where the rostered student was on leave.
 *
 * The behaviour under test lives in roomScheduleAggregate.ts (candidate filter)
 * + tutorMonthlyPayroll.ts (materialise). This test reproduces the candidate
 * filter against the real schedule builder so we can assert:
 *
 *   1. A slot whose only student is on leave (Pending makeup) DOES produce a
 *      0·Single guarantee — the tutor turned up but had no student.
 *   2. Once the admin schedules the makeup, the original slot flips from
 *      `Pending makeup` to `取消`, but the guarantee MUST NOT disappear
 *      (historical payroll stays stable).
 *   3. A slot where the student was hidden by an inactive / graduated period
 *      still produces NO guarantee.
 */
import { describe, expect, it } from "vitest";
import {
  buildYearScheduleRowsForMonth,
  type YearLessonRecord,
  type YearLessonState,
} from "@/lib/yearScheduleCore";
import { isTutorMonthAttendanceMarked } from "@/lib/lessonScheduleVersions";
import { PENDING_MAKEUP_TYPE_LABEL, rescheduleFromDates } from "@/lib/pendingMakeup";
import { materializeTutorMonthPayRows } from "@/lib/tutorMonthlyPayroll";
import type { TutorMonthLessonRow } from "@/lib/roomScheduleAggregate";

const TUTOR = "Samuel";
const TODAY = "2026-12-05";

function emptyState(): YearLessonState {
  return {
    attendance: {},
    hiddenDates: {},
    overrides: {},
    rescheduleEntries: [],
    extraEntries: [],
  };
}

/** Friday 04:30 PM room B — the slot Samuel owns. */
function fridayRule(): YearLessonRecord {
  return {
    id: "rule-friday-b",
    effectiveDate: "2026-05-01",
    weekday: "五",
    time: "04:30 PM",
    room: "B",
    tutor: TUTOR,
    createdAt: 1,
  };
}

/**
 * Mirrors the candidate filter in roomScheduleAggregate.ts.
 * `keepLeave` = true → patched behaviour (leave / moved makeup still counts).
 */
function candidatesFor(
  records: YearLessonRecord[],
  state: YearLessonState,
  opts: { keepLeave: boolean; hidden?: boolean },
): TutorMonthLessonRow[] {
  const makeupFromDates = rescheduleFromDates(state.rescheduleEntries);
  const rows = buildYearScheduleRowsForMonth(records, state, 2026, 12, {}).filter((r) => {
    if (opts.keepLeave) {
      if (r.lessonType === "取消") return makeupFromDates.has(r.date);
      return true;
    }
    return r.lessonType !== "取消" && r.lessonType !== PENDING_MAKEUP_TYPE_LABEL;
  });

  const out: TutorMonthLessonRow[] = [];
  for (const r of rows) {
    if (r.tutorDisplay.trim() !== TUTOR) continue;
    const attended = isTutorMonthAttendanceMarked(state.attendance, {
      attendanceKey: r.attendanceKey,
      dateIso: r.date,
      lessonType: r.lessonType,
      scheduleRuleId: r.scheduleRuleId,
    });
    // stand-in for shouldHideScheduledLessonForInactivePeriod
    if (opts.hidden && !attended) continue;
    out.push({
      rowKey: `s:${r.rowId}`,
      studentId: "00001",
      studentName: "Student",
      grade: "F3",
      dateIso: r.date,
      dateDisplay: r.date,
      weekdayDisplay: "五",
      time: r.time,
      room: r.room,
      lessonType: r.lessonType,
      note: "",
      attended,
      sortTime: r.sortTime,
    });
  }
  return out;
}

function guarantees(
  records: YearLessonRecord[],
  state: YearLessonState,
  opts: { keepLeave: boolean; hidden?: boolean } = { keepLeave: true },
) {
  return materializeTutorMonthPayRows(candidatesFor(records, state, opts), TODAY).filter(
    (r) => r.zeroAttendanceGuarantee,
  );
}

describe("tutor 0·Single guarantee when the rostered student is on leave", () => {
  it("guarantees Single when the only student is on Pending makeup", () => {
    const state = emptyState();
    state.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "",
      time: "04:30 PM",
      room: "B",
      pending: true,
    });

    const g = guarantees([fridayRule()], state);
    expect(g).toHaveLength(1);
    expect(g[0]?.dateIso).toBe("2026-12-04");
    expect(g[0]?.time).toBe("04:30 PM");
    expect(g[0]?.room).toBe("B");
  });

  it("KEEPS the guarantee once the makeup is scheduled (no flip-flop)", () => {
    const state = emptyState();
    // makeup already arranged → the original row renders as 取消, not Pending makeup
    state.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "2026-12-19",
      time: "10:00 AM",
      room: "B",
      pending: false,
    });

    const g = guarantees([fridayRule()], state);
    expect(g).toHaveLength(1);
    expect(g[0]?.dateIso).toBe("2026-12-04");
  });

  it("produces the same guarantee slot whether leave is pending or arranged", () => {
    const pendingState = emptyState();
    pendingState.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "",
      time: "04:30 PM",
      room: "B",
      pending: true,
    });
    const arrangedState = emptyState();
    arrangedState.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "2026-12-19",
      time: "10:00 AM",
      room: "B",
      pending: false,
    });

    const pendingKey = guarantees([fridayRule()], pendingState).map(
      (r) => `${r.dateIso}|${r.time}|${r.room}`,
    );
    const arrangedKey = guarantees([fridayRule()], arrangedState).map(
      (r) => `${r.dateIso}|${r.time}|${r.room}`,
    );
    expect(arrangedKey).toEqual(pendingKey);
  });

  it("does NOT guarantee when the student is hidden by an inactive period", () => {
    const state = emptyState();
    state.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "",
      time: "04:30 PM",
      room: "B",
      pending: true,
    });

    const g = guarantees([fridayRule()], state, { keepLeave: true, hidden: true });
    expect(g).toHaveLength(0);
  });

  it("old behaviour produced no guarantee at all for a pending-makeup slot", () => {
    const state = emptyState();
    state.rescheduleEntries.push({
      id: "rs-1",
      fromDate: "2026-12-04",
      toDate: "",
      time: "04:30 PM",
      room: "B",
      pending: true,
    });

    expect(guarantees([fridayRule()], state, { keepLeave: false })).toHaveLength(0);
  });
});
