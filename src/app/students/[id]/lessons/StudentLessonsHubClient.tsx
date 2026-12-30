"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { defaultDailyTimetablePath } from "@/lib/tutorRoomAccess";
import {
  deleteStudentInactivePeriod,
  loadStudentInactivePeriods,
  loadStudentVisibilityMode,
  saveStudentVisibilityMode,
  saveLessonYearMetrics,
  updateStudentInactivePeriodEndDate,
} from "@/lib/studentLessonStorage";
import { availableLessonYears } from "@/lib/lessonCalendar";
import type { StudentLessonsBootstrapPayload } from "@/lib/lessonDataServer";
import type { StudentLessonHubMetrics } from "@/lib/studentLessonHubMetrics";
import { formatStudentDisplayNameOrEmpty } from "@/lib/studentDisplayName";
import AppTopNav from "@/components/AppTopNav";
import type { AppTopNavViewer } from "@/lib/appTopNavViewer";
import ClientOnlyAfterMount from "@/components/ClientOnlyAfterMount";
import StudentTextbookSummary, {
  EMPTY_STUDENT_TEXTBOOK_FIELDS,
  textbookFieldsFromStudentRow,
} from "@/components/StudentTextbookSummary";
import ExamDateField from "./ExamDateField";
import type { LessonScheduleRecord } from "./LessonScheduleGrid";
import { formatGradeDisplay, normalizeGradeCode } from "@/lib/grade";
import { PRIMARY_GRADIENT } from "@/lib/appTheme";
import { getActiveScheduleVersionDate, normalizeScheduleWeekday } from "@/lib/lessonScheduleVersions";
import { revalidateScheduleCachesNow } from "@/lib/scheduleCacheClient";
import { normalizeStudentExamInfo } from "@/lib/studentExamInfo";
import {
  academicYearLabelZh,
  ensureCurrentYearHistoryFallback,
  getCurrentAcademicYear,
  getCurrentAyGradeMismatch,
  getCurrentStudentGrade,
  listGradeHistoryRows,
  setCurrentAcademicYearStatus,
  syncStudentsGradeToCurrentHistory,
  type GradeHistoryByAcademicYear,
  type GradeHistoryStatus,
} from "@/lib/studentGradeHistory";

const LessonScheduleGrid = dynamic(() => import("./LessonScheduleGrid"), {
  ssr: false,
  loading: () => <div className="h-48 animate-pulse rounded-xl bg-slate-100" aria-hidden />,
});

