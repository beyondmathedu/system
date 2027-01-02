import type { SupabaseClient } from "@supabase/supabase-js";
import { unstable_cache } from "next/cache";
import {
  FEE_OPENING_BALANCE_AS_OF_MONTH,
  FEE_OPENING_BALANCE_AS_OF_YEAR,
} from "@/lib/studentFeeOpeningBalance";
import {
  feeSheetStartMonthForYear,
  feeSheetYears,
} from "@/lib/feeSheetPeriods";
import {
  DEFAULT_LESSON_YEAR_STATE,
  parseLessonYearStateDbRow,
  type StudentLesson2026State,
} from "@/lib/lessonYearStateShared";
import {
  LEGACY_2026_STATE_SELECT,
  LEGACY_LESSON_STATE_YEAR,
  isMissingLessonMetricsTableError,
  mergeYearStateWithLegacyFallback,
  mergeYearStatesBatchWithLegacyFallback,
  parseLegacy2026StateRows,
  studentIdsNeedingLegacyStateFallback,
} from "@/lib/lessonYearStateLegacy";
import { mergeLessonYearStatesForView } from "@/lib/lessonCrossYearState";
import { lessonYearStateWindowYears } from "@/lib/lessonAcademicYearWindow";
import {
  FEE_RECORD_SELECT_WITH_SPLIT_REMARKS,
  FEE_RECORD_SELECT_WITH_SPLIT_REMARKS_LEGACY,
  FEE_RECORD_SELECT_LEGACY_NO_PAID_COUNT,
  isMissingFeeRecordColumnError,
  normalizeFeeRecordRow,
} from "@/lib/studentMonthlyFeeRecordsCompat";
import {
  SCHEDULE_CACHE_REVALIDATE_SEC,
  SCHEDULE_CACHE_TAG_FEE_RECORD,
} from "@/lib/scheduleCacheTags";
import { loadStudentsGradeContext } from "@/lib/studentsGradeContext.server";
import {
  loadStudentFeeTierSettingsAdmin,
} from "@/lib/studentFeeTierSettings";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { chunkSizeForRowMultiplicity, fetchRowsInChunks } from "@/lib/supabaseBatchIn";
import { expandFeeYearSnapshots } from "@/lib/studentFeeYearSnapshot";
import {
  buildStudentInactivePeriodsById,
  normalizeOptionalIsoDate,
  type StudentInactivePeriod,
} from "@/lib/studentVisibility";
import { loadRoomSlotTutorRulesCached } from "@/lib/roomSlotTutorRules";
import {
  STUDENT_EXAM_SELECT,
  studentExamInfoFromDbRow,
  type StudentExamDbRow,
  type StudentExamInfo,
} from "@/lib/studentExamInfo";

export type { StudentExamInfo } from "@/lib/studentExamInfo";
export { EMPTY_STUDENT_EXAM_INFO } from "@/lib/studentExamInfo";

export type FeeRecordBootstrapRow = ReturnType<typeof normalizeFeeRecordRow>;

export function feeSystemStartMonth1to12(sheetYear: number): number {
  return feeSheetStartMonthForYear(sheetYear);
}

