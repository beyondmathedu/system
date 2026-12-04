import { describe, expect, it } from "vitest";
import { buildRoomScheduleQueryForDate } from "@/lib/tutorRoomAccess";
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
    const q = buildRoomScheduleQueryForDate(
      viewer({ isSharedIpadTutor: true }),
      "2026-12-04",
    );
    expect(q).toBe("year=2026&month=12&period=today");
  });

  it("flags a non-today date as allowPast=1", () => {
    const q = buildRoomScheduleQueryForDate(
      viewer({ isSharedIpadTutor: true }),
      "2026-12-03",
    );
    expect(q).toBe(
      "year=2026&month=12&period=custom&from=2026-12-03&to=2026-12-03&allowPast=1",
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
