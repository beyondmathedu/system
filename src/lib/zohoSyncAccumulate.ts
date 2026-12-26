export type MonthAmountMap = Record<string, Record<number, number>>;

/** Parse `studentId:year:month` (or legacy `studentId:month`) into parts. */
export function parseYearMonthKey(key: string): {
  studentId: string;
  year: number | null;
  month: number;
} | null {
  const parts = String(key ?? "").split(":");
  if (parts.length === 3) {
    const studentId = parts[0] ?? "";
    const year = Number(parts[1]);
    const month = Number(parts[2]);
    if (
      !studentId ||
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      return null;
    }
    return { studentId, year, month };
  }
  if (parts.length === 2) {
    const studentId = parts[0] ?? "";
    const month = Number(parts[1]);
    if (!studentId || !Number.isInteger(month) || month < 1 || month > 12) return null;
    return { studentId, year: null, month };
  }
  return null;
}

export function yearMonthKey(year: number, month: number): string {
  return `${year}:${month}`;
}

/** Add a `studentId → month → amount` map (from client batch/checkpoint) into year-qualified keys. */
export function addMonthAmountMap(
  target: Map<string, number>,
  source: MonthAmountMap | undefined,
  fallbackYear: number,
): void {
  if (!source) return;
  for (const [studentId, months] of Object.entries(source)) {
    if (!studentId || !months) continue;
    for (const [monthStr, raw] of Object.entries(months)) {
      const month = Number(monthStr);
      const value = Number(raw) || 0;
      if (!month || month < 1 || month > 12 || !Number.isFinite(value) || value === 0) continue;
      const key = `${studentId}:${fallbackYear}:${month}`;
      target.set(key, Math.round(((target.get(key) ?? 0) + value) * 100) / 100);
    }
  }
}

/** Emit accumulated `studentId:year:month` totals as a per-sheet-year wire map. */
export function monthAmountMapFromKeyMap(
  source: Map<string, number>,
  forYear: number,
): MonthAmountMap {
  const out: MonthAmountMap = {};
  for (const [key, value] of source) {
    if (!Number.isFinite(value) || value === 0) continue;
    const parsed = parseYearMonthKey(key);
    if (!parsed || parsed.year !== forYear) continue;
    if (!out[parsed.studentId]) out[parsed.studentId] = {};
    out[parsed.studentId]![parsed.month] =
      Math.round(((out[parsed.studentId]![parsed.month] ?? 0) + value) * 100) / 100;
  }
  return out;
}

/** Merge prior batches + current batch key maps into a single student/year/month map. */
export function mergeZohoBatchTotals(
  prior: MonthAmountMap | undefined,
  batch: Map<string, number>,
  fallbackYear: number,
): Map<string, number> {
  const out = new Map<string, number>();
  addMonthAmountMap(out, prior, fallbackYear);
  for (const [key, value] of batch) {
    if (!Number.isFinite(value) || value === 0) continue;
    out.set(key, Math.round(((out.get(key) ?? 0) + value) * 100) / 100);
  }
  return out;
}
