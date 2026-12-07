/**
 * Cross-year handling for lesson year state.
 *
 * `student_lessons_year_state` is keyed by (student_id, year) where `year` is a
 * CALENDAR year. But a reschedule can straddle the New Year boundary:
 *
 *   fromDate = 2026-12-28  →  toDate = 2027-01-02
 *
 * The school year runs Sept → Aug, so both dates belong to AY 2026-27, yet the
 * calendar-year split puts them into two different rows.
 *
 * ## Ownership rule (single source of truth)
 *
 * Every entry is stored in exactly ONE row — its "owner year":
 *   - reschedule entry → the calendar year of its `fromDate`
 *     (the original lesson date; this matches the fee sheet, which bills a
 *      makeup against the month of the cancelled original lesson).
 *   - extra entry      → the calendar year of its `date`
 *     (the moved-to date; `originDate` is only used for billing attribution).
 *
 * ## Why we never duplicate rows
 *
 * `reschedule_entries` and `extra_entries` are written as a WHOLE jsonb column
 * (see `buildLessonYearStateUpsertRow`). Copying an entry into two rows would
 * let the two copies drift apart — one row would keep a stale copy that no page
 * ever updates, i.e. a "ghost" entry that resurfaces on the wrong page.
 *
 * So instead we MERGE AT READ TIME: a reader for year N also loads the
 * neighbouring rows and pulls in their entries. Rendering still filters rows by
 * date, so a neighbouring entry only shows up on the day it actually happens.
 *
 * ## Why the merge must include EVERY neighbouring entry
 *
 * The write path rebuilds a row's whole entry column from the merged list. If
 * the merge only carried the entries that happen to be visible in the view
 * year, writing that list back would silently DELETE the neighbouring row's
 * other entries. So the merge carries all of them.
 *
 * ## Attendance keys
 *
 * Two families of attendance keys exist:
 *   - date-scoped   `regular:{ruleId}:{date}` and `cancelled:{fromDate}:…`
 *   - entry-scoped  `reschedule:{id}` and `extra:{id}`  (NO date inside)
 *
 * Date-scoped keys belong to exactly one calendar year, so they are carried
 * over only when their date falls in the view year. Entry-scoped keys travel
 * WITH their entry, so the tick is read from the owner row and carried along.
 */

import type { StudentLesson2026State } from "@/lib/lessonYearStateShared";

export type CrossYearRescheduleEntry = {
  id?: string;
  fromDate?: string;
  toDate?: string;
  pending?: boolean;
};

export type CrossYearExtraEntry = {
  id?: string;
  date?: string;
  originDate?: string;
  pending?: boolean;
};

/** Calendar year of a YYYY-MM-DD string, or null when malformed. */
export function calendarYearOfIsoDate(dateIso: string | undefined | null): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  return Number.isFinite(year) ? year : null;
}

/**
 * Owner year for a reschedule entry: the calendar year of the ORIGINAL
 * lesson date. A pending makeup (no `toDate`) is owned by its `fromDate`.
 */
export function rescheduleEntryOwnerYear(entry: CrossYearRescheduleEntry): number | null {
  return calendarYearOfIsoDate(entry?.fromDate);
}

/**
 * Owner year for an extra entry: the calendar year of its lesson date.
 *
 * A moved extra keeps `originDate` (where it was billed) but lives at `date`
 * (where the lesson actually happens), so `date` decides the row.
 */
export function extraEntryOwnerYear(entry: CrossYearExtraEntry): number | null {
  const dateYear = calendarYearOfIsoDate(entry?.date);
  if (dateYear != null) return dateYear;
  return calendarYearOfIsoDate(entry?.originDate);
}

/** Stable identity of a reschedule entry (falls back to the whole entry). */
function rescheduleEntryKey(entry: CrossYearRescheduleEntry): string {
  const id = String(entry?.id ?? "").trim();
  if (id) return `id:${id}`;
  return `raw:${JSON.stringify(entry ?? null)}`;
}

/** Stable identity of an extra entry. */
function extraEntryKey(entry: CrossYearExtraEntry): string {
  const id = String(entry?.id ?? "").trim();
  if (id) return `id:${id}`;
  return `raw:${JSON.stringify(entry ?? null)}`;
}

