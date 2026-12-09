/**
 * Billable lesson dates for the fee record sheet (L columns / expected tuition).
 * Uses yearScheduleCore so reschedule, hidden_dates, and multi-rule days match the lesson pages.
 */

import { readYmdParts } from "@/lib/intlFormatParts";
import { isScheduleAttendanceMarked } from "@/lib/lessonScheduleVersions";
import { PENDING_MAKEUP_TYPE_LABEL } from "@/lib/pendingMakeup";
import {
  buildYearScheduleRowsForMonth,
  formatDateSlash,
  type BuiltScheduleRow,
  type YearLessonRecord,
  type YearLessonState,
} from "@/lib/yearScheduleCore";

const BILLABLE_LESSON_TYPES = new Set<string>([
  "恆常",
  "補堂",
  "加堂",
  PENDING_MAKEUP_TYPE_LABEL,
]);

const HK_WEEKDAY_SHORT_TO_CN: Record<string, string> = {
  Mon: "一",
  Tue: "二",
  Wed: "三",
  Thu: "四",
  Fri: "五",
  Sat: "六",
  Sun: "日",
};

/** "2026-05-08" → "8/5" (day/month) */
export function isoYmdToMonthDay(iso: string): string {
  return formatDateSlash(String(iso ?? "").trim());
}

/** L-column display: reschedule slots show original → makeup date (e.g. 12/6→2/7). */
export function formatRescheduleLColumnDisplay(fromDate: string, toDate: string): string {
  const fromDisplay = isoYmdToMonthDay(fromDate);
  const toDisplay = isoYmdToMonthDay(toDate);
  if (fromDisplay && toDisplay && fromDisplay !== toDisplay) {
    return `${fromDisplay}→${toDisplay}`;
  }
  return fromDisplay || toDisplay;
}

/** @deprecated Use formatRescheduleLColumnDisplay for L columns; kept for callers on schedule rows. */
export function formatFeeRecordAttendedDateDisplay(
  row: Pick<BuiltScheduleRow, "date" | "lessonType" | "rowKind" | "rowId">,
  state: YearLessonState,
): string {
  const toDisplay = isoYmdToMonthDay(row.date);
  if (row.lessonType !== "補堂" || row.rowKind !== "reschedule") {
    return toDisplay;
  }
  const entryId = row.rowId.startsWith("reschedule-") ? row.rowId.slice("reschedule-".length) : "";
  const entry = entryId ? state.rescheduleEntries?.find((e) => e.id === entryId) : undefined;
  if (entry?.fromDate && entry.toDate) {
    return formatRescheduleLColumnDisplay(entry.fromDate, entry.toDate);
  }
  return toDisplay;
}

type AttendedDateSlot = { dateIso: string; display: string };

function monthIsoPrefix(year: number, month1to12: number): string {
  return `${year}-${String(month1to12).padStart(2, "0")}`;
}

function isRescheduleEntryAttended(
  entry: { id: string; toDate: string },
  state: YearLessonState,
): boolean {
  return isScheduleAttendanceMarked(state.attendance, {
    attendanceKey: `reschedule:${entry.id}`,
    dateIso: entry.toDate,
    lessonType: "補堂",
  });
}

function sortAttendedDateSlots(slots: AttendedDateSlot[]): AttendedDateSlot[] {
  return [...slots].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}

function toHkIsoDateFromMs(ms: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const { y, m, d } = readYmdParts(parts, { y: "2026", m: "01", d: "01" });
  return `${y}-${m}-${d}`;
}

function sortMonthDayDates(dates: string[]): string[] {
  const copied = [...dates];
  copied.sort((a, b) => {
    const [ad, am] = a.split("/").map((v) => Number(v));
    const [bd, bm] = b.split("/").map((v) => Number(v));
    if (am !== bm) return am - bm;
    return ad - bd;
  });
  return copied;
}

function hasBillableScheduleOverrides(state: YearLessonState): boolean {
  return (state.rescheduleEntries?.length ?? 0) > 0 || (state.extraEntries?.length ?? 0) > 0;
}

