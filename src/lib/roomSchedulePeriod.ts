/**
 * Room period (today / week / month / custom) ↔ lesson year anchoring.
 *
 * "Today" and "This Week" are anchored to the actual calendar date, NOT to the
 * `year` query parameter. When the URL carries a future year (e.g. `year=2027`
 * while today is 2026-12-03) the schedule expansion used 2027 dates while the
 * date filter compared against today's 2026 date, so every room matched 0
 * lessons.
 *
 * "This Month" keeps using the requested year+month (it is an explicit
 * calendar-month view). "Selected period" (custom) is anchored to the year of
 * the range start.
 */

/** Periods whose date range is derived from "today" rather than the URL year. */
export type RoomPeriodKind = "today" | "week" | "month" | "custom";

export type RoomPeriodYearInput = {
  period: RoomPeriodKind;
  /** `year` from the query string. */
  requestedYear: number;
  /** `month` from the query string (1–12). */
  requestedMonth: number;
  /** Today's HK date (YYYY-MM-DD). */
  todayIso: string;
  /** Custom range start (YYYY-MM-DD), when period === "custom". */
  fromIso?: string;
  /** Custom range end (YYYY-MM-DD), when period === "custom". */
  toIso?: string;
};

export type RoomPeriodYearResult = {
  /** Lesson year to load schedule data + year state for. */
  year: number;
  /** Lesson month to load (1–12). */
  month: number;
  /** True when the year/month were re-anchored to today's calendar date. */
  anchoredToToday: boolean;
};

function yearOf(iso: string): number | null {
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(String(iso ?? "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  return Number.isFinite(y) ? y : null;
}

function monthOf(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(iso ?? "").trim());
  if (!m) return null;
  const mo = Number(m[2]);
  return Number.isFinite(mo) && mo >= 1 && mo <= 12 ? mo : null;
}

/**
 * Resolve which lesson year/month a room period should load.
 *
 * - `today` / `week`: today's calendar year + today's month (ignores URL year).
 * - `month`: the requested year + month.
 * - `custom`: the year of the range start + that range's month.
 */
export function resolveRoomPeriodYear(input: RoomPeriodYearInput): RoomPeriodYearResult {
  const { period, requestedYear, requestedMonth, todayIso } = input;

  if (period === "today" || period === "week") {
    const todayYear = yearOf(todayIso);
    const todayMonth = monthOf(todayIso);
    if (todayYear == null || todayMonth == null) {
      return { year: requestedYear, month: requestedMonth, anchoredToToday: false };
    }
    return {
      year: todayYear,
      month: todayMonth,
      anchoredToToday: todayYear !== requestedYear || todayMonth !== requestedMonth,
    };
  }

  if (period === "custom") {
    const fromYear = yearOf(input.fromIso ?? "");
    const fromMonth = monthOf(input.fromIso ?? "");
    if (fromYear == null) {
      return { year: requestedYear, month: requestedMonth, anchoredToToday: false };
    }
    return {
      year: fromYear,
      month: fromMonth ?? requestedMonth,
      anchoredToToday: false,
    };
  }

  // month view keeps the explicitly requested year + month.
  return { year: requestedYear, month: requestedMonth, anchoredToToday: false };
}