export function monthEndIso(year: number, month1to12: number): string {
  const day = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return `${year}-${String(month1to12).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export async function loadExamInfoServer(
  supabase: SupabaseClient,
  studentId: string,
): Promise<StudentExamInfo> {
  const { data, error } = await supabase
    .from("student_exam_dates")
    .select(STUDENT_EXAM_SELECT)
    .eq("student_id", studentId)
    .maybeSingle();

  if (error) {
    const { data: mid } = await supabase
      .from("student_exam_dates")
      .select("exam_date, exam_content")
      .eq("student_id", studentId)
      .maybeSingle();
    if (mid) return studentExamInfoFromDbRow(mid as StudentExamDbRow);
    const { data: fallback } = await supabase
      .from("student_exam_dates")
      .select("exam_date")
      .eq("student_id", studentId)
      .maybeSingle();
    return studentExamInfoFromDbRow(fallback as StudentExamDbRow | null);
  }

  return studentExamInfoFromDbRow(data as StudentExamDbRow | null);
}

export type StudentVisibilityModeServer = {
  mode: "active" | "inactive";
  effective_date: string;
  reactivate_date: string | null;
};

function hkTodayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type StudentInactivePeriodRowServer = {
  id?: number;
  student_id: string;
  start_date: string;
  end_date: string | null;
  note: string;
};

function isMissingVisibilityPeriodsTableError(message: string): boolean {
  const m = String(message ?? "").toLowerCase();
  return (
    m.includes("student_visibility_periods") &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("not found"))
  );
}

export async function loadStudentInactivePeriodsBatchServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<StudentInactivePeriodRowServer[]> {
  if (!studentIds.length) return [];
  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_visibility_periods")
        .select("id, student_id, start_date, end_date, note")
        .in("student_id", chunk)
        .order("start_date", { ascending: true }),
  });

  if (error) {
    if (!isMissingVisibilityPeriodsTableError(error)) throw new Error(error);
    // Fallback to legacy single-row mode.
    const legacy = await fetchRowsInChunks({
      ids: studentIds,
      concurrency: 8,
      query: (chunk) =>
        supabase
          .from("student_visibility_modes")
          .select("student_id, mode, effective_date, reactivate_date")
          .in("student_id", chunk),
    });
    if (legacy.error) throw new Error(legacy.error);
    const out: StudentInactivePeriodRowServer[] = [];
    for (const row of legacy.data ?? []) {
      const mode = String((row as { mode?: string }).mode ?? "active").toLowerCase();
      if (mode !== "inactive") continue;
      const sid = String((row as { student_id?: string }).student_id ?? "").trim();
      const start = String((row as { effective_date?: string }).effective_date ?? "").trim();
      if (!sid || !start) continue;
      out.push({
        student_id: sid,
        start_date: start,
        end_date: normalizeOptionalIsoDate((row as { reactivate_date?: string | null }).reactivate_date),
        note: "fallback: student_visibility_modes",
      });
    }
    return out;
  }

  return (data ?? []).map((row) => {
    const idRaw = (row as { id?: number | string | null }).id;
    const idNum = idRaw == null || idRaw === "" ? NaN : Number(idRaw);
    return {
      ...(Number.isFinite(idNum) && idNum > 0 ? { id: idNum } : {}),
      student_id: String((row as { student_id?: string }).student_id ?? ""),
      start_date: String((row as { start_date?: string }).start_date ?? ""),
      end_date: normalizeOptionalIsoDate((row as { end_date?: string | null }).end_date),
      note: String((row as { note?: string | null }).note ?? ""),
    };
  });
}

export async function loadStudentVisibilityModeServer(
  supabase: SupabaseClient,
  studentId: string,
): Promise<StudentVisibilityModeServer> {
  const defaultDate = hkTodayIso();

  // Prefer new periods model.
  try {
    const { data, error } = await supabase
      .from("student_visibility_periods")
      .select("start_date, end_date")
      .eq("student_id", studentId)
      .order("start_date", { ascending: true });
    if (error) throw error;
    const today = defaultDate;
    const active = (data ?? [])
      .map((r) => ({
        start: String((r as { start_date?: string }).start_date ?? "").trim(),
        end: normalizeOptionalIsoDate((r as { end_date?: string | null }).end_date),
      }))
      .filter((p) => p.start && p.start <= today && (!p.end || today < p.end))
      .sort((a, b) => b.start.localeCompare(a.start))[0];
    if (active) {
      return { mode: "inactive", effective_date: active.start, reactivate_date: active.end };
    }
    return { mode: "active", effective_date: defaultDate, reactivate_date: null };
  } catch {
    // fall back to legacy below
  }

  const { data, error } = await supabase
    .from("student_visibility_modes")
    .select("student_id, mode, effective_date, reactivate_date")
    .eq("student_id", studentId)
    .maybeSingle();

  if (error && /reactivate_date/i.test(error.message)) {
    const { data: fallback } = await supabase
      .from("student_visibility_modes")
      .select("student_id, mode, effective_date")
      .eq("student_id", studentId)
      .maybeSingle();
    if (!fallback) {
      return { mode: "active", effective_date: defaultDate, reactivate_date: null };
    }
    const rawMode = String(fallback.mode ?? "active").toLowerCase();
    return {
      mode: rawMode === "inactive" ? "inactive" : "active",
      effective_date: String(fallback.effective_date ?? defaultDate),
      reactivate_date: null,
    };
  }

  if (!data) {
    return { mode: "active", effective_date: defaultDate, reactivate_date: null };
  }

  const rawMode = String(data.mode ?? "active").toLowerCase();
  return {
    mode: rawMode === "inactive" ? "inactive" : "active",
    effective_date: String(data.effective_date ?? defaultDate),
    reactivate_date: normalizeOptionalIsoDate(
      (data as { reactivate_date?: string | null }).reactivate_date,
    ),
  };
}

export async function loadLessonScheduleRecordsServer(
  supabase: SupabaseClient,
  studentId: string,
): Promise<unknown[]> {
  const { data } = await supabase
    .from("student_lesson_records")
    .select("records")
    .eq("student_id", studentId)
    .maybeSingle();
  if (!data?.records || !Array.isArray(data.records)) return [];
  return data.records;
}

async function loadLegacy2026StatesBatchServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<Record<string, StudentLesson2026State>> {
  if (!studentIds.length) return {};
  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase.from("student_lessons_2026_state").select(LEGACY_2026_STATE_SELECT).in("student_id", chunk),
  });
  if (error) throw new Error(error);
  return parseLegacy2026StateRows(data as Array<Record<string, unknown>>);
}

export async function loadLessonYearStateServer(
  supabase: SupabaseClient,
  studentId: string,
  year: number,
): Promise<StudentLesson2026State> {
  // Cross-year makeups (e.g. 2026-12-28 → 2027-01-02) live in the row of
  // their original lesson year but must be visible from both year pages, so
  // the neighbouring rows are loaded and merged in.
  const windowYears = lessonYearStateWindowYears(year);
  const { data } = await supabase
    .from("student_lessons_year_state")
    .select("year, attendance, hidden_dates, overrides, reschedule_entries, extra_entries")
    .eq("student_id", studentId)
    .in("year", windowYears);

  const statesByYear: Record<number, StudentLesson2026State> = {};
  for (const row of data ?? []) {
    const rowYear = Number((row as { year?: number }).year);
    if (!Number.isFinite(rowYear)) continue;
    statesByYear[rowYear] = parseLessonYearStateDbRow(row as Record<string, unknown>);
  }

  const ownYearState = statesByYear[year] ?? { ...DEFAULT_LESSON_YEAR_STATE };
  if (year === LEGACY_LESSON_STATE_YEAR) {
    const legacyMap = await loadLegacy2026StatesBatchServer(supabase, [studentId]);
    statesByYear[year] = mergeYearStateWithLegacyFallback(
      ownYearState,
      legacyMap[studentId],
      year,
    );
  }

  return mergeLessonYearStatesForView(year, statesByYear);
}

export async function loadLessonScheduleRecordsBatchServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<Record<string, unknown[]>> {
  if (!studentIds.length) return {};
  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase.from("student_lesson_records").select("student_id, records").in("student_id", chunk),
  });
  if (error) throw new Error(error);
  const out: Record<string, unknown[]> = {};
  for (const row of data) {
    out[String((row as { student_id?: string }).student_id)] = Array.isArray(
      (row as { records?: unknown }).records,
    )
      ? ((row as { records: unknown[] }).records as unknown[])
      : [];
  }
  return out;
}

export async function loadLessonYearStatesBatchServer(
  supabase: SupabaseClient,
  studentIds: string[],
  year: number,
): Promise<Record<string, StudentLesson2026State>> {
  if (!studentIds.length) return {};
  // Cross-year makeups live in the row of their original lesson year but must
  // be visible from both year pages, so the neighbouring rows are loaded and
  // merged in (see `mergeLessonYearStatesForView`).
  const windowYears = lessonYearStateWindowYears(year);
  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_lessons_year_state")
        .select("student_id, year, attendance, hidden_dates, overrides, reschedule_entries, extra_entries")
        .in("year", windowYears)
        .in("student_id", chunk),
  });
  if (error) throw new Error(error);

  const statesByYearByStudent: Record<string, Record<number, StudentLesson2026State>> = {};
  for (const row of data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    if (!sid) continue;
    const rowYear = Number((row as { year?: number }).year);
    if (!Number.isFinite(rowYear)) continue;
    const byYear = statesByYearByStudent[sid] ?? {};
    byYear[rowYear] = parseLessonYearStateDbRow(row as Record<string, unknown>);
    statesByYearByStudent[sid] = byYear;
  }

  const yearStates: Record<string, StudentLesson2026State> = {};
  for (const sid of studentIds) {
    yearStates[sid] = mergeLessonYearStatesForView(year, statesByYearByStudent[sid] ?? {});
  }

  const needLegacy = studentIdsNeedingLegacyStateFallback(studentIds, yearStates, year);
  if (!needLegacy.length) {
    return mergeYearStatesBatchWithLegacyFallback(studentIds, year, yearStates, {});
  }

  const legacyStates = await loadLegacy2026StatesBatchServer(supabase, needLegacy);
  return mergeYearStatesBatchWithLegacyFallback(studentIds, year, yearStates, legacyStates);
}

async function loadLessonMetricsBatchServer(
  supabase: SupabaseClient,
  studentIds: string[],
  year: number,
): Promise<{ data: Array<Record<string, unknown>>; error: string | null }> {
  if (!studentIds.length) return { data: [], error: null };

  const yearResult = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_lessons_year_metrics")
        .select("student_id, remedial_count")
        .eq("year", year)
        .in("student_id", chunk),
  });

  if (yearResult.error && !isMissingLessonMetricsTableError(yearResult.error)) {
    return { data: [], error: yearResult.error };
  }

  const byId = new Map<string, Record<string, unknown>>();
  for (const row of yearResult.data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    if (sid) byId.set(sid, row as Record<string, unknown>);
  }

  if (year !== LEGACY_LESSON_STATE_YEAR) {
    return { data: [...byId.values()], error: null };
  }

  const missing = studentIds.filter((id) => !byId.has(id));
  if (!missing.length) return { data: [...byId.values()], error: null };

  const legacyResult = await fetchRowsInChunks({
    ids: missing,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_lessons_2026_metrics")
        .select("student_id, remedial_count")
        .in("student_id", chunk),
  });
  if (legacyResult.error) return { data: [], error: legacyResult.error };

  for (const row of legacyResult.data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    if (sid && !byId.has(sid)) byId.set(sid, row as Record<string, unknown>);
  }

  return { data: [...byId.values()], error: null };
}

export async function loadStudentMonthlyFeeRecordsInMonthRangeServer(
  supabase: SupabaseClient,
  params: {
    studentIds: string[];
    year: number;
    monthFrom: number;
    monthTo: number;
  },
): Promise<FeeRecordBootstrapRow[]> {
  const { studentIds, year, monthFrom, monthTo } = params;
  return loadStudentMonthlyFeeRecordsForRangesServer(supabase, [
    { year, monthFrom, monthTo },
  ], studentIds);
}

/**
 * Fee rows for several year/month ranges at once (used when a sheet year is
 * after the fee system start year, so prior-year arrears must be included).
 */
export async function loadStudentMonthlyFeeRecordsForRangesServer(
  supabase: SupabaseClient,
  ranges: Array<{ year: number; monthFrom: number; monthTo: number }>,
  studentIds: string[],
): Promise<FeeRecordBootstrapRow[]> {
  if (!studentIds.length) return [];
  const usable = ranges.filter((r) => r.monthTo >= r.monthFrom);
  if (!usable.length) return [];

  // PostgREST caps a single response at 1000 rows. Keep each (chunk × range)
  // query below the cap so later student_ids cannot be silently truncated in
  // 2027/2028/2029 sheets (which aggregate 8–44 months of fee history).
  const rowsPerStudent = usable.reduce((sum, r) => sum + (r.monthTo - r.monthFrom + 1), 0);
  const safeChunkSize = chunkSizeForRowMultiplicity(rowsPerStudent);

  async function loadWithSelect(select: string) {
    const { data, error } = await fetchRowsInChunks<Record<string, unknown>>({
      ids: studentIds,
      chunkSize: safeChunkSize,
      concurrency: 8,
      query: async (chunk) => {
        const results = await Promise.all(
          usable.map(async (range) => {
            const result = await supabase
              .from("student_monthly_fee_records")
              .select(select)
              .eq("year", range.year)
              .gte("month", range.monthFrom)
              .lte("month", range.monthTo)
              .in("student_id", chunk);
            return {
              data: (result.data ?? []) as unknown as Record<string, unknown>[],
              error: result.error as { message: string } | null,
            };
          }),
        );
        const rows: Record<string, unknown>[] = [];
        let firstError: { message: string } | null = null;
        for (const result of results) {
          if (result.error && !firstError) firstError = result.error;
          rows.push(...result.data);
        }
        return { data: rows, error: firstError };
      },
    });
    if (error) throw new Error(error);
    return data;
  }

  let rows: Record<string, unknown>[];
  try {
    rows = await loadWithSelect(FEE_RECORD_SELECT_WITH_SPLIT_REMARKS);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!isMissingFeeRecordColumnError(msg)) throw e;
    try {
      rows = await loadWithSelect(FEE_RECORD_SELECT_WITH_SPLIT_REMARKS_LEGACY);
    } catch (e2) {
      const msg2 = e2 instanceof Error ? e2.message : String(e2);
      if (!isMissingFeeRecordColumnError(msg2)) throw e2;
      rows = await loadWithSelect(FEE_RECORD_SELECT_LEGACY_NO_PAID_COUNT);
    }
  }

  return rows.map((row) => normalizeFeeRecordRow(row));
}

function isMissingOpeningBalanceTableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("does not exist") ||
    m.includes("schema cache") ||
    (m.includes("student_fee_opening_balances") &&
      (m.includes("could not find") || m.includes("not found")))
  );
}

function isMissingHeldBackYearsTableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("does not exist") ||
    m.includes("schema cache") ||
    (m.includes("student_held_back_years") &&
      (m.includes("could not find") || m.includes("not found")))
  );
}

function isMissingGradeHistoryTableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("does not exist") ||
    m.includes("schema cache") ||
    (m.includes("student_grade_history") &&
      (m.includes("could not find") || m.includes("not found")))
  );
}

export async function loadStudentFeeOpeningBalancesServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<{ balances: Record<string, number>; error?: string; tableMissing?: boolean }> {
  if (!studentIds.length) return { balances: {} };

  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_fee_opening_balances")
        .select("student_id, opening_balance")
        .eq("as_of_year", FEE_OPENING_BALANCE_AS_OF_YEAR)
        .eq("as_of_month", FEE_OPENING_BALANCE_AS_OF_MONTH)
        .in("student_id", chunk),
  });

  if (error) {
    return {
      balances: {},
      error,
      tableMissing: isMissingOpeningBalanceTableError(error),
    };
  }

  const balances: Record<string, number> = {};
  for (const row of data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    if (!sid) continue;
    balances[sid] = Number((row as { opening_balance?: number | null }).opening_balance ?? 0) || 0;
  }
  return { balances };
}

export async function loadStudentHeldBackYearsServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<{
  byStudentId: Record<string, number[]>;
  error?: string;
  tableMissing?: boolean;
}> {
  if (!studentIds.length) return { byStudentId: {} };

  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase.from("student_held_back_years").select("student_id, promotion_year").in("student_id", chunk),
  });

  if (error) {
    return {
      byStudentId: {},
      error,
      tableMissing: isMissingHeldBackYearsTableError(error),
    };
  }

  const byStudentId: Record<string, number[]> = {};
  for (const row of data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    const year = Math.trunc(
      Number(
        (row as { promotion_year?: number; academic_year?: number }).promotion_year ??
          (row as { academic_year?: number }).academic_year,
      ),
    );
    if (!sid || !Number.isFinite(year)) continue;
    if (!byStudentId[sid]) byStudentId[sid] = [];
    byStudentId[sid].push(year);
  }
  for (const sid of Object.keys(byStudentId)) {
    byStudentId[sid] = Array.from(new Set(byStudentId[sid])).sort((a, b) => a - b);
  }
  return { byStudentId };
}

export type FeeRecordGradeHistoryRow = {
  academicYear: string;
  grade: string;
  status: "normal" | "repeating" | "promoted" | "manual_adjustment";
  note: string;
};

export async function loadStudentGradeHistoryServer(
  supabase: SupabaseClient,
  studentIds: string[],
): Promise<{
  byStudentId: Record<string, Record<string, FeeRecordGradeHistoryRow>>;
  error?: string;
  tableMissing?: boolean;
}> {
  if (!studentIds.length) return { byStudentId: {} };

  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_grade_history")
        .select("student_id, academic_year, grade, status, note")
        .in("student_id", chunk),
  });

  if (error) {
    return {
      byStudentId: {},
      error,
      tableMissing: isMissingGradeHistoryTableError(error),
    };
  }

  const byStudentId: Record<string, Record<string, FeeRecordGradeHistoryRow>> = {};
  for (const row of data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    const academicYear = String((row as { academic_year?: string }).academic_year ?? "").trim();
    const grade = String((row as { grade?: string }).grade ?? "").trim();
    if (!sid || !/^\d{4}-\d{2}$/.test(academicYear) || !grade) continue;
    const statusRaw = String((row as { status?: string }).status ?? "normal")
      .trim()
      .toLowerCase();
    const status: FeeRecordGradeHistoryRow["status"] =
      statusRaw === "repeating" ||
      statusRaw === "promoted" ||
      statusRaw === "manual_adjustment"
        ? statusRaw
        : "normal";
    if (!byStudentId[sid]) byStudentId[sid] = {};
    byStudentId[sid][academicYear] = {
      academicYear,
      grade,
      status,
      note: String((row as { note?: string }).note ?? ""),
    };
  }
  return { byStudentId };
}

export type FeeRecordStudentVisibility = {
  periods: StudentInactivePeriod[];
};

export type FeeRecordBootstrapStudent = {
  id: string;
  name_zh: string;
  name_en: string;
  nickname_en: string;
  grade: string;
  student_phone: string;
  created_at: string;
};

/** Admin fee sheet: students + bulk lesson/fee data in one server pass. */
export async function loadFeeRecordBootstrap(
  supabase: SupabaseClient,
  params: { sheetYear: number; sheetMonth: number },
) {
  const { sheetYear, sheetMonth } = params;
  const currentMonth = sheetMonth;

  // Wave 1: students + fee tiers (independent; no logic change).
  const [studentRes, feeTierBundle] = await Promise.all([
    supabase
      .from("students")
      .select("id, name_zh, name_en, nickname_en, grade, student_phone, created_at")
      .order("id"),
    loadStudentFeeTierSettingsAdmin(supabase),
  ]);
  if (studentRes.error) throw new Error(studentRes.error.message);
  const studentRows = studentRes.data;

  const students: FeeRecordBootstrapStudent[] = (studentRows ?? [])
    .map((r) => ({
      id: String(r.id ?? ""),
      name_zh: String(r.name_zh ?? ""),
      name_en: String(r.name_en ?? ""),
      nickname_en: String(r.nickname_en ?? ""),
      grade: String(r.grade ?? ""),
      student_phone: String((r as { student_phone?: string | null }).student_phone ?? ""),
      created_at: String((r as { created_at?: string | null }).created_at ?? ""),
    }))
    .filter((s) => Boolean(s.id));

  const ids = students.map((s) => s.id);
  const feeStartMonth = feeSystemStartMonth1to12(sheetYear);
  const endMonthForPricing = currentMonth - 1;

  // Opening balance is the 2026/04 base → applies to every sheet year from 2026 on.
  const openingPromise =
    sheetYear >= FEE_OPENING_BALANCE_AS_OF_YEAR
      ? loadStudentFeeOpeningBalancesServer(supabase, ids)
      : Promise.resolve({ balances: {} as Record<string, number> });

  // Wave 2: visibility is only needed for the return map — run it with the other batches
  // instead of awaiting it first (removes a sequential waterfall, same payload).
  const [
    vis,
    metricsResult,
    feeRows,
    recordsMap,
    yearStatesByYearMap,
    openingResult,
    heldBackYearsResult,
    gradeHistoryResult,
  ] = await Promise.all([
    ids.length
      ? fetchRowsInChunks({
          ids,
          concurrency: 8,
          query: (chunk) =>
            supabase
              .from("student_visibility_periods")
              .select("student_id, start_date, end_date, note")
              .in("student_id", chunk),
        })
      : Promise.resolve({
          data: [] as Array<{
            student_id?: string;
            start_date?: string;
            end_date?: string | null;
            note?: string | null;
          }>,
          error: null as string | null,
        }),
    ids.length
      ? loadLessonMetricsBatchServer(supabase, ids, sheetYear)
      : Promise.resolve({ data: [], error: null }),
    ids.length
      ? loadFeeRowsForSheetPeriod(supabase, sheetYear, currentMonth, ids)
      : Promise.resolve([] as FeeRecordBootstrapRow[]),
    ids.length ? loadLessonScheduleRecordsBatchServer(supabase, ids) : Promise.resolve({}),
    loadFeeYearStatesForYearsServer(supabase, ids, sheetYear),
    openingPromise,
    ids.length
      ? loadStudentHeldBackYearsServer(supabase, ids)
      : Promise.resolve({ byStudentId: {} as Record<string, number[]> }),
    ids.length
      ? loadStudentGradeHistoryServer(supabase, ids)
      : Promise.resolve({
          byStudentId: {} as Record<string, Record<string, FeeRecordGradeHistoryRow>>,
        }),
  ]);

  if (vis.error) throw new Error(vis.error);
  if (metricsResult.error) throw new Error(metricsResult.error);

  const periodsById = buildStudentInactivePeriodsById(vis.data ?? []);
  const visibilityByStudentId: Record<string, FeeRecordStudentVisibility> = {};
  for (const id of ids) {
    visibilityByStudentId[id] = {
      periods: periodsById[id] ?? [],
    };
  }

  return {
    students,
    metricsRows: metricsResult.data ?? [],
    feeRows,
    recordsMap,
    yearStatesByYearMap,
    openingResult,
    heldBackYearsResult,
    gradeHistoryResult,
    feeStartMonth,
    endMonthForPricing,
    visibilityByStudentId,
    feeTierBundle,
  };
}

export type FeeRecordBootstrapPayload = Awaited<ReturnType<typeof loadFeeRecordBootstrap>>;

type FeeRecordYearCore = Pick<
  FeeRecordBootstrapPayload,
  | "students"
  | "metricsRows"
  | "recordsMap"
  | "yearStatesByYearMap"
  | "visibilityByStudentId"
  | "feeTierBundle"
>;

type FeeRecordMonthPart = Pick<
  FeeRecordBootstrapPayload,
  "feeRows" | "feeStartMonth" | "endMonthForPricing"
>;

async function loadFeeYearCoreUncached(sheetYear: number): Promise<FeeRecordYearCore> {
  const supabase = getSupabaseAdmin();
  // Same parallel shape as loadFeeRecordBootstrap (no payload change).
  const [studentRes, feeTierBundle] = await Promise.all([
    supabase
      .from("students")
      .select("id, name_zh, name_en, nickname_en, grade, student_phone, created_at")
      .order("id"),
    loadStudentFeeTierSettingsAdmin(supabase),
  ]);
  if (studentRes.error) throw new Error(studentRes.error.message);
  const studentRows = studentRes.data;

  const students: FeeRecordBootstrapStudent[] = (studentRows ?? [])
    .map((r) => ({
      id: String(r.id ?? ""),
      name_zh: String(r.name_zh ?? ""),
      name_en: String(r.name_en ?? ""),
      nickname_en: String(r.nickname_en ?? ""),
      grade: String(r.grade ?? ""),
      student_phone: String((r as { student_phone?: string | null }).student_phone ?? ""),
      created_at: String((r as { created_at?: string | null }).created_at ?? ""),
    }))
    .filter((s) => Boolean(s.id));

  const ids = students.map((s) => s.id);
  const [vis, metricsResult, recordsMap, yearStatesByYearMap] = await Promise.all([
    ids.length
      ? fetchRowsInChunks({
          ids,
          concurrency: 8,
          query: (chunk) =>
            supabase
              .from("student_visibility_periods")
              .select("student_id, start_date, end_date, note")
              .in("student_id", chunk),
        })
      : Promise.resolve({
          data: [] as Array<{
            student_id?: string;
            start_date?: string;
            end_date?: string | null;
            note?: string | null;
          }>,
          error: null as string | null,
        }),
    ids.length
      ? loadLessonMetricsBatchServer(supabase, ids, sheetYear)
      : Promise.resolve({ data: [], error: null }),
    ids.length ? loadLessonScheduleRecordsBatchServer(supabase, ids) : Promise.resolve({}),
    loadFeeYearStatesForYearsServer(supabase, ids, sheetYear),
  ]);
  if (vis.error) throw new Error(vis.error);
  if (metricsResult.error) throw new Error(metricsResult.error);

  const periodsById = buildStudentInactivePeriodsById(vis.data ?? []);
  const visibilityByStudentId: Record<string, FeeRecordStudentVisibility> = {};
  for (const id of ids) {
    visibilityByStudentId[id] = {
      periods: periodsById[id] ?? [],
    };
  }

  return {
    students,
    metricsRows: metricsResult.data ?? [],
    recordsMap,
    yearStatesByYearMap,
    visibilityByStudentId,
    feeTierBundle,
  };
}

/**
 * Lesson year states for every calendar year the fee sheet can bill
 * (fee system start year → sheet year), keyed by year string.
 */
async function loadFeeYearStatesForYearsServer(
  supabase: SupabaseClient,
  studentIds: string[],
  sheetYear: number,
): Promise<Record<string, Record<string, StudentLesson2026State>>> {
  const years = feeSheetYears(sheetYear);
  const out: Record<string, Record<string, StudentLesson2026State>> = {};
  if (!studentIds.length || !years.length) return out;
  const loaded = await Promise.all(
    years.map(async (year) => ({
      year,
      states: await loadLessonYearStatesBatchServer(supabase, studentIds, year),
    })),
  );
  for (const { year, states } of loaded) out[String(year)] = states;
  return out;
}

async function loadFeeRowsForSheetPeriod(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  sheetYear: number,
  sheetMonth: number,
  studentIds: string[],
): Promise<FeeRecordBootstrapRow[]> {
  const years = feeSheetYears(sheetYear);

  // Locked prior-year snapshots replace hundreds of historical monthly rows
  // with one compact row per student per year. The current sheet year is always
  // read from raw monthly records so live edits remain immediate.
  const snapshotRowsByYear: Record<number, FeeRecordBootstrapRow[]> = {};
  const priorYears = years.filter((y) => y < sheetYear);
  if (priorYears.length) {
    const snapRes = await supabase
      .from("student_fee_year_snapshots")
      .select("year, student_id, months")
      .in("year", priorYears);
    if (snapRes.error) {
      if (!isMissingFeeYearSnapshotTableError(snapRes.error.message)) {
        throw new Error(snapRes.error.message);
      }
    } else {
      const expanded = expandFeeYearSnapshots(
        (snapRes.data ?? []) as Array<{
          year: number;
          student_id: string;
          months: Record<string, Record<string, unknown>> | null;
        }>,
      );
      for (const row of expanded) {
        if (!snapshotRowsByYear[row.year]) snapshotRowsByYear[row.year] = [];
        snapshotRowsByYear[row.year].push(row);
      }
    }
  }

  // `lock_fee_year_snapshot(year)` rebuilds every row for that year in one
  // atomic transaction, so any snapshot rows for a prior year mean that year
  // is fully locked. Students without a 2026 snapshot had no 2026 fee records
  // at lock time (e.g. students enrolled in 2027).
  const lockedYears = new Set<number>(
    priorYears.filter((year) => (snapshotRowsByYear[year]?.length ?? 0) > 0),
  );

  const ranges = years
    .filter((year) => !lockedYears.has(year))
    .map((year) => ({
      year,
      monthFrom: feeSheetStartMonthForYear(year),
      monthTo: year === sheetYear ? sheetMonth : 12,
    }));
  const rawFeeRows = studentIds.length
    ? await loadStudentMonthlyFeeRecordsForRangesServer(supabase, ranges, studentIds)
    : [];
  // Snapshots store every month present in the source table (including 2026/01–04,
  // which are covered by the opening balance). Only expose months from the fee
  // system start so arrears never double-count the opening period.
  const minMonthByYear = new Map(years.map((year) => [year, feeSheetStartMonthForYear(year)]));
  const snapshotFeeRows = years.flatMap((year) =>
    lockedYears.has(year)
      ? (snapshotRowsByYear[year] ?? []).filter(
          (row) => row.month >= (minMonthByYear.get(year) ?? 1),
        )
      : [],
  );
  return [...rawFeeRows, ...snapshotFeeRows];
}

async function loadFeeMonthPartUncached(
  sheetYear: number,
  sheetMonth: number,
  studentIds: string[],
): Promise<FeeRecordMonthPart> {
  const supabase = getSupabaseAdmin();
  const feeStartMonth = feeSystemStartMonth1to12(sheetYear);
  const endMonthForPricing = sheetMonth - 1;
  const feeRows = await loadFeeRowsForSheetPeriod(supabase, sheetYear, sheetMonth, studentIds);
  return { feeRows, feeStartMonth, endMonthForPricing };
}

function isMissingFeeYearSnapshotTableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("student_fee_year_snapshots") &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("could not find"))
  );
}

function loadFeeYearCoreCached(sheetYear: number): Promise<FeeRecordYearCore> {
  const y = Math.floor(sheetYear);
  return unstable_cache(
    () => loadFeeYearCoreUncached(y),
    ["fee-year-core-v4", String(y)],
    { revalidate: SCHEDULE_CACHE_REVALIDATE_SEC.feeRecord, tags: [SCHEDULE_CACHE_TAG_FEE_RECORD] },
  )();
}

function loadFeeMonthPartCached(sheetYear: number, sheetMonth: number): Promise<FeeRecordMonthPart> {
  const y = Math.floor(sheetYear);
  const m = Math.floor(sheetMonth);
  return unstable_cache(
    async () => {
      const yearCore = await loadFeeYearCoreCached(y);
      return loadFeeMonthPartUncached(
        y,
        m,
        yearCore.students.map((s) => s.id),
      );
    },
    ["fee-month-rows-v4", String(y), String(m)],
    { revalidate: SCHEDULE_CACHE_REVALIDATE_SEC.feeRecord, tags: [SCHEDULE_CACHE_TAG_FEE_RECORD] },
  )();
}

/** Cached fee-sheet bootstrap (year core + month fee rows; opening/grade stay fresh). */
export async function loadFeeRecordBootstrapCached(
  sheetYear: number,
  sheetMonth: number,
): Promise<FeeRecordBootstrapPayload> {
  const y = Math.floor(sheetYear);
  const m = Math.floor(sheetMonth);
  const [yearCore, monthPart, gradeContext] = await Promise.all([
    loadFeeYearCoreCached(y),
    loadFeeMonthPartCached(y, m),
    loadStudentsGradeContext(),
  ]);

  const ids = yearCore.students.map((s) => s.id);
  const supabase = getSupabaseAdmin();
  const openingResult =
    y >= FEE_OPENING_BALANCE_AS_OF_YEAR
      ? await loadStudentFeeOpeningBalancesServer(supabase, ids)
      : { balances: {} as Record<string, number> };

  return {
    ...yearCore,
    ...monthPart,
    openingResult,
    heldBackYearsResult: { byStudentId: gradeContext.heldBackYearsByStudentId },
    gradeHistoryResult: {
      byStudentId: gradeContext.gradeHistoryByStudentId as Record<
        string,
        Record<string, FeeRecordGradeHistoryRow>
      >,
    },
  };
}

export type FeeRecordMonthDeltaPayload = Pick<
  FeeRecordBootstrapPayload,
  | "feeRows"
  | "feeStartMonth"
  | "endMonthForPricing"
  | "openingResult"
  | "heldBackYearsResult"
  | "gradeHistoryResult"
>;

/**
 * Month/year-switch delta: fee rows + opening/grade freshness only.
 * Caller keeps year-core (students, schedules, metrics) on the client.
 */
export async function loadFeeRecordMonthDeltaCached(
  sheetYear: number,
  sheetMonth: number,
): Promise<FeeRecordMonthDeltaPayload> {
  const y = Math.floor(sheetYear);
  const m = Math.floor(sheetMonth);
  const [yearCore, monthPart, gradeContext] = await Promise.all([
    loadFeeYearCoreCached(y),
    loadFeeMonthPartCached(y, m),
    loadStudentsGradeContext(),
  ]);
  const ids = yearCore.students.map((s) => s.id);
  const supabase = getSupabaseAdmin();
  const openingResult =
    y >= FEE_OPENING_BALANCE_AS_OF_YEAR
      ? await loadStudentFeeOpeningBalancesServer(supabase, ids)
      : { balances: {} as Record<string, number> };
  return {
    ...monthPart,
    openingResult,
    heldBackYearsResult: { byStudentId: gradeContext.heldBackYearsByStudentId },
    gradeHistoryResult: {
      byStudentId: gradeContext.gradeHistoryByStudentId as Record<
        string,
        Record<string, FeeRecordGradeHistoryRow>
      >,
    },
  };
}

export async function upsertStudentFeeOpeningBalanceAdmin(
  studentId: string,
  openingBalance: number,
): Promise<{ ok: boolean; error?: string; tableMissing?: boolean }> {
  const value = Number(openingBalance) || 0;
  const { error } = await getSupabaseAdmin().from("student_fee_opening_balances").upsert(
    {
      student_id: studentId,
      as_of_year: FEE_OPENING_BALANCE_AS_OF_YEAR,
      as_of_month: FEE_OPENING_BALANCE_AS_OF_MONTH,
      opening_balance: value,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "student_id,as_of_year,as_of_month" },
  );
  if (error) {
    return { ok: false, error: error.message, tableMissing: isMissingOpeningBalanceTableError(error.message) };
  }
  return { ok: true };
}

function normalizeFeePricingGradeForAdmin(raw: string): string | null {
  const s = String(raw ?? "").trim().replace(/\s/g, "").toUpperCase();
  const m = /^F\.?([1-6])$/.exec(s);
  return m ? `F${m[1]}` : null;
}

/**
 * Lock one student-month to a tuition pricing grade (or clear lock with "").
 * Updates only fee_pricing_grade / lesson_unit_price; does not wipe remarks or paid.
 */
export async function patchStudentMonthlyFeePricingGradeAdmin(input: {
  studentId: string;
  year: number;
  month: number;
  feePricingGrade: string;
  submittedAmount?: number;
}): Promise<{ ok: boolean; error?: string; feePricingGrade: string | null }> {
  const studentId = String(input.studentId ?? "").trim();
  const year = Math.floor(Number(input.year));
  const month = Math.floor(Number(input.month));
  const feePricingGrade = normalizeFeePricingGradeForAdmin(input.feePricingGrade);
  if (!studentId || !Number.isFinite(year) || month < 1 || month > 12) {
    return { ok: false, error: "invalid_fee_pricing_patch", feePricingGrade: null };
  }

  const admin = getSupabaseAdmin();
  const updatedAt = new Date().toISOString();
  const { data, error } = await admin
    .from("student_monthly_fee_records")
    .update({
      fee_pricing_grade: feePricingGrade,
      lesson_unit_price: null,
      updated_at: updatedAt,
    })
    .eq("student_id", studentId)
    .eq("year", year)
    .eq("month", month)
    .select("student_id");
  if (error) {
    return { ok: false, error: error.message, feePricingGrade };
  }
  if (data && data.length > 0) {
    return { ok: true, feePricingGrade };
  }

  const submitted = Math.round((Number(input.submittedAmount) || 0) * 100) / 100;
  const { error: insertErr } = await admin.from("student_monthly_fee_records").insert({
    student_id: studentId,
    year,
    month,
    submitted_amount: submitted,
    lesson_unit_price: null,
    fee_pricing_grade: feePricingGrade,
    remarks: "",
    updated_at: updatedAt,
  });
  if (insertErr) {
    return { ok: false, error: insertErr.message, feePricingGrade };
  }
  return { ok: true, feePricingGrade };
}

export type StudentLessonsBootstrapStudent = {
  id: string;
  name_zh: string | null;
  name_en: string | null;
  nickname_en: string | null;
  grade: string | null;
  school: string | null;
  textbook_publisher: string | null;
  takes_m1: boolean | null;
  takes_m2: boolean | null;
  m1_textbook_publisher: string | null;
  m2_textbook_publisher: string | null;
};

/** One pass for student lessons hub / year page (shared by API + RSC). */
export async function loadStudentLessonsBootstrap(
  supabase: SupabaseClient,
  studentId: string,
  year: number,
) {
  const [
    studentRes,
    examInfo,
    scheduleRecords,
    yearState,
    visibilityMode,
    inactivePeriods,
    roomSlotTutorRules,
    heldBackYearsResult,
    gradeHistoryResult,
  ] = await Promise.all([
      supabase
        .from("students")
        .select("id, name_zh, name_en, nickname_en, grade, school, textbook_publisher, takes_m1, takes_m2, m1_textbook_publisher, m2_textbook_publisher")
        .eq("id", studentId)
        .maybeSingle(),
      loadExamInfoServer(supabase, studentId),
      loadLessonScheduleRecordsServer(supabase, studentId),
      loadLessonYearStateServer(supabase, studentId, year),
      loadStudentVisibilityModeServer(supabase, studentId),
      loadStudentInactivePeriodsBatchServer(supabase, [studentId]),
      loadRoomSlotTutorRulesCached(),
      loadStudentHeldBackYearsServer(supabase, [studentId]),
      loadStudentGradeHistoryServer(supabase, [studentId]),
    ]);

  if (studentRes.error) throw new Error(studentRes.error.message);

  return {
    student: (studentRes.data ?? null) as StudentLessonsBootstrapStudent | null,
    examInfo,
    scheduleRecords,
    yearState,
    visibilityMode,
    inactivePeriods,
    roomSlotTutorRules,
    heldBackYears: heldBackYearsResult.byStudentId[studentId] ?? [],
    gradeHistory: gradeHistoryResult.byStudentId[studentId] ?? {},
  };
}

export type StudentLessonsBootstrapPayload = Awaited<ReturnType<typeof loadStudentLessonsBootstrap>>;