function dayAfterIso(iso: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return undefined;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function dedupeInactivePeriodRows<
  T extends { id?: number; start_date: string; end_date: string | null; note: string },
>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = `${row.start_date}|${row.end_date ?? ""}|${row.note ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

type StudentSummary = {
  id: string;
  nameZh: string;
  nameEn: string;
  nicknameEn: string;
  grade: string;
  school: string;
  textbookPublisher: string;
  takesM1: boolean;
  takesM2: boolean;
  m1TextbookPublisher: string;
  m2TextbookPublisher: string;
};

function mapBootstrapPeriods(
  periods: StudentLessonsBootstrapPayload["inactivePeriods"],
  studentId: string,
) {
  return dedupeInactivePeriodRows(
    (periods ?? []).map((p) => ({
      id: p.id,
      start_date: String(p.start_date ?? ""),
      end_date: p.end_date ?? null,
      note: String(p.note ?? ""),
      student_id: String(p.student_id ?? studentId),
    })),
  );
}

function summaryFromBootstrap(
  studentId: string,
  student: StudentLessonsBootstrapPayload["student"],
): StudentSummary {
  if (!student) {
    return {
      id: studentId,
      nameZh: "",
      nameEn: "",
      nicknameEn: "",
      grade: "",
      school: "",
      ...EMPTY_STUDENT_TEXTBOOK_FIELDS,
    };
  }
  return {
    id: student.id,
    nameZh: student.name_zh ?? "",
    nameEn: student.name_en ?? "",
    nicknameEn: student.nickname_en ?? "",
    grade: student.grade ?? "",
    school: student.school ?? "",
    ...textbookFieldsFromStudentRow(student),
  };
}

const WEEKDAY_LABEL: Record<string, string> = {
  一: "Mon",
  二: "Tue",
  三: "Wed",
  四: "Thu",
  五: "Fri",
  六: "Sat",
  日: "Sun",
};

function hkTodayIso() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const { y, m, d } = parts.reduce(
    (acc, part) => {
      if (part.type === "year") acc.y = part.value;
      if (part.type === "month") acc.m = part.value;
      if (part.type === "day") acc.d = part.value;
      return acc;
    },
    { y: String(new Date().getFullYear()), m: "01", d: "01" },
  );
  return `${y}-${m}-${d}`;
}

function currentSettingsFromRecords(records: LessonScheduleRecord[] | null) {
  const normalized = (records ?? []).map((r) => ({
    ...r,
    effectiveDate: r.effectiveDate ?? new Date(r.createdAt).toISOString().slice(0, 10),
    weekday: normalizeScheduleWeekday(r.weekday),
  }));
  const todayIso = hkTodayIso();
  const activeVersion = getActiveScheduleVersionDate(normalized, todayIso);
  if (!activeVersion) return [];
  const weekdayOrder = new Map([
    ["一", 1],
    ["二", 2],
    ["三", 3],
    ["四", 4],
    ["五", 5],
    ["六", 6],
    ["日", 7],
  ]);
  return normalized
    .filter((r) => r.effectiveDate === activeVersion)
    .sort((a, b) => {
      const wd = (weekdayOrder.get(a.weekday) ?? 99) - (weekdayOrder.get(b.weekday) ?? 99);
      if (wd !== 0) return wd;
      return String(a.time ?? "").localeCompare(String(b.time ?? ""), "en", { numeric: true });
    });
}

export default function StudentLessonsHubClient({
  studentId,
  hubYear,
  initialBootstrap,
  initialMetrics,
  initialReadOnly,
  navViewer = null,
}: {
  studentId: string;
  hubYear: number;
  initialBootstrap: StudentLessonsBootstrapPayload;
  initialMetrics: StudentLessonHubMetrics;
  initialReadOnly: boolean;
  navViewer?: AppTopNavViewer | null;
}) {
  const [studentSummary] = useState<StudentSummary>(() =>
    summaryFromBootstrap(studentId, initialBootstrap.student),
  );
  const [studentLoaded] = useState(true);
  const [studentNotFound] = useState(() => !initialBootstrap.student);
  const [upcomingUntickedCount] = useState(() => initialMetrics.makeupCount);
  const [currentMonthUntickedCount] = useState(() => initialMetrics.currentMonthUntickedCount);
  const [visibilityMode, setVisibilityMode] = useState<"active" | "inactive">(() =>
    String(initialBootstrap.visibilityMode.mode ?? "active").toLowerCase() === "inactive"
      ? "inactive"
      : "active",
  );
  const [visibilityEffectiveDate, setVisibilityEffectiveDate] = useState(
    () => initialBootstrap.visibilityMode.effective_date || new Date().toISOString().slice(0, 10),
  );
  const [visibilityReactivateDate, setVisibilityReactivateDate] = useState(
    () => initialBootstrap.visibilityMode.reactivate_date ?? "",
  );
  const [visibilityNote, setVisibilityNote] = useState("");
  const [visibilitySaving, setVisibilitySaving] = useState(false);
  const [inactiveHistoryOpen, setInactiveHistoryOpen] = useState(false);
  const [inactivePeriods, setInactivePeriods] = useState(() =>
    mapBootstrapPeriods(initialBootstrap.inactivePeriods, studentId),
  );
  const [returnDraftByPeriodId, setReturnDraftByPeriodId] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      mapBootstrapPeriods(initialBootstrap.inactivePeriods, studentId)
        .filter((p) => Number(p.id) > 0)
        .map((p) => [String(p.id), p.end_date ?? ""]),
    ),
  );
  const [returnSavingPeriodId, setReturnSavingPeriodId] = useState<number | null>(null);
  const [deletingPeriodId, setDeletingPeriodId] = useState<number | null>(null);
  const [returnEditError, setReturnEditError] = useState("");
  const [scheduleRecords, setScheduleRecords] = useState<LessonScheduleRecord[] | null>(
    () => (initialBootstrap.scheduleRecords as LessonScheduleRecord[]) ?? [],
  );
  const [isTutorReadOnly] = useState(initialReadOnly);
  const isStudentPortal = String(navViewer?.role ?? "").toLowerCase() === "student";
  const [examInfoInitial] = useState(() => normalizeStudentExamInfo(initialBootstrap.examInfo));
  const availableYears = useMemo(() => availableLessonYears(), []);
  const currentSettings = useMemo(() => currentSettingsFromRecords(scheduleRecords), [scheduleRecords]);
  const metricsSavedRef = useRef(false);
  const currentAcademicYear = useMemo(() => getCurrentAcademicYear(), []);
  const [gradeHistory, setGradeHistory] = useState<GradeHistoryByAcademicYear>(() =>
    ensureCurrentYearHistoryFallback({
      currentGrade: studentSummary.grade,
      historyByAcademicYear: initialBootstrap.gradeHistory ?? {},
      heldBackYears: initialBootstrap.heldBackYears ?? [],
    }),
  );
  const [academicStatusSaving, setAcademicStatusSaving] = useState(false);
  const [academicStatusError, setAcademicStatusError] = useState("");
  const currentAyRow = gradeHistory[currentAcademicYear];
  const currentAyStatus: GradeHistoryStatus = currentAyRow?.status ?? "normal";
  const currentAyGrade = currentAyRow?.grade || studentSummary.grade;
  /** Same effective grade Daily uses for today. */
  const effectiveGrade = useMemo(
    () =>
      getCurrentStudentGrade({
        studentGrade: studentSummary.grade,
        historyByAcademicYear: gradeHistory,
        heldBackYears: initialBootstrap.heldBackYears ?? [],
      }),
    [studentSummary.grade, gradeHistory, initialBootstrap.heldBackYears],
  );
  const historyRows = useMemo(() => listGradeHistoryRows(gradeHistory), [gradeHistory]);
  const [liveMismatch, setLiveMismatch] = useState(() =>
    getCurrentAyGradeMismatch({
      studentGrade: studentSummary.grade,
      historyByAcademicYear: initialBootstrap.gradeHistory ?? {},
    }),
  );
  useEffect(() => {
    setLiveMismatch(
      getCurrentAyGradeMismatch({
        studentGrade: studentSummary.grade,
        historyByAcademicYear: gradeHistory,
      }),
    );
  }, [studentSummary.grade, gradeHistory]);

  async function syncInfoGradeToHistory() {
    if (!studentId || isTutorReadOnly || isStudentPortal) return;
    const grade = normalizeGradeCode(studentSummary.grade);
    if (!grade) {
      setAcademicStatusError("Student Info 沒有有效年級。");
      return;
    }
    setAcademicStatusSaving(true);
    setAcademicStatusError("");
    const prev = gradeHistory;
    const keepRepeating = currentAyStatus === "repeating";
    setGradeHistory((map) => ({
      ...map,
      [currentAcademicYear]: {
        academicYear: currentAcademicYear,
        grade,
        status: keepRepeating ? "repeating" : "manual_adjustment",
        note: "synced from Student Info",
      },
    }));
    try {
      const res = await syncStudentsGradeToCurrentHistory({
        studentId,
        grade,
        status: keepRepeating ? "repeating" : "manual_adjustment",
      });
      if (!res.ok) {
        setGradeHistory(prev);
        setAcademicStatusError(res.error ?? "同步失敗");
        return;
      }
      await revalidateScheduleCachesNow();
      setLiveMismatch(null);
    } finally {
      setAcademicStatusSaving(false);
    }
  }

  async function saveAcademicRepeating(repeating: boolean) {
    if (!studentId || isTutorReadOnly || isStudentPortal) return;
    setAcademicStatusSaving(true);
    setAcademicStatusError("");
    // Prefer Student Info grade over stale history (e.g. after mistaken Sept promotion).
    const gradeToStore =
      normalizeGradeCode(studentSummary.grade) || normalizeGradeCode(currentAyGrade) || currentAyGrade;
    const prev = gradeHistory;
    const nextStatus: GradeHistoryStatus = repeating ? "repeating" : "normal";
    setGradeHistory((map) => ({
      ...map,
      [currentAcademicYear]: {
        academicYear: currentAcademicYear,
        grade: gradeToStore,
        status: nextStatus,
        note: repeating ? "repeating" : "",
      },
    }));
    try {
      const res = await setCurrentAcademicYearStatus({
        studentId,
        currentGrade: gradeToStore,
        grade: gradeToStore,
        repeating,
      });
      if (!res.ok) {
        setGradeHistory(prev);
        setAcademicStatusError(
          res.tableMissing
            ? "Grade History 表未建立：請在 Supabase 執行 supabase/supabase_student_grade_history.sql"
            : res.error ?? "儲存失敗",
        );
      } else {
        await revalidateScheduleCachesNow();
      }
    } finally {
      setAcademicStatusSaving(false);
    }
  }

  useEffect(() => {
    if (metricsSavedRef.current || !studentId || studentNotFound) return;
    metricsSavedRef.current = true;
    void saveLessonYearMetrics(
      studentId,
      hubYear,
      initialMetrics.makeupCount,
      initialMetrics.currentMonthUntickedCount,
    );
  }, [studentId, hubYear, studentNotFound, initialMetrics]);

  async function refreshInactivePeriodsAndMode() {
    if (!studentId) return;
    const [visibility, periods] = await Promise.all([
      loadStudentVisibilityMode(studentId),
      loadStudentInactivePeriods(studentId),
    ]);
    setVisibilityMode(visibility.mode);
    setVisibilityEffectiveDate(visibility.effective_date || new Date().toISOString().slice(0, 10));
    setVisibilityReactivateDate(visibility.reactivate_date ?? "");
    const mapped = dedupeInactivePeriodRows(
      (periods ?? []).map((p) => ({
        id: p.id,
        start_date: String(p.start_date ?? ""),
        end_date: p.end_date ?? null,
        note: String(p.note ?? ""),
        student_id: studentId,
      })),
    );
    setInactivePeriods(mapped);
    setReturnDraftByPeriodId(
      Object.fromEntries(
        mapped.filter((p) => Number(p.id) > 0).map((p) => [String(p.id), p.end_date ?? ""]),
      ),
    );
    setReturnEditError("");
  }

  async function saveHistoryReturnDate(period: {
    id?: number;
    start_date: string;
    end_date: string | null;
  }) {
    const id = Number(period.id);
    if (!Number.isFinite(id) || id <= 0) {
      setReturnEditError("This history row has no id and cannot be edited.");
      return;
    }
    const draft = (returnDraftByPeriodId[String(id)] ?? "").trim();
    if (draft && draft <= period.start_date) {
      setReturnEditError("Return must be after From (first day back at lessons).");
      return;
    }
    setReturnSavingPeriodId(id);
    setReturnEditError("");
    try {
      await updateStudentInactivePeriodEndDate({
        id,
        endDate: draft || null,
      });
      await refreshInactivePeriodsAndMode();
    } catch (err) {
      setReturnEditError(err instanceof Error ? err.message : "Failed to save return date.");
    } finally {
      setReturnSavingPeriodId(null);
    }
  }

  async function deleteHistoryPeriod(period: {
    id?: number;
    start_date: string;
    end_date: string | null;
  }) {
    const id = Number(period.id);
    if (!Number.isFinite(id) || id <= 0) {
      setReturnEditError("This history row has no id and cannot be deleted.");
      return;
    }
    const label = period.end_date
      ? `${period.start_date} → ${period.end_date}`
      : `${period.start_date} → open`;
    if (!window.confirm(`Delete this inactive history?\n${label}`)) return;
    setDeletingPeriodId(id);
    setReturnEditError("");
    try {
      await deleteStudentInactivePeriod({ id });
      await refreshInactivePeriodsAndMode();
    } catch (err) {
      setReturnEditError(err instanceof Error ? err.message : "Failed to delete inactive history.");
    } finally {
      setDeletingPeriodId(null);
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 py-10">
      <div className="mx-auto w-full max-w-[1500px] px-3 sm:px-5 lg:px-6">
        <AppTopNav
          highlight={isStudentPortal ? "students" : isTutorReadOnly ? "daily-timetable" : "students"}
          viewer={navViewer}
        />
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="px-6 py-5 text-white" style={{ backgroundImage: PRIMARY_GRADIENT }}>
            <div className="flex items-center gap-3">
              {!isStudentPortal ? (
                <Link
                  href={isTutorReadOnly ? defaultDailyTimetablePath() : "/students"}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/20 text-xl font-bold leading-none hover:bg-white/30"
                  aria-label={isTutorReadOnly ? "Back to daily timetable" : "Back to students list"}
                >
                  ←
                </Link>
              ) : null}
              <h1 className="text-2xl font-bold tracking-tight">Student Lesson Record</h1>
            </div>
            <p className="mt-1 text-sm text-blue-100">
              Student ID: {studentId || "—"} | Student:{" "}
              {formatStudentDisplayNameOrEmpty(
                {
                  id: studentSummary.id,
                  name_zh: studentSummary.nameZh,
                  name_en: studentSummary.nameEn,
                  nickname_en: studentSummary.nicknameEn,
                },
                "full",
                "—",
              )}
            </p>
          </div>

          {studentLoaded && studentNotFound && (
            <div className="mx-6 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Student record {studentId} was not found. You can still configure this page first, but we recommend adding the student in the Students page.
            </div>
          )}

          <div className="border-b border-slate-200 bg-slate-50 p-6">
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,5.5rem)_minmax(0,0.9fr)_minmax(0,4.5rem)_minmax(0,0.9fr)_minmax(16rem,2.2fr)]">
                <div>
                  <p className="text-xs font-semibold tracking-wider text-slate-500">Student ID</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">{studentId || "—"}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold tracking-wider text-slate-500">Student Name</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {formatStudentDisplayNameOrEmpty(
                      {
                        id: studentSummary.id,
                        name_zh: studentSummary.nameZh,
                        name_en: studentSummary.nameEn,
                        nickname_en: studentSummary.nicknameEn,
                      },
                      "full",
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold tracking-wider text-slate-500">Grade</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {formatGradeDisplay(effectiveGrade) || "—"}
                  </p>
                  {!isTutorReadOnly && !isStudentPortal && currentAyStatus === "repeating" ? (
                    <p className="mt-0.5 text-[10px] font-medium text-amber-800">
                      Repeating（{currentAcademicYear}）
                    </p>
                  ) : null}
                  {liveMismatch ? (
                    <p className="mt-0.5 text-[10px] font-semibold text-rose-700">
                      警示：Info 存檔 {formatGradeDisplay(liveMismatch.infoGrade)} ≠ History{" "}
                      {formatGradeDisplay(liveMismatch.historyGrade)}（頁面已跟 Daily／History）
                    </p>
                  ) : null}
                </div>
                <div>
                  <p className="text-xs font-semibold tracking-wider text-slate-500">School</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">{studentSummary.school || "—"}</p>
                </div>
                <StudentTextbookSummary
                  textbookPublisher={studentSummary.textbookPublisher}
                  takesM1={studentSummary.takesM1}
                  takesM2={studentSummary.takesM2}
                  m1TextbookPublisher={studentSummary.m1TextbookPublisher}
                  m2TextbookPublisher={studentSummary.m2TextbookPublisher}
                />
              </div>

              {!isTutorReadOnly ? (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-[auto_1fr] md:items-start">
                <div className="min-w-0 max-w-[22rem]">
                  <p className="text-xs font-semibold tracking-wider text-slate-500">Student Mode (Global Visibility)</p>
                  <ClientOnlyAfterMount
                    fallback={
                      <div className="mt-1 flex flex-wrap items-center gap-2" aria-hidden>
                        <div className="h-10 w-[7.5rem] animate-pulse rounded-md bg-slate-200" />
                        <div className="h-10 w-40 animate-pulse rounded-md bg-slate-200" />
                        <div className="h-10 w-24 animate-pulse rounded-md bg-slate-200" />
                      </div>
                    }
                  >
                    <div className="mt-1 flex flex-wrap items-end gap-2">
                      <select
                        value={visibilityMode}
                        onChange={(e) => {
                          const next = e.target.value === "inactive" ? "inactive" : "active";
                          setVisibilityMode(next);
                          if (next === "active") setVisibilityReactivateDate("");
                          if (next === "active") setVisibilityNote("");
                        }}
                        className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800"
                      >
                        <option value="active">Active</option>
                        <option value="inactive">Inactive</option>
                      </select>
                      <label className="inline-flex flex-col gap-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Inactive from</span>
                        <input
                          type="date"
                          value={visibilityEffectiveDate}
                          onChange={(e) => setVisibilityEffectiveDate(e.target.value)}
                          className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800"
                        />
                      </label>
                      {visibilityMode === "inactive" ? (
                        <label className="inline-flex flex-col gap-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Expected return (optional)</span>
                          <input
                            type="date"
                            value={visibilityReactivateDate}
                            onChange={(e) => setVisibilityReactivateDate(e.target.value)}
                            className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800"
                          />
                        </label>
                      ) : null}
                      {visibilityMode === "inactive" ? (
                        <label className="inline-flex flex-col gap-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Reason (optional)</span>
                          <input
                            type="text"
                            value={visibilityNote}
                            onChange={(e) => setVisibilityNote(e.target.value)}
                            placeholder="e.g. holiday / exam / family travel"
                            className="h-10 w-64 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800"
                          />
                        </label>
                      ) : null}
                      <button
                        type="button"
                        disabled={visibilitySaving || !visibilityEffectiveDate}
                        onClick={() => {
                          if (!studentId || !visibilityEffectiveDate) return;
                          setVisibilitySaving(true);
                          void (async () => {
                            try {
                              await saveStudentVisibilityMode({
                                studentId,
                                mode: visibilityMode,
                                effectiveDate: visibilityEffectiveDate,
                                reactivateDate:
                                  visibilityMode === "inactive" ? visibilityReactivateDate || null : null,
                                note: visibilityMode === "inactive" ? visibilityNote || null : null,
                              });
                              await refreshInactivePeriodsAndMode();
                            } finally {
                              setVisibilitySaving(false);
                            }
                          })();
                        }}
                        className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#1d76c2] px-3 text-sm font-bold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor" aria-hidden="true">
                          <path d="M3 4.5A1.5 1.5 0 014.5 3h8.44c.4 0 .78.16 1.06.44l2.06 2.06c.28.28.44.66.44 1.06V15.5A1.5 1.5 0 0115 17H4.5A1.5 1.5 0 013 15.5v-11zM5 5v3h7V5H5zm0 6.5A.5.5 0 015.5 11h9a.5.5 0 01.5.5v4a.5.5 0 01-.5.5h-9a.5.5 0 01-.5-.5v-4z" />
                        </svg>
                        <span suppressHydrationWarning>{visibilitySaving ? "Saving..." : "Save"}</span>
                      </button>
                    </div>
                  </ClientOnlyAfterMount>
                  <div className="mt-1 space-y-1 text-xs leading-5 text-slate-500">
                    <p>
                      Inactive from 該日起，學生會從 Room、Daily Timetable、學費表、及該年課表（Inactive
                      期間的課）隱藏。
                    </p>
                    <p>
                      Expected return 請填<strong>復課首日</strong>
                      （例：7–8 月停 → 填 2026-09-01，唔好填 8/31）；到時請改回 Active。
                    </p>
                  </div>
                  {inactivePeriods.length > 0 ? (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-3 text-left"
                        onClick={() => setInactiveHistoryOpen((v) => !v)}
                        aria-expanded={inactiveHistoryOpen}
                      >
                        <span className="text-xs font-semibold tracking-wider text-slate-500">Inactive history</span>
                        <svg
                          viewBox="0 0 20 20"
                          className={`h-4 w-4 flex-none text-slate-500 transition-transform ${
                            inactiveHistoryOpen ? "rotate-90" : "rotate-0"
                          }`}
                          fill="currentColor"
                          aria-hidden="true"
                        >
                          {/* Right-pointing triangle (rotate to point down when expanded) */}
                          <path d="M7.5 5.2a1 1 0 011.6-.8l7.1 4.9a1 1 0 010 1.6l-7.1 4.9a1 1 0 01-1.6-.8V5.2z" />
                        </svg>
                      </button>

                      {inactiveHistoryOpen ? (
                        <div className="mt-2 overflow-hidden rounded-md border border-slate-200">
                          <table className="w-full text-sm">
                            <thead className="bg-slate-50 text-xs font-bold text-slate-600">
                              <tr className="divide-x divide-slate-200">
                                <th className="px-3 py-2 text-left">From</th>
                                <th className="px-3 py-2 text-left">Return</th>
                                <th className="px-3 py-2 text-left">Note</th>
                                <th className="px-3 py-2 text-left"> </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {[...inactivePeriods]
                                .sort((a, b) => b.start_date.localeCompare(a.start_date))
                                .map((p) => {
                                  const periodId = Number(p.id);
                                  const canEdit = Number.isFinite(periodId) && periodId > 0;
                                  const draftKey = String(periodId);
                                  const draft = canEdit
                                    ? (returnDraftByPeriodId[draftKey] ?? p.end_date ?? "")
                                    : p.end_date ?? "";
                                  const hasReturn = Boolean(p.end_date);
                                  const dirty = canEdit && draft !== (p.end_date ?? "");
                                  const saving = returnSavingPeriodId === periodId;
                                  const deleting = deletingPeriodId === periodId;
                                  return (
                                    <tr
                                      key={p.id ?? `${p.start_date}-${p.end_date ?? "open"}-${p.note}`}
                                      className="divide-x divide-slate-100"
                                    >
                                      <td className="px-3 py-2 font-semibold text-slate-800">
                                        {p.start_date || "—"}
                                      </td>
                                      <td className="px-3 py-2 text-slate-700">
                                        {canEdit ? (
                                          <div className="flex flex-wrap items-center gap-2">
                                            <input
                                              type="date"
                                              value={draft}
                                              min={dayAfterIso(p.start_date) ?? undefined}
                                              onChange={(e) => {
                                                const next = e.target.value;
                                                setReturnDraftByPeriodId((prev) => ({
                                                  ...prev,
                                                  [draftKey]: next,
                                                }));
                                                setReturnEditError("");
                                              }}
                                              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800"
                                              aria-label={
                                                hasReturn
                                                  ? `Edit return date for inactive from ${p.start_date}`
                                                  : `Add return date for inactive from ${p.start_date}`
                                              }
                                            />
                                            <button
                                              type="button"
                                              disabled={saving || deleting || !dirty}
                                              onClick={() => void saveHistoryReturnDate(p)}
                                              className="rounded-md bg-[#1d76c2] px-2.5 py-1.5 text-xs font-bold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                                            >
                                              {saving ? "Saving…" : hasReturn ? "Save" : "Add"}
                                            </button>
                                          </div>
                                        ) : (
                                          p.end_date || "—"
                                        )}
                                      </td>
                                      <td className="px-3 py-2 text-slate-600">{p.note || ""}</td>
                                      <td className="px-3 py-2">
                                        {canEdit ? (
                                          <button
                                            type="button"
                                            disabled={saving || deleting}
                                            onClick={() => void deleteHistoryPeriod(p)}
                                            className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                                          >
                                            {deleting ? "Deleting…" : "Delete"}
                                          </button>
                                        ) : (
                                          <span className="text-xs text-slate-400">—</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                            </tbody>
                          </table>
                          {returnEditError ? (
                            <p className="border-t border-rose-100 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                              {returnEditError}
                            </p>
                          ) : null}
                          <p className="border-t border-slate-100 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                            Return = first day back at lessons. Clear the date and Save to mark as open-ended
                            (graduated). Delete removes the whole inactive period.
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <ExamDateField
                      studentId={studentId}
                      initialValue={examInfoInitial}
                      takesM1={studentSummary.takesM1}
                      takesM2={studentSummary.takesM2}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex whitespace-nowrap rounded-md bg-amber-100 px-3 py-2 text-sm font-bold text-amber-800">
                        Makeup Count {upcomingUntickedCount}
                      </span>
                      <span className="inline-flex rounded-md bg-sky-100 px-3 py-2 text-sm font-bold text-sky-800">
                        Unattended This Month {currentMonthUntickedCount}
                      </span>
                      <Link
                        href={`/student-progress/${encodeURIComponent(studentId)}`}
                        className="inline-flex items-center rounded-md bg-[#1d76c2] px-3 py-2 text-sm font-bold text-white transition hover:opacity-90"
                      >
                        Student Progress
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
              ) : isStudentPortal ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <ExamDateField
                      studentId={studentId}
                      initialValue={examInfoInitial}
                      takesM1={studentSummary.takesM1}
                      takesM2={studentSummary.takesM2}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex whitespace-nowrap rounded-md bg-amber-100 px-3 py-2 text-sm font-bold text-amber-800">
                        Makeup Count {upcomingUntickedCount}
                      </span>
                      <span className="inline-flex rounded-md bg-sky-100 px-3 py-2 text-sm font-bold text-sky-800">
                        Unattended This Month {currentMonthUntickedCount}
                      </span>
                      <Link
                        href={`/student-progress/${encodeURIComponent(studentId)}`}
                        className="inline-flex items-center rounded-md bg-[#1d76c2] px-3 py-2 text-sm font-bold text-white transition hover:opacity-90"
                      >
                        Student Progress
                      </Link>
                    </div>
                  </div>
                  {currentSettings.length > 0 ? (
                    <div className="max-w-xl rounded-xl border border-slate-200 bg-white p-4">
                      <p className="text-sm font-bold text-slate-900">Current Settings</p>
                      <div className="mt-3 space-y-2 text-sm text-slate-700">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-600">Weekly Lessons:</span>
                          <span className="font-bold text-slate-900">{currentSettings.length}</span>
                        </div>
                        {currentSettings.map((lesson, idx) => (
                          <div
                            key={`${lesson.id}-${lesson.effectiveDate ?? ""}-${idx}`}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                          >
                            <p className="text-xs font-bold text-slate-500">Lesson: {idx + 1}</p>
                            <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                              <span className="font-semibold text-slate-600">Day:</span>
                              <span className="font-bold text-slate-900">
                                {WEEKDAY_LABEL[lesson.weekday] ?? lesson.weekday}
                              </span>
                              <span className="font-semibold text-slate-600">Time:</span>
                              <span className="font-bold text-slate-900">{lesson.time || "—"}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex whitespace-nowrap rounded-md bg-amber-100 px-3 py-2 text-sm font-bold text-amber-800">
                    Makeup Count {upcomingUntickedCount}
                  </span>
                  <span className="inline-flex rounded-md bg-sky-100 px-3 py-2 text-sm font-bold text-sky-800">
                    Unattended This Month {currentMonthUntickedCount}
                  </span>
                  <Link
                    href={`/student-progress/${encodeURIComponent(studentId)}`}
                    className="inline-flex items-center rounded-md bg-[#1d76c2] px-3 py-2 text-sm font-bold text-white transition hover:opacity-90"
                  >
                    Student Progress
                  </Link>
                </div>
              )}

              <div>
                <p className="text-xs font-semibold tracking-wider text-slate-500">Year</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {availableYears.map((year) => (
                    <Link
                      key={year}
                      href={`/students/${studentId}/lessons/${year}`}
                      className="rounded-md bg-[#1d76c2] px-3 py-2 text-sm font-bold text-white transition hover:opacity-90"
                    >
                      {year}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {!isTutorReadOnly ? (
          <div className="p-6">
            <h2 className="mb-4 text-lg font-bold text-slate-900">Lesson Schedule Settings</h2>
            {scheduleRecords ? (
              <LessonScheduleGrid
                studentId={studentId}
                initialRecords={scheduleRecords}
                onRecordsChange={setScheduleRecords}
                viewYear={hubYear}
              />
            ) : (
              <div className="h-48 animate-pulse rounded-xl bg-slate-100" aria-hidden />
            )}
          </div>
          ) : null}

          {!isTutorReadOnly && !isStudentPortal ? (
            <div className="border-t border-slate-200 p-6">
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-3">
                <p className="text-xs font-semibold tracking-wider text-amber-900/80">Academic Status</p>
                {liveMismatch ? (
                  <div className="mt-2 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                    <p className="font-semibold">
                      警示解決咩：Info 存檔同 History 唔一致時，Daily／各頁已跟 History；按下面同步可令
                      Info 同 History 齊。
                    </p>
                    <p className="mt-1">
                      Student Info：{formatGradeDisplay(liveMismatch.infoGrade)} · History（
                      {liveMismatch.academicYear}）：{formatGradeDisplay(liveMismatch.historyGrade)}
                    </p>
                    <button
                      type="button"
                      disabled={academicStatusSaving}
                      onClick={() => void syncInfoGradeToHistory()}
                      className="mt-2 inline-flex items-center rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
                    >
                      以 Student Info 為準同步到 History
                    </button>
                  </div>
                ) : null}
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900/70">
                      Academic Year
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-amber-950">
                      {academicYearLabelZh(currentAcademicYear)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900/70">
                      Current Grade（同 Daily）
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-amber-950">
                      {formatGradeDisplay(effectiveGrade) || "—"}
                    </p>
                    <p className="mt-0.5 text-[10px] text-amber-900/70">
                      Student Info 存檔：{formatGradeDisplay(studentSummary.grade) || "—"}
                      {currentAyRow?.grade
                        ? ` · History：${formatGradeDisplay(currentAyRow.grade)}`
                        : ""}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900/70">
                      Status
                    </p>
                    <div className="mt-1 flex flex-wrap gap-3">
                      <label className="inline-flex items-center gap-1.5 text-sm text-amber-950">
                        <input
                          type="radio"
                          name="academic-status"
                          disabled={academicStatusSaving}
                          checked={currentAyStatus !== "repeating"}
                          onChange={() => void saveAcademicRepeating(false)}
                        />
                        Normal
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-sm text-amber-950">
                        <input
                          type="radio"
                          name="academic-status"
                          disabled={academicStatusSaving}
                          checked={currentAyStatus === "repeating"}
                          onChange={() => void saveAcademicRepeating(true)}
                        />
                        Repeating
                      </label>
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-xs text-amber-900/80">
                  各頁 Grade 顯示與 Daily 同一套規則（History 優先）。警示 = Info 存檔同 History
                  唔一致，要同步。升班預覽 = 9/1 前睇邊個會升／留班。Repeating = 本學年不升班。
                </p>
                {historyRows.length ? (
                  <div className="mt-3 overflow-x-auto rounded-md border border-amber-200/80 bg-white">
                    <p className="border-b border-amber-100 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-amber-900/70">
                      Grade History
                    </p>
                    <table className="min-w-full text-left text-xs">
                      <thead className="bg-amber-50/80 text-amber-900/80">
                        <tr>
                          <th className="px-3 py-1.5 font-semibold">Academic Year</th>
                          <th className="px-3 py-1.5 font-semibold">Grade</th>
                          <th className="px-3 py-1.5 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {historyRows.map((row) => (
                          <tr key={row.academicYear} className="border-t border-amber-100">
                            <td className="px-3 py-1.5 text-slate-800">{row.academicYear}</td>
                            <td className="px-3 py-1.5 text-slate-800">
                              {formatGradeDisplay(row.grade) || row.grade}
                            </td>
                            <td className="px-3 py-1.5 capitalize text-slate-700">{row.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {academicStatusError ? (
                  <p className="mt-2 text-xs font-medium text-rose-700">{academicStatusError}</p>
                ) : null}
                {academicStatusSaving ? (
                  <p className="mt-1 text-[10px] text-amber-900/70">儲存中…</p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// StatCard 已移除（当前 UI 改为学生摘要 + 年份分组列表）
