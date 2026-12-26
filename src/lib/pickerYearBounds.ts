import { MAX_LESSON_YEAR } from "@/lib/lessonCalendar";

/**
 * Shared year bounds for calendar pickers and year-scoped API validation.
 *
 * 2026 is the historical lesson-system start; 2099 is a sanity ceiling shared
 * with {@link MAX_LESSON_YEAR} in lessonCalendar.ts. No fixed "current year + N"
 * cap — the school must be able to open 2028, 2029 and every following year.
 */

export const PICKER_MIN_YEAR = 2020;
export const PICKER_MAX_YEAR = MAX_LESSON_YEAR;

/** Clamp an arbitrary year to the supported picker/API range. */
export function clampPickerYear(year: number): number {
  if (!Number.isFinite(year)) return PICKER_MIN_YEAR;
  return Math.min(PICKER_MAX_YEAR, Math.max(PICKER_MIN_YEAR, Math.floor(year)));
}

/** Lower/upper `<input min/max>` date attributes for the supported range. */
export function pickerDateBounds(): {
  minDate: string;
  maxDate: string;
  minMonth: string;
  maxMonth: string;
} {
  return {
    minDate: `${PICKER_MIN_YEAR}-01-01`,
    maxDate: `${PICKER_MAX_YEAR}-12-31`,
    minMonth: `${PICKER_MIN_YEAR}-01`,
    maxMonth: `${PICKER_MAX_YEAR}-12`,
  };
}
