/**
 * Pending makeup (leave / 補堂待定) policy — keyed by **original lesson month** (fromDate).
 *
 * Example: leave on any May lesson (fromDate in May)
 * - Through end of June (M+1): open window (reminder: “Makeup until end of June”)
 * - From 1 July (M+2): overdue reminder (“Reschedule deadline passed”) — **edits still allowed**
 * - From 1 August (M+3): same overdue reminder; still visible & editable (flexibility for students)
 *
 * The 2‑month window is **advisory UI only**; admin can always reschedule / edit pending makeup.
 */

export const PENDING_MAKEUP_BUTTON_LABEL = "Leave / pending makeup";
/** 首頁等繁中介面 */
export const PENDING_MAKEUP_BUTTON_LABEL_ZH = "請假／補堂待定";
/** Badge in lesson-type column */
export const PENDING_MAKEUP_TYPE_LABEL = "Pending makeup";

/** Months after original-lesson month when reminder switches to overdue (M+2 → July for May). */
export const PENDING_MAKEUP_LOCK_AFTER_MONTHS = 2;
/** Months after original-lesson month used for overdue phase label (M+3 → August for May). Kept for messaging; rows stay visible. */
export const PENDING_MAKEUP_HIDE_AFTER_MONTHS = 3;

export type RescheduleEntryLike = {
  id?: string;
  fromDate?: string;
  toDate?: string;
  time?: string;
  room?: string;
  pending?: boolean;
};

export type PendingMakeupPhase = "open" | "locked" | "hidden";

const EN_MONTH = [
  "",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function isPendingRescheduleEntry(e: RescheduleEntryLike): boolean {
  if (e.pending === true) return true;
  return !String(e.toDate ?? "").trim();
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00+08:00`).getTime();
  const b = new Date(`${toIso}T00:00:00+08:00`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86400000);
}

/** 自原課日起已過日數（原課日 = 0） */
export function daysSinceFromDate(fromDate: string, todayYmd: string): number {
  return Math.max(0, daysBetweenIso(fromDate, todayYmd));
}

function parseIsoYearMonth(iso: string): { year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(iso ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || month < 1 || month > 12) return null;
  return { year, month };
}

export function addCalendarMonths(
  year: number,
  month1to12: number,
  delta: number,
): { year: number; month: number } {
  const idx = year * 12 + (month1to12 - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

function lastDayOfMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

function toIsoYmd(year: number, month1to12: number, day: number): string {
  return `${year}-${String(month1to12).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** End of original month M+1 — last day to arrange makeup. */
export function pendingMakeupOpenUntilEndIso(fromDate: string): string | null {
  const ym = parseIsoYearMonth(fromDate);
  if (!ym) return null;
  const end = addCalendarMonths(ym.year, ym.month, 1);
  return toIsoYmd(end.year, end.month, lastDayOfMonth(end.year, end.month));
}

/** First day of M+2 — overdue reminder starts (edits still allowed). */
export function pendingMakeupLockStartIso(fromDate: string): string | null {
  const ym = parseIsoYearMonth(fromDate);
  if (!ym) return null;
  const lock = addCalendarMonths(ym.year, ym.month, PENDING_MAKEUP_LOCK_AFTER_MONTHS);
  return toIsoYmd(lock.year, lock.month, 1);
}

/** First day of M+3 — historical “hide” boundary (kept for phase labels; UI no longer hides). */
export function pendingMakeupHideStartIso(fromDate: string): string | null {
  const ym = parseIsoYearMonth(fromDate);
  if (!ym) return null;
  const hide = addCalendarMonths(ym.year, ym.month, PENDING_MAKEUP_HIDE_AFTER_MONTHS);
  return toIsoYmd(hide.year, hide.month, 1);
}

export function getPendingMakeupPhase(
  fromDate: string,
  todayYmd: string,
): PendingMakeupPhase {
  const hideStart = pendingMakeupHideStartIso(fromDate);
  const lockStart = pendingMakeupLockStartIso(fromDate);
  if (!hideStart || !lockStart) return "locked";
  if (todayYmd >= hideStart) return "hidden";
  if (todayYmd >= lockStart) return "locked";
  return "open";
}

/** Always editable — 2‑month window is advisory only. */
export function isPendingMakeupEditable(fromDate: string, todayYmd: string): boolean {
  void fromDate;
  void todayYmd;
  return true;
}

/** Always visible so overdue pending makeup can still be rescheduled. */
export function isPendingMakeupVisible(fromDate: string, todayYmd: string): boolean {
  void fromDate;
  void todayYmd;
  return true;
}

/** e.g. "Makeup until end of June", "Reschedule deadline passed" */
export function formatPendingMakeupReminder(fromDate: string, todayYmd: string): string {
  const phase = getPendingMakeupPhase(fromDate, todayYmd);
  if (phase !== "open") return "Reschedule deadline passed";
  const until = pendingMakeupOpenUntilEndIso(fromDate);
  const ym = until ? parseIsoYearMonth(until) : null;
  if (!ym) return "Makeup window open";
  return `Makeup until end of ${EN_MONTH[ym.month]}`;
}

/** 例：「可補至 6 月底」「已過補堂限期」 */
export function formatPendingMakeupReminderZh(fromDate: string, todayYmd: string): string {
  const phase = getPendingMakeupPhase(fromDate, todayYmd);
  if (phase !== "open") return "已過補堂限期";
  const until = pendingMakeupOpenUntilEndIso(fromDate);
  const ym = until ? parseIsoYearMonth(until) : null;
  if (!ym) return "補堂限期內";
  return `可補至 ${ym.month} 月底`;
}

export function formatPendingMakeupFromDateLabel(fromDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDate);
  if (!m) return fromDate;
  return `${Number(m[3])}/${Number(m[2])}`;
}

export function pendingMakeupLockedMessage(fromDate: string): string {
  const until = pendingMakeupOpenUntilEndIso(fromDate);
  const ym = until ? parseIsoYearMonth(until) : null;
  const untilLabel = ym ? `end of ${EN_MONTH[ym.month]}` : "the makeup deadline";
  return `Reschedule deadline passed (makeup window was until ${untilLabel}). You can still arrange a makeup for flexibility.`;
}

/**
 * Dates on which this student has a reschedule entry (leave / makeup arrangement).
 *
 * The same "student took leave" event has TWO representations over time:
 *   - reschedule entry `{ pending: true }` (or without `toDate`) → the original
 *     lesson row is rendered as `Pending makeup`
 *   - reschedule entry `{ pending: false, toDate }` → the original lesson row is
 *     rendered as `取消`
 *
 * So filtering on `lessonType` alone is unstable: a guarantee granted while the
 * leave was pending would DISAPPEAR once the admin scheduled the makeup.
 * Keying off the reschedule entry (i.e. "was this lesson moved / is a makeup
 * owed?") is stable across both states.
 */
export function rescheduleFromDates(
  entries: ReadonlyArray<unknown> | null | undefined,
): Set<string> {
  const out = new Set<string>();
  for (const e of entries ?? []) {
    const d = String((e as { fromDate?: unknown } | null)?.fromDate ?? "").trim();
    if (d) out.add(d);
  }
  return out;
}
