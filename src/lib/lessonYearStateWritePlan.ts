/**
 * Write-time routing for lesson year state.
 *
 * The lesson year pages are keyed by CALENDAR year, but the school year runs
 * Sept → Aug. A makeup can therefore straddle New Year:
 *
 *   fromDate = 2026-12-28  →  toDate = 2027-01-02
 *
 * `student_lessons_year_state` stores one row per (student_id, calendar year),
 * so a cross-year makeup has to live in ONE of them. This module decides which
 * row owns what and splits a page save into per-year row payloads.
 *
 * ## The storage invariant
 *
 * Every piece of data has exactly one home row:
 *
 *   | data                                      | home row                        |
 *   |-------------------------------------------|---------------------------------|
 *   | reschedule entry                          | year of `fromDate` (original)   |
 *   | extra entry                               | year of `date` (lesson date)    |
 *   | `attendance["reschedule:{id}"]`           | the entry's home row            |
 *   | `attendance["extra:{id}"]`                | the entry's home row            |
 *   | `attendance["regular:{rule}:{date}"]`     | year of `date`                  |
 *   | `attendance["cancelled:{date}:…"]`         | year of `date`                  |
 *   | `overrides["slot:rs:{id}:{date}"]`         | year of `date` (the key's date) |
 *   | `overrides["slot:{rule}:{date}"]`          | year of `date`                  |
 *   | `hiddenDates` date / `rule:{rule}:{date}`  | year of `date`                  |
 *
 * The entry rules match how money is attributed: the fee sheet bills a makeup
 * against the month of the cancelled ORIGINAL lesson, and the tutor 0·Single
 * guarantee keys off `rescheduleFromDates` (the original date).
 *
 * Attendance ticks are split by KEY SHAPE, because the key says where the
 * data belongs:
 *   - `reschedule:{id}` / `extra:{id}` carry no date — the entry holds the
 *     dates, so the tick belongs to the entry's home row.
 *   - `regular:{rule}:{date}` / `cancelled:{date}:…` carry the date, so they
 *     belong to the year of that date.
 *
 * Override and hidden keys always embed a date, so they follow the date.
 *
 * ## Why the invariant holds for existing data
 *
 * Before cross-year editing, every page wrote the whole column into its own
 * row, and a page only ever rendered lessons whose dates fell in its own
 * calendar year. So date-scoped data was already filed under the year of its
 * date, and entry-scoped data sat next to its entry. This change therefore
 * re-files nothing — it only stops NEW cross-year writes from putting data in
 * the wrong row.
 *
 * ## What the plan must not do
 *
 * A page holds the MERGED view (own row + carried neighbour rows). Writing
 * that merged blob back verbatim would duplicate the carried keys into the
 * own row, and the two copies would drift. So each row is rebuilt from its
 * own perspective, and a row is only written when its content actually
 * changes.
 */

import {
  extraEntryOwnerYear,
  rescheduleEntryOwnerYear,
  type CrossYearExtraEntry,
  type CrossYearRescheduleEntry,
} from "@/lib/lessonCrossYearState";
import type {
  LessonYearStateField,
  StudentLesson2026State,
} from "@/lib/lessonYearStateShared";

/** Per-year column payload for one `student_lessons_year_state` row. */
export type LessonYearStateRowPayload = {
  attendance?: Record<string, boolean>;
  hiddenDates?: Record<string, boolean>;
  overrides?: Record<string, unknown>;
  rescheduleEntries?: unknown[];
  extraEntries?: unknown[];
};

/** Entry id → owner calendar year. */
export type LessonEntryOwnerIndex = {
  rescheduleOwnerById: Map<string, number>;
  extraOwnerById: Map<string, number>;
};

function entryId(entry: unknown): string {
  return String((entry as { id?: unknown } | null)?.id ?? "").trim();
}

/** Calendar year of a `YYYY-MM-DD` string, or null. */
export function isoDateYear(dateIso: string | undefined | null): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIso ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  return Number.isFinite(year) ? year : null;
}

/** Owner year of a reschedule / extra entry, or null when undeterminable. */
export function lessonEntryOwnerYear(
  entry: unknown,
  kind: "reschedule" | "extra",
): number | null {
  return kind === "reschedule"
    ? rescheduleEntryOwnerYear(entry as CrossYearRescheduleEntry)
    : extraEntryOwnerYear(entry as CrossYearExtraEntry);
}