function collectBillableDatesFromScheduleRows(params: {
  records: YearLessonRecord[];
  state: YearLessonState;
  year: number;
  month1to12: number;
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { records, state, year, month1to12, isDateInactive } = params;
  const prefix = monthIsoPrefix(year, month1to12);
  const rows = buildYearScheduleRowsForMonth(records, state, year, month1to12);
  const dates: string[] = [];
  for (const row of rows) {
    if (row.rowKind === "cancelled_original") {
      if (isDateInactive?.(row.date)) continue;
      dates.push(isoYmdToMonthDay(row.date));
      continue;
    }
    // Reschedule makeup dates belong to the original month, not the target month.
    if (row.rowKind === "reschedule") continue;
    if (!BILLABLE_LESSON_TYPES.has(row.lessonType)) continue;
    if (isDateInactive?.(row.date)) continue;
    dates.push(isoYmdToMonthDay(row.date));
  }

  // Empty schedule records still store reschedule entries; bill the from-date month.
  for (const entry of state.rescheduleEntries ?? []) {
    if (entry.pending) continue;
    const fromDate = String(entry.fromDate ?? "").trim();
    const toDate = String(entry.toDate ?? "").trim();
    if (!fromDate.startsWith(prefix) || !toDate) continue;
    if (isDateInactive?.(fromDate)) continue;
    const display = isoYmdToMonthDay(fromDate);
    if (!dates.includes(display)) dates.push(display);
  }

  return dates;
}

function buildLegacyWeekdayLessonDatesForMonth(params: {
  year: number;
  month1to12: number;
  weekdays: string[];
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { year, month1to12, weekdays, isDateInactive } = params;
  const baseMap: Record<string, string[]> = {
    一: [],
    二: [],
    三: [],
    四: [],
    五: [],
    六: [],
    日: [],
  };
  const daysInMonth = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  const weekdayFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Hong_Kong",
    weekday: "short",
  });
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month1to12).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (isDateInactive?.(iso)) continue;
    const dt = new Date(Date.UTC(year, month1to12 - 1, d, 12));
    const short = weekdayFormatter.format(dt);
    const cn = HK_WEEKDAY_SHORT_TO_CN[short];
    if (cn) baseMap[cn].push(`${d}/${month1to12}`);
  }

  const base: string[] = [];
  for (const wd of weekdays) {
    base.push(...(baseMap[wd] ?? []));
  }
  return sortMonthDayDates(base);
}

export function normalizeFeeLessonRecords(raw: unknown): YearLessonRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const o = item as Record<string, unknown>;
      const weekday = String(o.weekday ?? o.week_day ?? o.weekDay ?? "").trim();
      const room = String(o.room ?? o.classroom ?? o.room_name ?? "").trim();
      const time = String(o.time ?? o.lesson_time ?? "").trim();
      const effectiveDate =
        typeof o.effectiveDate === "string"
          ? o.effectiveDate
          : typeof o.effective_date === "string"
            ? o.effective_date
            : undefined;
      const createdAtRaw = o.createdAt ?? o.created_at ?? 0;
      return {
        id: typeof o.id === "string" ? o.id : undefined,
        effectiveDate,
        weekday,
        time,
        room,
        tutor: typeof o.tutor === "string" ? o.tutor : undefined,
        lessonSummary: typeof o.lessonSummary === "string" ? o.lessonSummary : undefined,
        createdAt: Number(createdAtRaw) || 0,
      } as YearLessonRecord;
    })
    .filter((r) => r.weekday && r.room);
}

const YEAR_LESSON_STATE_FIELDS = [
  "attendance",
  "hiddenDates",
  "overrides",
  "rescheduleEntries",
  "extraEntries",
] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

/**
 * True when `v` looks like a `{ studentId: state }` map rather than a single
 * student's state. A real state only ever has the five known field keys, so any
 * other key means the caller passed one level too high.
 */
function looksLikeStudentIdMap(v: Record<string, unknown>): boolean {
  const keys = Object.keys(v);
  if (keys.length === 0) return false;
  return keys.some((k) => !(YEAR_LESSON_STATE_FIELDS as readonly string[]).includes(k));
}

/**
 * Normalize a single student's lesson state.
 *
 * Accepts `unknown` because it also consumes raw client payloads, but it fails
 * loudly instead of silently returning an empty state: passing the year-level
 * `{ studentId: state }` map used to drop every attendance tick and reschedule
 * entry, which quietly under-counted billable lessons. That mistake is now an
 * error in dev/test and a console warning in production, so the page keeps
 * rendering instead of crashing.
 */
