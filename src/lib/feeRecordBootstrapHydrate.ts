/**
 * Pure hydrate helper for /students-lesson-time-fee-record bootstrap payload.
 * Used by Server initial props and client month/year refetch.
 *
 * Month keys are "YYYY-MM" so a sheet year after the fee system start year
 * (e.g. 2027) can carry forward the prior-year months (2026-05 … 2026-12)
 * instead of silently dropping them.
 */

import { normalizeGradeCode } from "@/lib/grade";
import type { StudentFeeTierBundle } from "@/lib/studentFeeTierSettings";
import {
  FEE_OPENING_BALANCE_AS_OF_YEAR,
  readFeeOpeningBalancesFromLocal,
} from "@/lib/studentFeeOpeningBalanceCore";
import type { StudentLesson2026State } from "@/lib/studentLessonStorage";
import type { StudentInactivePeriod } from "@/lib/studentVisibility";
import type { GradeHistoryByStudentId } from "@/lib/studentGradeHistory";
import {
  feeSheetMonthKey,
  feeSheetStartMonthForYear,
  priorFeeSheetMonths,
} from "@/lib/feeSheetPeriods";

export type FeeRecordBootstrapStudentRow = {
  id: string;
  name_zh: string;
  name_en: string;
  nickname_en: string;
  grade: string;
  student_phone: string;
  created_at: string;
};

export type FeeRecordBootstrapApiBody = {
  ok?: boolean;
  students?: FeeRecordBootstrapStudentRow[];
  metricsRows?: Array<{ student_id?: string; remedial_count?: number | null }>;
  feeRows?: Array<{
    student_id: string;
    year: number;
    month: number;
    submitted_amount: number;
    submitted_lesson_count?: number | null;
    lesson_unit_price: number | null;
    fee_pricing_grade: string | null;
    remarks: string;
    makeup_remarks: string;
    balance_due_remarks: string;
  }>;
  recordsMap?: Record<string, unknown[]>;
  /** Year state keyed by calendar year → student id → state. */
  yearStatesByYearMap?: Record<string, Record<string, StudentLesson2026State>>;
  /** Legacy single-year view (sheet year). Kept for older callers. */
  yearStatesMap?: Record<string, StudentLesson2026State>;
  openingResult?: {
    balances: Record<string, number>;
    error?: string;
    tableMissing?: boolean;
  };
  heldBackYearsResult?: {
    byStudentId: Record<string, number[]>;
    error?: string;
    tableMissing?: boolean;
  };
  gradeHistoryResult?: {
    byStudentId: GradeHistoryByStudentId;
    error?: string;
    tableMissing?: boolean;
  };
  feeStartMonth?: number;
  endMonthForPricing?: number;
  visibilityByStudentId?: Record<string, { periods: StudentInactivePeriod[] }>;
  feeTierBundle?: StudentFeeTierBundle;
};

export type FeeRecordRecordState = {
  expected: number;
  submitted: number;
  submittedLessonCount: number | null;
  lessonUnitPrice: number;
  feePricingGrade: string;
  remarks: string;
  makeupRemarks: string;
  balanceDueRemarks: string;
  lValues: number[];
};

export function defaultFeeRecordState(lCount = 9): FeeRecordRecordState {
  return {
    expected: 0,
    submitted: 0,
    submittedLessonCount: null,
    lessonUnitPrice: 0,
    feePricingGrade: "",
    remarks: "",
    makeupRemarks: "",
    balanceDueRemarks: "",
    lValues: Array.from({ length: lCount }, () => 0),
  };
}

function emptyLessonYearState(): StudentLesson2026State {
  return {
    attendance: {},
    hiddenDates: {},
    overrides: {},
    rescheduleEntries: [],
    extraEntries: [],
  };
}