/** Calendar year of a date-scoped attendance key, or null. */
export function dateScopedAttendanceKeyYear(key: string): number | null {
  const k = String(key ?? "").trim();
  const cancelled = /^cancelled:(\d{4}-\d{2}-\d{2}):/.exec(k);
  if (cancelled) return isoDateYear(cancelled[1]);
  const regular = /^regular:(.+):(\d{4}-\d{2}-\d{2})$/.exec(k);
  if (regular) return isoDateYear(regular[2]);
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return isoDateYear(k);
  return null;
}

/** Calendar year of a date-scoped override / hidden key, or null. */
export function dateScopedKeyYear(key: string): number | null {
  const k = String(key ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return isoDateYear(k);
  const slot = /^slot:(.+):(\d{4}-\d{2}-\d{2})$/.exec(k);
  if (slot) return isoDateYear(slot[2]);
  const rule = /^rule:(.+):(\d{4}-\d{2}-\d{2})$/.exec(k);
  if (rule) return isoDateYear(rule[2]);
  return null;
}

/**
 * Owner year of an ENTRY-SCOPED override key, or null.
 *
 * Makeup / extra slot overrides use the synthetic ids `rs:{entryId}` and
 * `ex:{entryId}`, so they follow their entry.
 */
export function entryScopedOverrideKeyOwnerYear(
  key: string,
  index: LessonEntryOwnerIndex,
): number | null {
  const m = /^slot:(.+):\d{4}-\d{2}-\d{2}$/.exec(String(key ?? "").trim());
  if (!m) return null;
  const id = m[1] ?? "";
  if (id.startsWith("rs:")) {
    return index.rescheduleOwnerById.get(id.slice("rs:".length)) ?? null;
  }
  if (id.startsWith("ex:")) {
    return index.extraOwnerById.get(id.slice("ex:".length)) ?? null;
  }
  return null;
}

/** Entry id of an entry-scoped attendance key, or null. */
export function entryScopedAttendanceKeyEntryId(key: string): {
  kind: "reschedule" | "extra";
  id: string;
} | null {
  const k = String(key ?? "").trim();
  if (k.startsWith("reschedule:")) {
    return { kind: "reschedule", id: k.slice("reschedule:".length) };
  }
  if (k.startsWith("extra:")) {
    return { kind: "extra", id: k.slice("extra:".length) };
  }
  return null;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function entriesEqual(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  return sameJson(a ?? [], b ?? []);
}

/** Live entry ids of a (merged) lesson year state. */
export function liveLessonEntryIds(state: StudentLesson2026State): {
  reschedule: Set<string>;
  extra: Set<string>;
} {
  const reschedule = new Set<string>();
  const extra = new Set<string>();
  for (const entry of state.rescheduleEntries ?? []) {
    const id = entryId(entry);
    if (id) reschedule.add(id);
  }
  for (const entry of state.extraEntries ?? []) {
    const id = entryId(entry);
    if (id) extra.add(id);
  }
  return { reschedule, extra };
}

/**
 * Rebuild one keyed column (attendance / hiddenDates / overrides) for one row.
 *
 * `ownerOf` returns the canonical owner year of a key, or null when the key
 * shape is unknown (legacy) — such keys stay exactly where they are.
 */
function planKeyedColumn<T>(opts: {
  /** Year of the row being rebuilt. */
  rowYear: number;
  /** The page's view year. */
  viewYear: number;
  /** The row's current content in the database. */
  dbColumn: Record<string, T>;
  /** The page's merged view of the column. */
  viewColumn: Record<string, T>;
  /** Canonical owner year of a key, or null for unknown key shapes. */
  ownerOf: (key: string) => number | null;
  /** True when the key belongs to a deleted entry and must be dropped. */
  isStale: (key: string) => boolean;
  /** Every year this save may write. */
  targetYears: Set<number>;
}): Record<string, T> {
  const { rowYear, viewYear, dbColumn, viewColumn, ownerOf, isStale, targetYears } = opts;
  const result: Record<string, T> = {};

  for (const [key, dbValue] of Object.entries(dbColumn)) {
    // The entry behind this key was deleted → the key goes with it.
    if (isStale(key)) continue;

    const owner = ownerOf(key);

    if (owner === null) {
      // Unknown / legacy key shape — it stays in this row, but an edit the page
      // made to it must still be written.
      result[key] = key in viewColumn ? viewColumn[key] : dbValue;
      continue;
    }

    if (owner === rowYear) {
      if (key in viewColumn) {
        result[key] = viewColumn[key];
      } else if (rowYear === viewYear) {
        // The page sees this row fully and no longer has the key → deleted.
        continue;
      } else {
        // A neighbouring row: the page only sees part of it, so keep the rest.
        result[key] = dbValue;
      }
      continue;
    }

    // The key belongs to another row. If that row is being written too, the
    // copy here is dropped so the two cannot drift apart.
    if (!(key in viewColumn) || !targetYears.has(owner)) {
      result[key] = dbValue;
    }
  }

  for (const [key, value] of Object.entries(viewColumn)) {
    if (isStale(key)) continue;
    const owner = ownerOf(key);
    // Unknown key shape → the page cannot tell which row owns it, so it is
    // written to the page's own row (that is where it was before).
    if (owner !== null && owner !== rowYear) continue;
    if (key in result) continue;
    result[key] = value;
  }

  return result;
}

/**
 * Does this save touch data whose home row is NOT the page's own row?
 *
 * When it does, the simple "write the whole column into my own row" shortcut
 * would file the data under the wrong year (the fee sheet would then bill a
 * makeup against the wrong month), so the save has to go through the
 * {@link planLessonYearStateWrite} routing instead.
 *
 * `dbRowsByYear` may be empty — in that case entry ownership cannot be
 * resolved for entry-scoped attendance keys, so those are treated as
 * "possibly another year" to stay on the safe side.
 */
export function lessonStateTouchesOtherYear(opts: {
  viewYear: number;
  patch: Partial<StudentLesson2026State>;
  fields: readonly LessonYearStateField[];
  dbRowsByYear?: Record<number, StudentLesson2026State | undefined>;
  /** The page's full merged state — lets the check run without a DB read. */
  fullState?: StudentLesson2026State;
  /** When set, only these attendance keys actually changed. */
  changedAttendanceKeys?: readonly string[];
  /** When set, only these override keys actually changed. */
  changedOverrideKeys?: readonly string[];
}): boolean {
  const { viewYear, patch, fields } = opts;
  const dbRowsByYear = opts.dbRowsByYear ?? {};

  const rescheduleEntries = patch.rescheduleEntries ?? [];
  const extraEntries = patch.extraEntries ?? [];

  if (fields.includes("rescheduleEntries")) {
    for (const entry of rescheduleEntries) {
      const owner = lessonEntryOwnerYear(entry, "reschedule");
      if (owner != null && owner !== viewYear) return true;
    }
  }
  if (fields.includes("extraEntries")) {
    for (const entry of extraEntries) {
      const owner = lessonEntryOwnerYear(entry, "extra");
      if (owner != null && owner !== viewYear) return true;
    }
  }

  // Entry ownership, from the patch first and then from the known state.
  const rescheduleOwnerById = new Map<string, number>();
  const extraOwnerById = new Map<string, number>();
  for (const entry of rescheduleEntries) {
    const id = entryId(entry);
    const owner = lessonEntryOwnerYear(entry, "reschedule");
    if (id && owner != null) rescheduleOwnerById.set(id, owner);
  }
  for (const entry of extraEntries) {
    const id = entryId(entry);
    const owner = lessonEntryOwnerYear(entry, "extra");
    if (id && owner != null) extraOwnerById.set(id, owner);
  }
  const knownStates: Array<StudentLesson2026State | undefined> = [
    opts.fullState,
    ...Object.values(dbRowsByYear),
  ];
  for (const state of knownStates) {
    if (!state) continue;
    for (const entry of state.rescheduleEntries ?? []) {
      const id = entryId(entry);
      const owner = lessonEntryOwnerYear(entry, "reschedule");
      if (id && owner != null && !rescheduleOwnerById.has(id)) {
        rescheduleOwnerById.set(id, owner);
      }
    }
    for (const entry of state.extraEntries ?? []) {
      const id = entryId(entry);
      const owner = lessonEntryOwnerYear(entry, "extra");
      if (id && owner != null && !extraOwnerById.has(id)) {
        extraOwnerById.set(id, owner);
      }
    }
  }

  if (fields.includes("attendance")) {
    // Prefer the changed-keys hint: the room page ticks ONE key at a time, so
    // scanning the whole attendance map would be both slow and misleading
    // (it would see untouched keys from other years).
    const keys = opts.changedAttendanceKeys?.length
      ? [...opts.changedAttendanceKeys]
      : Object.keys(patch.attendance ?? {});

    for (const key of keys) {
      const ref = entryScopedAttendanceKeyEntryId(key);
      if (ref) {
        const owner =
          ref.kind === "reschedule"
            ? rescheduleOwnerById.get(ref.id)
            : extraOwnerById.get(ref.id);
        // Unknown owner → assume it could be another year (safe side).
        if (owner == null) return true;
        if (owner !== viewYear) return true;
        continue;
      }
      const year = dateScopedAttendanceKeyYear(key);
      if (year != null && year !== viewYear) return true;
    }
  }

  if (fields.includes("overrides")) {
    const keys = opts.changedOverrideKeys?.length
      ? [...opts.changedOverrideKeys]
      : Object.keys(patch.overrides ?? {});
    const ownerIndex = { rescheduleOwnerById, extraOwnerById };
    for (const key of keys) {
      // A makeup / extra slot override belongs to its entry, so it follows the
      // entry even when the lesson date falls in another calendar year.
      const entryOwner = entryScopedOverrideKeyOwnerYear(key, ownerIndex);
      if (entryOwner != null) {
        if (entryOwner !== viewYear) return true;
        continue;
      }
      const year = dateScopedKeyYear(key);
      if (year != null && year !== viewYear) return true;
    }
  }

  if (fields.includes("hiddenDates")) {
    for (const key of Object.keys(patch.hiddenDates ?? {})) {
      const year = dateScopedKeyYear(key);
      if (year != null && year !== viewYear) return true;
    }
  }

  return false;
}

/**
 * Split a page save into per-year row payloads.
 *
 * `viewState` is the merged state the page is holding (own row + carried
 * entries). `dbRowsByYear` holds the raw rows currently in the database, used
 * to rebuild neighbouring rows without losing their own data.
 *
 * Only the requested `fields` are routed — a save must not rewrite columns it
 * does not own.
 */
export function planLessonYearStateWrite(opts: {
  viewYear: number;
  viewState: StudentLesson2026State;
  dbRowsByYear: Record<number, StudentLesson2026State | undefined>;
  fields: readonly LessonYearStateField[];
}): Map<number, LessonYearStateRowPayload> {
  const { viewYear, viewState, dbRowsByYear, fields } = opts;
  const rows = new Map<number, LessonYearStateRowPayload>();

  const rowFor = (year: number): LessonYearStateRowPayload => {
    let row = rows.get(year);
    if (!row) {
      row = {};
      rows.set(year, row);
    }
    return row;
  };

  const neighbourYears = Object.keys(dbRowsByYear)
    .map((key) => Number(key))
    .filter((year) => Number.isFinite(year) && year !== viewYear);

  const wantsAttendance = fields.includes("attendance");
  const wantsHiddenDates = fields.includes("hiddenDates");
  const wantsOverrides = fields.includes("overrides");
  const wantsRescheduleEntries = fields.includes("rescheduleEntries");
  const wantsExtraEntries = fields.includes("extraEntries");

  const live = liveLessonEntryIds(viewState);

  // Owner year of every live entry, derived from the entry's own dates.
  const rescheduleOwnerById = new Map<string, number>();
  const extraOwnerById = new Map<string, number>();
  for (const entry of viewState.rescheduleEntries ?? []) {
    const id = entryId(entry);
    const year = lessonEntryOwnerYear(entry, "reschedule");
    if (id && year != null) rescheduleOwnerById.set(id, year);
  }
  for (const entry of viewState.extraEntries ?? []) {
    const id = entryId(entry);
    const year = lessonEntryOwnerYear(entry, "extra");
    if (id && year != null) extraOwnerById.set(id, year);
  }

  const targetYears = new Set<number>([
    viewYear,
    ...neighbourYears,
    ...rescheduleOwnerById.values(),
    ...extraOwnerById.values(),
  ]);

  const entryOwnerOf = (key: string): number | null => {
    const ref = entryScopedAttendanceKeyEntryId(key);
    if (!ref) return null;
    if (ref.kind === "reschedule") return rescheduleOwnerById.get(ref.id) ?? null;
    return extraOwnerById.get(ref.id) ?? null;
  };

  const isStaleEntryKey = (key: string): boolean => {
    const ref = entryScopedAttendanceKeyEntryId(key);
    if (!ref) return false;
    // The entry is gone from the view → its tick must go too.
    return ref.kind === "reschedule"
      ? !live.reschedule.has(ref.id)
      : !live.extra.has(ref.id);
  };

  // ---- entries: whole-column lists, one per owner year -------------------
  if (wantsRescheduleEntries || wantsExtraEntries) {
    for (const year of targetYears) {
      const dbRow = dbRowsByYear[year];

      if (wantsRescheduleEntries) {
        const list = (viewState.rescheduleEntries ?? []).filter(
          (entry) => lessonEntryOwnerYear(entry, "reschedule") === year,
        );
        // Entries whose owner year cannot be determined (legacy data with no
        // fromDate) stay in the row they already live in — never delete them.
        for (const entry of dbRow?.rescheduleEntries ?? []) {
          if (lessonEntryOwnerYear(entry, "reschedule") != null) continue;
          list.push(entry);
        }
        if (year === viewYear || !dbRow || !entriesEqual(list, dbRow.rescheduleEntries)) {
          rowFor(year).rescheduleEntries = list;
        }
      }

      if (wantsExtraEntries) {
        const list = (viewState.extraEntries ?? []).filter(
          (entry) => lessonEntryOwnerYear(entry, "extra") === year,
        );
        for (const entry of dbRow?.extraEntries ?? []) {
          if (lessonEntryOwnerYear(entry, "extra") != null) continue;
          list.push(entry);
        }
        if (year === viewYear || !dbRow || !entriesEqual(list, dbRow.extraEntries)) {
          rowFor(year).extraEntries = list;
        }
      }
    }
  }

  // ---- attendance --------------------------------------------------------
  if (wantsAttendance) {
    const ownerOf = (key: string): number | null =>
      entryOwnerOf(key) ?? dateScopedAttendanceKeyYear(key);

    for (const year of targetYears) {
      const dbRow = dbRowsByYear[year];
      const next = planKeyedColumn<boolean>({
        rowYear: year,
        viewYear,
        dbColumn: dbRow?.attendance ?? {},
        viewColumn: viewState.attendance ?? {},
        ownerOf,
        isStale: isStaleEntryKey,
        targetYears,
      });
      if (year === viewYear || !sameJson(next, dbRow?.attendance ?? {})) {
        rowFor(year).attendance = next;
      }
    }
  }

  // ---- overrides ---------------------------------------------------------
  if (wantsOverrides) {
    // A makeup / extra slot override (`slot:rs:{id}:{date}`) belongs to its
    // ENTRY, not to the date in its key — the date is the lesson date, which
    // may sit in another calendar year than the entry's owner row. Regular
    // slot overrides have no entry, so they follow their date.
    const ownerIndex = {
      rescheduleOwnerById,
      extraOwnerById,
    };
    const ownerOf = (key: string): number | null =>
      entryScopedOverrideKeyOwnerYear(key, ownerIndex) ?? dateScopedKeyYear(key);

    for (const year of targetYears) {
      const dbRow = dbRowsByYear[year];
      const next = planKeyedColumn<unknown>({
        rowYear: year,
        viewYear,
        dbColumn: dbRow?.overrides ?? {},
        viewColumn: viewState.overrides ?? {},
        ownerOf,
        isStale: () => false,
        targetYears,
      });
      if (year === viewYear || !sameJson(next, dbRow?.overrides ?? {})) {
        rowFor(year).overrides = next;
      }
    }
  }

  // ---- hidden dates ------------------------------------------------------
  if (wantsHiddenDates) {
    const ownerOf = (key: string): number | null => dateScopedKeyYear(key);

    for (const year of targetYears) {
      const dbRow = dbRowsByYear[year];
      const next = planKeyedColumn<boolean>({
        rowYear: year,
        viewYear,
        dbColumn: dbRow?.hiddenDates ?? {},
        viewColumn: viewState.hiddenDates ?? {},
        ownerOf,
        isStale: () => false,
        targetYears,
      });
      if (year === viewYear || !sameJson(next, dbRow?.hiddenDates ?? {})) {
        rowFor(year).hiddenDates = next;
      }
    }
  }

  return rows;
}