export function toYearLessonStateFromClient(state: unknown): YearLessonState {
  if (!isPlainObject(state)) {
    return {
      attendance: {},
      hiddenDates: {},
      overrides: {},
      rescheduleEntries: [],
      extraEntries: [],
    };
  }
  if (looksLikeStudentIdMap(state)) {
    const message =
      `toYearLessonStateFromClient received a { studentId: state } map, not a single student's state. ` +
      `Use pickLessonYearStateForStudent(yearStateByYear, year, studentId) to drill down first. ` +
      `Keys: ${Object.keys(state).slice(0, 5).join(", ")}`;
    if (process.env.NODE_ENV === "production") {
      console.warn(message);
    } else {
      throw new Error(message);
    }
  }
  const s = state;
  return {
    attendance: (s.attendance as Record<string, boolean>) ?? {},
    hiddenDates: (s.hiddenDates as Record<string, boolean>) ?? {},
    overrides: (s.overrides as YearLessonState["overrides"]) ?? {},
    rescheduleEntries: (s.rescheduleEntries as YearLessonState["rescheduleEntries"]) ?? [],
    extraEntries: (s.extraEntries as YearLessonState["extraEntries"]) ?? [],
  };
}

/**
 * Pick one student's lesson state out of the nested `{ year: { studentId: state } }`
 * map used by the fee record page, then normalize it.
 *
 * The map is two levels deep. Passing the year-level map (one level too high)
 * straight into {@link toYearLessonStateFromClient} silently drops every
 * attendance tick and reschedule entry, which under-counts billable lessons in
 * the arrears dialog. Keep this drill-down in one place so that cannot regress.
 */
export function pickLessonYearStateForStudent(
  yearStateByYear: Record<string, Record<string, unknown> | undefined> | null | undefined,
  year: number,
  studentId: string,
): YearLessonState {
  return toYearLessonStateFromClient(yearStateByYear?.[String(year)]?.[studentId]);
}

