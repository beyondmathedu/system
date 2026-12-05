import { describe, expect, it } from "vitest";
import { buildRoomScheduleQueryForDate } from "@/lib/tutorRoomAccess";
import { hkTodayIso } from "@/lib/examDateVisibility";
import type { ViewerContext } from "@/lib/authz";

function viewer(overrides: Partial<ViewerContext> = {}): ViewerContext {
  return {
    userId: "u1",
    email: "tutor@example.com",
    role: "tutor",
    tutorId: "T1",
    studentId: null,
    isSharedIpadTutor: false,
    allowedRoomSlugs: [],
    ...overrides,
  };
}

describe("buildRoomScheduleQueryForDate", () => {
it("keeps today rolling forward for the shared iPad account", () => {
  // Derived from the real clock: hardcoding a date here made this test fail
  // every day after the hardcoded date.
  const todayIso = hkTodayIso();
  const q = buildRoomScheduleQueryForDate(
    viewer({ isSharedIpadTutor: true }),
    todayIso,
  );
  expect(q).toBe(
    `year=${todayIso.slice(0, 4)}&month=${Number(todayIso.slice(5, 7))}&period=today`,
  );
});

it("flags a non-today date as allowPast=1", () => {
  // A day that is definitely not today.
  const pastIso = hkTodayIso() === "2020-01-01" ? "2020-01-02" : "2020-01-01";
  const q = buildRoomScheduleQueryForDate(
    viewer({ isSharedIpadTutor: true }),
    pastIso,
  );
  expect(q).toBe(
    `year=2020&month=1&period=custom&from=${pastIso}&to=${pastIso}&allowPast=1`,
  );
});

  it("falls back to the default search for a plain tutor", () => {
    const q = buildRoomScheduleQueryForDate(viewer(), "2026-12-04");
    // Plain tutors default to the whole current month.
    expect(q).toMatch(/^year=\d{4}&month=\d{1,2}&period=month$/);
  });

  it("falls back to the default search for a malformed date", () => {
    const q = buildRoomScheduleQueryForDate(
      viewer({ isSharedIpadTutor: true }),
      "not-a-date",
    );
    expect(q).toContain("period=");
  });
});
