/**
 * Academic-year editing window for the student lesson year page.
 *
 * The lesson year pages are keyed by CALENDAR year (`/students/{id}/lessons/2026`),
 * but the school year runs Sept → Aug. A lesson on 2026-12-28 and a lesson on
 * 2027-01-02 belong to the SAME academic year (2026-27), so admins must be able
 * to move a lesson across that boundary — the page must not hard-block it with
 * a "must be within <calendar year>" guard.
 *
 * The editable window for a calendar year page is the UNION of the calendar
 * year itself and the academic years that straddle it:
 *
 *   2026 page → 2026-05-01 … 2027-08-31   (2025-26 tail + 2026-27)
 *   2027 page → 2026-09-01 … 2028-08-31   (2026-27 + 2027-28)
 *
 * The lower bound never goes before the lesson-system start (2026-05-01),
 * because no lesson exists before then.
 */

import {
  getLessonSystemStartIso,
  LESSON_SYSTEM_START_YEAR,
  LESSON_SYSTEM_START_MONTH,
} from "@/lib/lessonSystemStart";

/** First day of the academic year that starts in `calendarYear` (Sept 1). */
export function academicYearStartIso(calendarYear: number): string {
  return `${calendarYear}-09-01`;
}

/** Last day of the academic year that starts in `calendarYear` (next Aug 31). */
export function academicYearEndIso(calendarYear: number): string {
  return `${calendarYear + 1}-08-31`;
}

/** Earliest date the lesson system knows about at all. */
function globalLessonSystemStartIso(): string {
  return `${LESSON_SYSTEM_START_YEAR}-${String(LESSON_SYSTEM_START_MONTH).padStart(2, "0")}-01`;
}

/**
 * Editable date range for a lesson year page.
 *
 * `yearMin` = the earliest of the lesson-system start and the previous
 * academic year's Sept 1 — clamped so we never offer pre-system dates.
 * `yearMax` = the latest of this calendar year's Dec 31 and this academic
 * year's Aug 31.
 */
export function lessonEditWindowForYear(calendarYear: number): {
  yearMin: string;
  yearMax: string;
} {
  const systemStart = globalLessonSystemStartIso();
  const yearSystemStart = getLessonSystemStartIso(calendarYear);

  // The reachable lower bound is the earliest candidate, but never before the
  // lesson system existed (2026-05-01) — the 2026 page's previous academic
  // year (2025-09-01) predates the system and must be clamped away.
  const candidates = [
    yearSystemStart,
    `${calendarYear}-01-01`,
    academicYearStartIso(calendarYear - 1),
  ].sort();

  const earliest = candidates[0] ?? systemStart;
  const yearMin = earliest < systemStart ? systemStart : earliest;
  const yearMax = [`${calendarYear}-12-31`, academicYearEndIso(calendarYear)].sort()[1] ??
    `${calendarYear}-12-31`;

  return { yearMin, yearMax };
}

/**
 * Calendar years whose `student_lessons_year_state` rows can hold data a
 * lesson year page for `calendarYear` has to see.
 *
 * The page shows calendar-year rows, and the editable window reaches into the
 * neighbouring academic year, so an adjacent row may hold relevant entries —
 * e.g. a makeup booked on 2027-01-02 for a lesson cancelled on 2026-12-28 is
 * owned by the 2026 row but shows up in the 2027 page.
 */
export function lessonYearStateWindowYears(calendarYear: number): number[] {
  return [calendarYear - 1, calendarYear, calendarYear + 1];
}