/** One entry per billable lesson slot (same calendar day may appear twice). */
export function collectBillableLessonDatesForMonth(params: {
  records: YearLessonRecord[];
  state: YearLessonState;
  year: number;
  month1to12: number;
  /** Used only when schedule records are not loaded yet. */
  legacyWeekdays?: string[];
  /** When true, that calendar day is excluded from billable tuition (e.g. Inactive pause). */
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { records, state, year, month1to12, legacyWeekdays, isDateInactive } = params;
  if (records.length === 0 && !hasBillableScheduleOverrides(state)) {
    return buildLegacyWeekdayLessonDatesForMonth({
      year,
      month1to12,
      weekdays: legacyWeekdays ?? [],
      isDateInactive,
    });
  }

  const dates = collectBillableDatesFromScheduleRows({
    records,
    state,
    year,
    month1to12,
    isDateInactive,
  });

  if (records.length === 0 && (legacyWeekdays?.length ?? 0) > 0) {
    dates.push(
      ...buildLegacyWeekdayLessonDatesForMonth({
        year,
        month1to12,
        weekdays: legacyWeekdays ?? [],
        isDateInactive,
      }),
    );
  }

  return sortMonthDayDates(dates);
}

export function normalizeFeeLessonRecordsWithEffectiveDates(raw: unknown): YearLessonRecord[] {
  return normalizeFeeLessonRecords(raw).map((r) => ({
    ...r,
    effectiveDate: r.effectiveDate ?? toHkIsoDateFromMs(r.createdAt),
  }));
}

function collectLegacyAttendedLessonDatesForMonth(params: {
  attendance: Record<string, boolean>;
  year: number;
  month1to12: number;
  extraEntries: Array<{ id: string; date: string }>;
  rescheduleEntries: Array<{ id: string; fromDate?: string; toDate: string }>;
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { attendance, year, month1to12, extraEntries, rescheduleEntries, isDateInactive } = params;
  const prefix = `${year}-${String(month1to12).padStart(2, "0")}`;
  const extraById = new Map(extraEntries.map((e) => [e.id, e]));
  const rescheduleById = new Map(rescheduleEntries.map((r) => [r.id, r]));
  const slots: AttendedDateSlot[] = [];
  for (const [key, v] of Object.entries(attendance)) {
    if (!v) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
      if (key.startsWith(prefix) && !isDateInactive?.(key)) {
        slots.push({ dateIso: key, display: isoYmdToMonthDay(key) });
      }
      continue;
    }
    if (key.startsWith("extra:")) {
      const ex = extraById.get(key.slice("extra:".length)) as
        | { id: string; date: string; originDate?: string }
        | undefined;
      if (!ex?.date) continue;
      const originDate = String(ex.originDate ?? "").trim();
      const toDate = String(ex.date ?? "").trim();
      if (originDate && originDate !== toDate) {
        if (!originDate.startsWith(prefix) || isDateInactive?.(originDate)) continue;
        slots.push({
          dateIso: originDate,
          display: formatRescheduleLColumnDisplay(originDate, toDate),
        });
        continue;
      }
      if (toDate.startsWith(prefix) && !isDateInactive?.(toDate)) {
        slots.push({ dateIso: toDate, display: isoYmdToMonthDay(toDate) });
      }
      continue;
    }
    if (key.startsWith("reschedule:")) {
      const r = rescheduleById.get(key.slice("reschedule:".length));
      const fromDate = String(r?.fromDate ?? "").trim();
      const toDate = String(r?.toDate ?? "").trim();
      if (!fromDate.startsWith(prefix) || !toDate) continue;
      if (isDateInactive?.(fromDate)) continue;
      slots.push({
        dateIso: fromDate,
        display: formatRescheduleLColumnDisplay(fromDate, toDate),
      });
    }
  }
  return sortAttendedDateSlots(slots).map((s) => s.display);
}

function collectAttendedDatesFromScheduleRows(params: {
  records: YearLessonRecord[];
  state: YearLessonState;
  year: number;
  month1to12: number;
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { records, state, year, month1to12, isDateInactive } = params;
  const prefix = monthIsoPrefix(year, month1to12);
  const slots: AttendedDateSlot[] = [];

  // Reschedule: show in the month of the cancelled original date (fromDate).
  for (const entry of state.rescheduleEntries ?? []) {
    const fromDate = String(entry.fromDate ?? "").trim();
    const toDate = String(entry.toDate ?? "").trim();
    if (!fromDate.startsWith(prefix)) continue;
    if (!toDate || entry.pending) continue;
    if (isDateInactive?.(fromDate)) continue;
    if (!isRescheduleEntryAttended(entry, state)) continue;
    slots.push({
      dateIso: fromDate,
      display: formatRescheduleLColumnDisplay(fromDate, toDate),
    });
  }

  // Moved Extra: bill attendance on origin month (same as regular reschedule).
  for (const ex of state.extraEntries ?? []) {
    const originDate = String(ex.originDate ?? "").trim();
    const toDate = String(ex.date ?? "").trim();
    if (!originDate || !toDate || originDate === toDate) continue;
    if (!originDate.startsWith(prefix)) continue;
    if (isDateInactive?.(originDate)) continue;
    if (
      !isScheduleAttendanceMarked(state.attendance, {
        attendanceKey: `extra:${ex.id}`,
        dateIso: toDate,
        lessonType: "加堂",
      })
    ) {
      continue;
    }
    slots.push({
      dateIso: originDate,
      display: formatRescheduleLColumnDisplay(originDate, toDate),
    });
  }

  // Regular + unmoved extra: calendar date in this month.
  const rows = buildYearScheduleRowsForMonth(records, state, year, month1to12);
  for (const row of rows) {
    if (row.lessonType !== "恆常" && row.lessonType !== "加堂") continue;
    if (isDateInactive?.(row.date)) continue;
    if (
      !isScheduleAttendanceMarked(state.attendance, {
        attendanceKey: row.attendanceKey,
        dateIso: row.date,
        lessonType: row.lessonType,
        scheduleRuleId: row.scheduleRuleId,
      })
    ) {
      continue;
    }
    slots.push({ dateIso: row.date, display: isoYmdToMonthDay(row.date) });
  }

  return sortAttendedDateSlots(slots).map((s) => s.display);
}

/** Billable lesson dates with Room attendance ticked (L columns / FIFO tuition). */
export function collectAttendedBillableLessonDatesForMonth(params: {
  records: YearLessonRecord[];
  state: YearLessonState;
  year: number;
  month1to12: number;
  /** Ignored unless schedule records are empty (legacy attendance keys only). */
  legacyWeekdays?: string[];
  isDateInactive?: (dateIso: string) => boolean;
}): string[] {
  const { records, state, year, month1to12, isDateInactive } = params;
  if (records.length === 0 && !hasBillableScheduleOverrides(state)) {
    return collectLegacyAttendedLessonDatesForMonth({
      attendance: state.attendance,
      year,
      month1to12,
      extraEntries: state.extraEntries ?? [],
      rescheduleEntries: (state.rescheduleEntries ?? []).map((e) => ({
        id: e.id,
        fromDate: e.fromDate,
        toDate: e.toDate,
      })),
      isDateInactive,
    });
  }

  return collectAttendedDatesFromScheduleRows({
    records,
    state,
    year,
    month1to12,
    isDateInactive,
  });
}

/** Count attended slots using the same billable rows as collectBillableLessonDatesForMonth. */
export function countAttendedBillableLessonsInMonth(params: {
  records: YearLessonRecord[];
  state: YearLessonState;
  year: number;
  month1to12: number;
  isDateInactive?: (dateIso: string) => boolean;
}): number {
  return collectAttendedBillableLessonDatesForMonth(params).length;
}