export type HydratedFeeRecordBootstrap = {
  students: FeeRecordBootstrapStudentRow[];
  visibilityByStudentId: Record<string, { periods: StudentInactivePeriod[] }>;
  remedialCountByStudentId: Record<string, number>;
  /** Paid amounts keyed by "YYYY-MM". */
  submittedByStudentMonth: Record<string, Partial<Record<string, number>>>;
  historicalMonthFeeByStudentId: Record<
    string,
    Partial<Record<string, { lessonUnitPrice: number; feePricingGrade: string }>>
  >;
  recordsByStudentId: Record<string, FeeRecordRecordState>;
  openingBalanceByStudentId: Record<string, number>;
  openingBalanceTableMissing: boolean;
  openingBalanceSaveMsg: string;
  heldBackYearsByStudentId: Record<string, number[]>;
  gradeHistoryByStudentId: GradeHistoryByStudentId;
  lessonRecordsByStudentId: Record<string, unknown[]>;
  /** Year state keyed by calendar year → student id → state. */
  lessonYearStateByYearMap: Record<string, Record<string, StudentLesson2026State>>;
  /** Sheet-year view of the year state (convenience for current-month math). */
  lessonYearStateByStudentId: Record<string, StudentLesson2026State>;
  feeTierBundle: StudentFeeTierBundle | null;
};