/** Date embedded in an override key (`slot:{id}:{date}` or a bare date). */
function overrideDateFromKey(key: string): string | null {
  const s = String(key ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^slot:(.+):(\d{4}-\d{2}-\d{2})$/.exec(s);
  if (m) return m[2] ?? null;
  return null;
}

/** Date embedded in a date-scoped attendance key, or null. */
function attendanceKeyDate(key: string): string | null {
  const s = String(key ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const regular = /^regular:(.+):(\d{4}-\d{2}-\d{2})$/.exec(s);
  if (regular) return regular[2] ?? null;
  const cancelled = /^cancelled:(\d{4}-\d{2}-\d{2}):/.exec(s);
  if (cancelled) return cancelled[1] ?? null;
  return null;
}

/**
 * Copy a carried entry's slot override into the merged view.
 *
 * A makeup / extra lesson's room and tutor live in `overrides` under the
 * synthetic slot id `rs:{entryId}` / `ex:{entryId}` plus the LESSON date.
 * That date can sit in another calendar year than the entry's owner row, so
 * the override is carried with the entry rather than by its date.
 */
function carryEntrySlotOverrides(
  entry: unknown,
  entryId: string,
  idPrefix: "rs:" | "ex:",
  owner: StudentLesson2026State,
  overrides: Record<string, unknown>,
) {
  const slotId = `${idPrefix}${entryId}`;
  const dates = new Set<string>();

  const toDate = String((entry as { toDate?: unknown } | null)?.toDate ?? "").trim();
  if (toDate) dates.add(toDate);
  const date = String((entry as { date?: unknown } | null)?.date ?? "").trim();
  if (date) dates.add(date);
  const originDate = String((entry as { originDate?: unknown } | null)?.originDate ?? "").trim();
  if (originDate) dates.add(originDate);

  for (const dateIso of dates) {
    const key = `slot:${slotId}:${dateIso}`;
    if (overrides[key] !== undefined) continue;
    const value = owner.overrides?.[key];
    if (value !== undefined) overrides[key] = value;
  }
}

/**
 * Merge year states read for a window of years into the state for `viewYear`.
 *
 * `statesByYear` must contain the row for every year in the window (missing
 * rows are treated as empty). The result is what a reader for `viewYear`
 * should see:
 *   - the view year's own rows (authoritative), plus
 *   - every entry owned by a neighbouring row (so a cross-year makeup is
 *     editable from either year page).
 *
 * Date-scoped attendance / hidden / override keys belong to exactly one
 * calendar year, so they are carried over only when their date falls in the
 * view year.
 */
export function mergeLessonYearStatesForView(
  viewYear: number,
  statesByYear: Record<number, StudentLesson2026State | undefined>,
): StudentLesson2026State {
  const own = statesByYear[viewYear];
  const ownState: StudentLesson2026State = own ?? {
    attendance: {},
    hiddenDates: {},
    overrides: {},
    rescheduleEntries: [],
    extraEntries: [],
  };

  const attendance: Record<string, boolean> = { ...(ownState.attendance ?? {}) };
  const hiddenDates: Record<string, boolean> = { ...(ownState.hiddenDates ?? {}) };
  const overrides: Record<string, unknown> = { ...(ownState.overrides ?? {}) };
  const rescheduleEntries: unknown[] = [...(ownState.rescheduleEntries ?? [])];
  const extraEntries: unknown[] = [...(ownState.extraEntries ?? [])];

  const seenReschedule = new Set(
    rescheduleEntries.map((entry) => rescheduleEntryKey(entry as CrossYearRescheduleEntry)),
  );
  const seenExtra = new Set(
    extraEntries.map((entry) => extraEntryKey(entry as CrossYearExtraEntry)),
  );

  /** Entries carried over from a neighbouring row, with their owner row. */
  const carriedReschedule: Array<{ entry: unknown; owner: StudentLesson2026State }> = [];
  const carriedExtra: Array<{ entry: unknown; owner: StudentLesson2026State }> = [];

  for (const [yearKey, state] of Object.entries(statesByYear)) {
    const year = Number(yearKey);
    if (!Number.isFinite(year) || year === viewYear) continue;
    if (!state) continue;

    for (const entry of state.rescheduleEntries ?? []) {
      const e = entry as CrossYearRescheduleEntry;
      const ownerYear = rescheduleEntryOwnerYear(e);
      if (ownerYear == null || ownerYear !== year) continue;
      const key = rescheduleEntryKey(e);
      if (seenReschedule.has(key)) continue;
      seenReschedule.add(key);
      rescheduleEntries.push(entry);
      carriedReschedule.push({ entry, owner: state });
    }

    for (const entry of state.extraEntries ?? []) {
      const e = entry as CrossYearExtraEntry;
      const ownerYear = extraEntryOwnerYear(e);
      if (ownerYear == null || ownerYear !== year) continue;
      const key = extraEntryKey(e);
      if (seenExtra.has(key)) continue;
      seenExtra.add(key);
      extraEntries.push(entry);
      carriedExtra.push({ entry, owner: state });
    }
  }

  // Date-scoped attendance / hidden / override keys belong to exactly one
  // calendar year — carry them only when their date falls in the view year.
  for (const [yearKey, state] of Object.entries(statesByYear)) {
    const year = Number(yearKey);
    if (!Number.isFinite(year) || year === viewYear || !state) continue;

    for (const [key, marked] of Object.entries(state.attendance ?? {})) {
      const dateIso = attendanceKeyDate(key);
      if (!dateIso) continue;
      const dYear = calendarYearOfIsoDate(dateIso);
      if (dYear !== viewYear) continue;
      if (attendance[key] === undefined) attendance[key] = Boolean(marked);
    }

    for (const [dateIso, hidden] of Object.entries(state.hiddenDates ?? {})) {
      const dYear = calendarYearOfIsoDate(dateIso);
      if (dYear !== viewYear) continue;
      if (hiddenDates[dateIso] === undefined) hiddenDates[dateIso] = Boolean(hidden);
    }

    for (const [key, value] of Object.entries(state.overrides ?? {})) {
      const dateIso = overrideDateFromKey(key);
      if (!dateIso) continue;
      const dYear = calendarYearOfIsoDate(dateIso);
      if (dYear !== viewYear) continue;
      if (overrides[key] === undefined) overrides[key] = value;
    }
  }

  // Entry-scoped attendance keys travel WITH their entry, so a carried-over
  // makeup keeps the tick recorded in its owner row.
  //
  // The makeup's room / tutor override travels with it too. Its key
  // (`slot:rs:{entryId}:{makeupDate}`) contains the MAKEUP date, which may
  // fall in the next calendar year — so a date-only rule would leave the
  // override behind and the makeup would render with the wrong room.
  for (const { entry, owner } of carriedReschedule) {
    const id = String((entry as CrossYearRescheduleEntry)?.id ?? "").trim();
    if (!id) continue;
    const key = `reschedule:${id}`;
    if (attendance[key] === undefined) attendance[key] = Boolean(owner.attendance?.[key]);
    carryEntrySlotOverrides(entry, id, "rs:", owner, overrides);
  }
  for (const { entry, owner } of carriedExtra) {
    const id = String((entry as CrossYearExtraEntry)?.id ?? "").trim();
    if (!id) continue;
    const key = `extra:${id}`;
    if (attendance[key] === undefined) attendance[key] = Boolean(owner.attendance?.[key]);
    carryEntrySlotOverrides(entry, id, "ex:", owner, overrides);
  }

  return {
    attendance,
    hiddenDates,
    overrides,
    rescheduleEntries,
    extraEntries,
  };
}

/**
 * Split a page's full entry list back into per-year payloads.
 *
 * The lesson year page keeps the whole (merged) list in memory and writes it
 * back as a whole column. That would otherwise copy entries into the wrong
 * row, so the write path splits them by owner year first.
 *
 * Returns a map of year → entries that year owns.
 */
export function splitEntriesByOwnerYear(
  rescheduleEntries: readonly unknown[] | undefined,
  extraEntries: readonly unknown[] | undefined,
): {
  rescheduleByYear: Map<number, unknown[]>;
  extraByYear: Map<number, unknown[]>;
} {
  const rescheduleByYear = new Map<number, unknown[]>();
  const extraByYear = new Map<number, unknown[]>();

  for (const entry of rescheduleEntries ?? []) {
    const ownerYear = rescheduleEntryOwnerYear(entry as CrossYearRescheduleEntry);
    if (ownerYear == null) continue;
    const list = rescheduleByYear.get(ownerYear) ?? [];
    list.push(entry);
    rescheduleByYear.set(ownerYear, list);
  }

  for (const entry of extraEntries ?? []) {
    const ownerYear = extraEntryOwnerYear(entry as CrossYearExtraEntry);
    if (ownerYear == null) continue;
    const list = extraByYear.get(ownerYear) ?? [];
    list.push(entry);
    extraByYear.set(ownerYear, list);
  }

  return { rescheduleByYear, extraByYear };
}
