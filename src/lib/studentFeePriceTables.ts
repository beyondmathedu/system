/**
 * Per-academic-year tuition price resolution (pure).
 *
 * Why this exists
 * ---------------
 * The original model had exactly two price tables ("legacy" and "current") plus
 * a single global switch date. That made it impossible to say "2028 costs more
 * but 2027 must not change": raising `current` retroactively changed every
 * month from the switch date onward, including already-billed 2026/2027
 * arrears.
 *
 * The new model keeps one price table per academic year (Sept 1 → Aug 31),
 * keyed by the calendar year the AY starts in (2026 = AY 2026-27). Within a
 * year the legacy/current split still applies, so the existing "referral
 * students stay on the old price until the switch date" rule is preserved.
 *
 * Resolution order for a calendar month:
 *   1. Find the price table whose `effectiveFrom` is the latest one that is
 *      <= that month (tables are year-scoped, so this picks the right year).
 *   2. Within that table: month-end >= globalSwitchDate → `current` prices;
 *      else student in the whitelist → `current`; else `legacy`.
 */

import { studentIdInCurrentPriceList } from "@/lib/studentId";
import { normalizeStudentIdList } from "@/lib/studentId";

export type FeeTierSettings = {
  f_low_tier_1_8: number;
  f_low_tier_9_plus: number;
  f_high_tier_1_8: number;
  f_high_tier_9_plus: number;
  lesson_tier_break_after: number;
};

/** One academic year's price table. */
export type FeePriceTable = {
  /** Calendar year the academic year starts in (2026 = AY 2026-27). */
  academicStartYear: number;
  /** First calendar month (inclusive) that uses this table, as YYYY-MM. */
  effectiveFrom: string;
  /** Within this year: month-end >= this date → everyone on `current`. */
  globalPriceSwitchDate: string;
  legacy: FeeTierSettings;
  current: FeeTierSettings;
  /** Student ids (one per line) that use `current` before the switch date. */
  currentPriceStudentIds: string;
  note?: string;
};

export type FeePriceTableBundle = {
  /** Per-year tables, sorted by academicStartYear ascending. */
  tables: FeePriceTable[];
};

/** ISO date of a calendar month's last day. */
export function feeMonthEndIso(year: number, month1to12: number): string {
  const day = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return `${year}-${String(month1to12).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** `YYYY-MM` key for a calendar month. */
export function feeMonthKey(year: number, month1to12: number): string {
  return `${Math.floor(year)}-${String(Math.floor(month1to12)).padStart(2, "0")}`;
}

/** Normalise `YYYY-MM-DD` / `YYYY-MM` to a `YYYY-MM` key. */
export function toFeeMonthKey(raw: unknown): string {
  const s = String(raw ?? "").trim();
  const m = /^(\d{4})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}` : "";
}

/**
 * The academic year a calendar month belongs to (Sept 1 → Aug 31).
 * 2026-09 → 2026, 2027-01 → 2026.
 */
export function academicStartYearForMonth(year: number, month1to12: number): number {
  const y = Math.floor(year);
  const m = Math.floor(month1to12);
  return m >= 9 ? y : y - 1;
}

/**
 * Pick the price table that governs a calendar month.
 *
 * Tables are matched on `effectiveFrom` (not on the academic year) so a
 * mid-year change (e.g. `effectiveFrom: 2028-01`) still works, and so a table
 * can be given an `effectiveFrom` that starts before its academic year.
 */
export function resolveFeePriceTable(
  tables: readonly FeePriceTable[],
  year: number,
  month1to12: number,
): FeePriceTable | null {
  if (!tables.length) return null;
  const key = feeMonthKey(year, month1to12);
  let best: FeePriceTable | null = null;
  let bestKey = "";
  for (const t of tables) {
    const from = toFeeMonthKey(t.effectiveFrom);
    if (!from) continue;
    if (from > key) continue;
    if (!best || from > bestKey) {
      best = t;
      bestKey = from;
    }
  }
  return best;
}

/**
 * Resolve the tier prices for one student in one calendar month.
 *
 * Returns null when no price table covers the month (caller decides the
 * fallback) — e.g. months before the first table's `effectiveFrom`.
 */
export function resolveFeeTierForStudentInMonth(
  tables: readonly FeePriceTable[],
  studentId: string,
  year: number,
  month1to12: number,
): FeeTierSettings | null {
  const table = resolveFeePriceTable(tables, year, month1to12);
  if (!table) return null;

  const monthEnd = feeMonthEndIso(year, month1to12);
  const switchDate = String(table.globalPriceSwitchDate ?? "").trim();
  const useCurrent =
    (!!switchDate && monthEnd >= switchDate) ||
    studentIdInCurrentPriceList(studentId, table.currentPriceStudentIds);

  const source = useCurrent ? table.current : table.legacy;
  return {
    ...source,
    // Split threshold is shared across both tables within a year.
    lesson_tier_break_after:
      source.lesson_tier_break_after || table.legacy.lesson_tier_break_after || 8,
  };
}