export function hydrateFeeRecordBootstrap(
  body: FeeRecordBootstrapApiBody,
  sheetYear: number,
  sheetMonth: number,
  options?: {
    mergeLocalOpeningBalances?: boolean;
    lCount?: number;
  },
): HydratedFeeRecordBootstrap {
  const mergeLocal = options?.mergeLocalOpeningBalances !== false;
  const lCount = options?.lCount ?? 9;
  const mapped = body.students ?? [];
  const visibilityByStudentId = body.visibilityByStudentId ?? {};
  const currentMonth = Number(sheetMonth);
  const feeRows = body.feeRows ?? [];
  const recordsMap = body.recordsMap ?? {};

  const recordsByStudentId: Record<string, FeeRecordRecordState> = {};
  for (const st of mapped) {
    recordsByStudentId[st.id] = defaultFeeRecordState(lCount);
  }

  const remedialCountByStudentId: Record<string, number> = {};
  for (const row of body.metricsRows ?? []) {
    remedialCountByStudentId[String(row.student_id ?? "")] = Number(row.remedial_count ?? 0) || 0;
  }

  const submittedByStudentMonth: Record<string, Partial<Record<string, number>>> = {};
  const historicalMonthFeeByStudentId: Record<
    string,
    Partial<Record<string, { lessonUnitPrice: number; feePricingGrade: string }>>
  > = {};

  // Prior months = fee system start → month before the sheet month (across years).
  const priorMonths = priorFeeSheetMonths(sheetYear, currentMonth);
  const priorMonthKeys = new Set(priorMonths.map((m) => feeSheetMonthKey(m.year, m.month)));

  for (const row of feeRows) {
    const mo = row.month;
    const yr = row.year;
    if (!mo || !yr) continue;
    const sid = row.student_id;
    if (!sid) continue;
    const key = feeSheetMonthKey(yr, mo);
    const monthStart = feeSheetStartMonthForYear(yr);
    if (mo < monthStart || mo > 12) continue;
    if (mo > currentMonth && yr === sheetYear) continue;
    if (yr > sheetYear) continue;

    if (!submittedByStudentMonth[sid]) submittedByStudentMonth[sid] = {};
    submittedByStudentMonth[sid][key] = Number(row.submitted_amount ?? 0) || 0;

    // Prior-month pricing locks (used to recompute earlier months' expected tuition).
    if (priorMonthKeys.has(key)) {
      if (!historicalMonthFeeByStudentId[sid]) historicalMonthFeeByStudentId[sid] = {};
      const rawG = String(row.fee_pricing_grade ?? "").trim();
      const c = normalizeGradeCode(rawG);
      historicalMonthFeeByStudentId[sid][key] = {
        lessonUnitPrice: Number(row.lesson_unit_price ?? 0) || 0,
        feePricingGrade: /^F[1-6]$/.test(c) ? c : "",
      };
    }
  }

  for (const r of feeRows) {
    if (r.month !== currentMonth || r.year !== sheetYear) continue;
    const id = r.student_id;
    if (!recordsByStudentId[id]) recordsByStudentId[id] = defaultFeeRecordState(lCount);
    recordsByStudentId[id] = {
      ...recordsByStudentId[id],
      submitted: Number(r.submitted_amount ?? 0) || 0,
      submittedLessonCount:
        r.submitted_lesson_count == null || Number.isNaN(Number(r.submitted_lesson_count))
          ? null
          : Number(r.submitted_lesson_count),
      lessonUnitPrice: Number(r.lesson_unit_price ?? 0) || 0,
      feePricingGrade: (() => {
        const raw = String(r.fee_pricing_grade ?? "").trim();
        const c = normalizeGradeCode(raw);
        return /^F[1-6]$/.test(c) ? c : "";
      })(),
      remarks: String(r.remarks ?? ""),
      makeupRemarks: String(r.makeup_remarks ?? ""),
      balanceDueRemarks: String(r.balance_due_remarks ?? ""),
    };
  }

  let openingBalanceByStudentId: Record<string, number> = {};
  let openingBalanceTableMissing = false;
  let openingBalanceSaveMsg = "";
  // The opening balance is the balance as of 2026/04 (fee system start), so it is
  // the base for every sheet year from 2026 onwards — including 2027+, otherwise
  // the legacy 2026/04 debt would vanish when switching to a later sheet year.
  if (sheetYear >= FEE_OPENING_BALANCE_AS_OF_YEAR) {
    const openingResult = body.openingResult ?? { balances: {} };
    const local = mergeLocal && typeof window !== "undefined" ? readFeeOpeningBalancesFromLocal() : {};
    // DB first, then local backup when cloud write failed or page reloaded before save finished.
    openingBalanceByStudentId = { ...openingResult.balances, ...local };
    openingBalanceTableMissing = Boolean(openingResult.tableMissing);
    if (openingResult.error) {
      openingBalanceSaveMsg = openingResult.tableMissing
        ? "期初結餘表未建立：請在 Supabase 執行 supabase/supabase_student_fee_opening_balances.sql（已暫存本機）"
        : `期初結餘讀取失敗：${openingResult.error}（已用本機備份）`;
    }
  }

  const heldBackYearsByStudentId: Record<string, number[]> = {
    ...(body.heldBackYearsResult?.byStudentId ?? {}),
  };
  const gradeHistoryByStudentId: GradeHistoryByStudentId = {
    ...(body.gradeHistoryResult?.byStudentId ?? {}),
  };

  const lessonRecordsByStudentId: Record<string, unknown[]> = {};
  for (const st of mapped) {
    const id = st.id;
    const rawCloudRecords = recordsMap[id];
    lessonRecordsByStudentId[id] = Array.isArray(rawCloudRecords) ? rawCloudRecords : [];
  }

  // Year states per calendar year (so prior-year months can be recomputed).
  const yearStatesByYearMap: Record<string, Record<string, StudentLesson2026State>> = {};
  for (const [yearStr, byId] of Object.entries(body.yearStatesByYearMap ?? {})) {
    yearStatesByYearMap[yearStr] = byId ?? {};
  }
  const lessonYearStateByYearMap: Record<string, Record<string, StudentLesson2026State>> = {};
  for (const st of mapped) {
    const id = st.id;
    for (const [yearStr, byId] of Object.entries(yearStatesByYearMap)) {
      if (!lessonYearStateByYearMap[yearStr]) lessonYearStateByYearMap[yearStr] = {};
      lessonYearStateByYearMap[yearStr][id] = byId[id] ?? emptyLessonYearState();
    }
  }
  const sheetYearStates = lessonYearStateByYearMap[String(sheetYear)] ?? {};
  const legacySheetYearStates = body.yearStatesMap ?? {};
  const lessonYearStateByStudentId: Record<string, StudentLesson2026State> = {};
  for (const st of mapped) {
    const id = st.id;
    lessonYearStateByStudentId[id] =
      sheetYearStates[id] ?? legacySheetYearStates[id] ?? emptyLessonYearState();
  }

  return {
    students: mapped,
    visibilityByStudentId,
    remedialCountByStudentId,
    submittedByStudentMonth,
    historicalMonthFeeByStudentId,
    recordsByStudentId,
    openingBalanceByStudentId,
    openingBalanceTableMissing,
    openingBalanceSaveMsg,
    heldBackYearsByStudentId,
    gradeHistoryByStudentId,
    lessonRecordsByStudentId,
    lessonYearStateByYearMap,
    lessonYearStateByStudentId,
    feeTierBundle: body.feeTierBundle ?? null,
  };
}