/** Sort tables by academic start year (ascending), keeping `effectiveFrom` order stable. */
export function sortFeePriceTables(tables: readonly FeePriceTable[]): FeePriceTable[] {
  return [...tables].sort((a, b) => {
    if (a.academicStartYear !== b.academicStartYear) {
      return a.academicStartYear - b.academicStartYear;
    }
    return toFeeMonthKey(a.effectiveFrom).localeCompare(toFeeMonthKey(b.effectiveFrom));
  });
}

/** The academic years that currently have a price table. */
export function feePriceTableYears(tables: readonly FeePriceTable[]): number[] {
  return Array.from(new Set(tables.map((t) => t.academicStartYear))).sort((a, b) => a - b);
}

/* -------------------------------------------------------------------------- */
/* Row coercion (DB row → FeePriceTable). Pure, no Supabase dependency.        */
/* -------------------------------------------------------------------------- */

const DEFAULT_TIER_BREAK_AFTER = 8;

function numOr(raw: unknown, fallback: number): number {
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function tierFromRow(
  row: Record<string, unknown>,
  prefix: "legacy_" | "current_",
  defaults: FeeTierSettings,
): FeeTierSettings {
  return {
    f_low_tier_1_8: numOr(row[`${prefix}f_low_tier_1_8`], defaults.f_low_tier_1_8),
    f_low_tier_9_plus: numOr(row[`${prefix}f_low_tier_9_plus`], defaults.f_low_tier_9_plus),
    f_high_tier_1_8: numOr(row[`${prefix}f_high_tier_1_8`], defaults.f_high_tier_1_8),
    f_high_tier_9_plus: numOr(row[`${prefix}f_high_tier_9_plus`], defaults.f_high_tier_9_plus),
    lesson_tier_break_after: defaults.lesson_tier_break_after,
  };
}

/** Normalise an ISO date-ish value to `YYYY-MM-DD`. */
function toIsoDate(raw: unknown, fallback: string): string {
  const s = String(raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return fallback;
}

/**
 * Coerce one `app_student_fee_price_tables` row into a {@link FeePriceTable}.
 * Returns null when the row has no usable academic year.
 */
export function coerceFeePriceTable(row: Record<string, unknown>): FeePriceTable | null {
  const year = Math.floor(Number(row.academic_start_year ?? row.academicStartYear));
  if (!Number.isFinite(year)) return null;

  const br = Number(row.lesson_tier_break_after);
  const breakAfter =
    Number.isFinite(br) && br >= 1 && br <= 24
      ? Math.floor(br)
      : DEFAULT_TIER_BREAK_AFTER;

  const legacy = tierFromRow(row, "legacy_", {
    f_low_tier_1_8: 230,
    f_low_tier_9_plus: 210,
    f_high_tier_1_8: 280,
    f_high_tier_9_plus: 250,
    lesson_tier_break_after: breakAfter,
  });
  const current = tierFromRow(row, "current_", {
    f_low_tier_1_8: 270,
    f_low_tier_9_plus: 250,
    f_high_tier_1_8: 320,
    f_high_tier_9_plus: 300,
    lesson_tier_break_after: breakAfter,
  });
  legacy.lesson_tier_break_after = breakAfter;
  current.lesson_tier_break_after = breakAfter;

  const effectiveFrom = toFeeMonthKey(
    toIsoDate(row.effective_from, `${year}-09-01`),
  );
  if (!effectiveFrom) return null;

  return {
    academicStartYear: year,
    effectiveFrom,
    globalPriceSwitchDate: toIsoDate(
      row.global_price_switch_date,
      `${year}-09-01`,
    ),
    legacy,
    current,
    currentPriceStudentIds: normalizeStudentIdList(
      String(row.current_price_student_ids ?? row.currentPriceStudentIds ?? ""),
    ),
    note: String(row.note ?? ""),
  };
}

/** Coerce a list of price-table rows, dropping unusable ones and sorting by year. */
export function coerceFeePriceTables(rows: Array<Record<string, unknown>>): FeePriceTable[] {
  const out: FeePriceTable[] = [];
  for (const row of rows ?? []) {
    const t = coerceFeePriceTable(row);
    if (t) out.push(t);
  }
  return sortFeePriceTables(out);
}
