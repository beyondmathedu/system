import { unstable_cache } from "next/cache";
import {
  SCHEDULE_CACHE_REVALIDATE_SEC,
  SCHEDULE_CACHE_TAG_AGGREGATES,
} from "@/lib/scheduleCacheTags";
import { fetchClassroomScheduleLabel } from "@/lib/classroomsRegistry";
import { formatStudentDisplayName } from "@/lib/studentDisplayName";
import {
  shouldHideScheduledLessonForInactivePeriod,
  type StudentInactivePeriod,
} from "@/lib/studentVisibility";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { fetchInactiveTutorFromByName, shouldBlankInactiveTutorForDate } from "@/lib/tutorVisibilityCore";
import {
  isScheduleAttendanceMarked,
  isTutorMonthAttendanceMarked,
} from "@/lib/lessonScheduleVersions";
import {
  isOnOrAfterLessonSystemStart,
  normalizeCalendarDateIso,
} from "@/lib/lessonSystemStart";
import {
  buildYearScheduleRowsForMonth,
  formatDateSlash,
  sortAggregatedRoomRows,
  weekdayCnParen,
  type YearLessonRecord,
  type YearLessonState,
} from "@/lib/yearScheduleCore";
import { scheduleRoomsMatch } from "@/lib/dayTimetableShared";
import { roomSlotScheduleKey, weekdayCnFromIsoDate } from "@/lib/roomSlotTutorRules";
import { PENDING_MAKEUP_TYPE_LABEL, rescheduleFromDates } from "@/lib/pendingMakeup";
import { monthsToLoadForScheduleRange } from "@/lib/roomScheduleMonths";
import { loadRoomSlotTutorRulesCached } from "@/lib/roomSlotTutorRules";
import { hasTutorNameCandidate } from "@/lib/tutorMonthCandidate";
import { hasRoomScheduleCandidate } from "@/lib/roomScheduleCandidate";
import { materializeTutorMonthPayRows } from "@/lib/tutorMonthlyPayroll";
import { getStudentGradeForDate } from "@/lib/studentGradeHistory";
import { loadStudentsGradeContext } from "@/lib/studentsGradeContext.server";
import {
  STUDENT_EXAM_SELECT_WITH_ID,
  formatVisibleExamContentsSummary,
  nearestUpcomingExamDate,
  studentExamInfoFromDbRow,
  type StudentExamDbRow,
} from "@/lib/studentExamInfo";
import { fetchRowsInChunks } from "@/lib/supabaseBatchIn";
import {
  loadScheduleStudentsForYear,
  loadYearScheduleData,
  normalizeLessonRecords,
  type ScheduleStudentRow,
} from "@/lib/yearScheduleData.server";

const PERF_LOG_ENABLED = process.env.ENABLE_PERF_LOGS === "1";

const EMPTY_EXAM_MAPS = {
  examDatesByStudentId: {} as Record<string, string>,
  examContentsByStudentId: {} as Record<string, string>,
};

async function loadVisibleExamMapsForStudents(
  studentIds: string[],
): Promise<{
  examDatesByStudentId: Record<string, string>;
  examContentsByStudentId: Record<string, string>;
}> {
  const examDatesByStudentId: Record<string, string> = {};
  const examContentsByStudentId: Record<string, string> = {};
  if (!studentIds.length) return { examDatesByStudentId, examContentsByStudentId };

  const supabase = getSupabaseAdmin();
  const primary = await fetchRowsInChunks({
    ids: studentIds,
    concurrency: 8,
    query: (chunk) =>
      supabase
        .from("student_exam_dates")
        .select(STUDENT_EXAM_SELECT_WITH_ID)
        .in("student_id", chunk),
  });

  let rows: Array<Record<string, unknown>> = (primary.data ?? []) as Array<Record<string, unknown>>;
  if (primary.error) {
    const mid = await fetchRowsInChunks({
      ids: studentIds,
      concurrency: 8,
      query: (chunk) =>
        supabase
          .from("student_exam_dates")
          .select("student_id, exam_date, exam_content")
          .in("student_id", chunk),
    });
    if (!mid.error) {
      rows = (mid.data ?? []) as Array<Record<string, unknown>>;
    } else {
      const fallback = await fetchRowsInChunks({
        ids: studentIds,
        concurrency: 8,
        query: (chunk) =>
          supabase.from("student_exam_dates").select("student_id, exam_date").in("student_id", chunk),
      });
      rows = (fallback.data ?? []) as Array<Record<string, unknown>>;
    }
  }

  for (const row of rows) {
    const sid = String(row.student_id ?? "").trim();
    if (!sid) continue;
    const info = studentExamInfoFromDbRow(row as StudentExamDbRow);
    examDatesByStudentId[sid] = nearestUpcomingExamDate(info);
    examContentsByStudentId[sid] = formatVisibleExamContentsSummary(info);
  }

  // Mark missing students so the client does not refetch.
  for (const id of studentIds) {
    if (!(id in examDatesByStudentId)) examDatesByStudentId[id] = "";
  }

  return { examDatesByStudentId, examContentsByStudentId };
}

export type RoomScheduleRow = {
  rowKey: string;
  studentId: string;
  studentName: string;
  grade: string;
  attendanceKey: string;
  scheduleRuleId?: string;
  attended: boolean;
  dateIso: string;
  dateDisplay: string;
  weekdayDisplay: string;
  time: string;
  room: string;
  tutor: string;
  note: string;
  school: string;
  textbookPublisher: string;
  /** 對應試算表「主頁 E2」；目前資料庫無獨立欄位，保留空白 */
  profileExtra: string;
  lessonType: string;
  sortTime: string;
};

function emptyState(): YearLessonState {
  return {
    attendance: {},
    hiddenDates: {},
    overrides: {},
    rescheduleEntries: [],
    extraEntries: [],
  };
}

function recordsFromBundleEntry(raw: unknown): YearLessonRecord[] {
  if (Array.isArray(raw)) return raw as YearLessonRecord[];
  return normalizeLessonRecords(raw);
}

function monthsToLoadForRange(startIso: string, endIso: string, fallbackMonth: number): number[] {
  return monthsToLoadForScheduleRange(startIso, endIso, fallbackMonth);
}

/** Uses shared year schedule cache; filters to room candidates in memory (no extra DB on cache hit). */
async function loadRoomScheduleBundleFromSharedCache(
  year: number,
  roomLabel: string,
): Promise<{ bundle: StudentsScheduleBundle | null; error: string | null; stats?: { active: number; stateLoads: number } }> {
  try {
    const [studentsCtx, yearSchedule] = await Promise.all([
      loadScheduleStudentsForYear(year),
      loadYearScheduleData(year),
    ]);

    const candidateIds = new Set<string>();
    for (const st of studentsCtx.activeStudents) {
      const records = yearSchedule.normalizedRecordsById[st.id] ?? [];
      const state = yearSchedule.stateById[st.id] ?? emptyState();
      if (hasRoomScheduleCandidate(records, state, roomLabel)) {
        candidateIds.add(st.id);
      }
    }

    const candidateStudents = studentsCtx.activeStudents.filter((s) => candidateIds.has(s.id));
    const recMap = new Map<string, unknown>();
    const stateMap = new Map<string, YearLessonState>();
    const candidateInactive = new Map<string, StudentInactivePeriod[]>();

    for (const sid of candidateIds) {
      recMap.set(sid, yearSchedule.normalizedRecordsById[sid] ?? []);
      stateMap.set(sid, yearSchedule.stateById[sid] ?? emptyState());
      const periods = studentsCtx.inactivePeriodsById.get(sid);
      if (periods?.length) candidateInactive.set(sid, periods);
    }

    return {
      bundle: {
        students: candidateStudents,
        recMap,
        stateMap,
        inactivePeriodsById: candidateInactive,
      },
      error: null,
      stats: { active: studentsCtx.activeStudents.length, stateLoads: candidateIds.size },
    };
  } catch (error) {
    return {
      bundle: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type StudentsScheduleBundle = {
  students: ScheduleStudentRow[];
  recMap: Map<string, unknown>;
  stateMap: Map<string, YearLessonState>;
  inactivePeriodsById: Map<string, StudentInactivePeriod[]>;
};

type SerializableScheduleBundle = {
  students: ScheduleStudentRow[];
  recEntries: Array<[string, unknown]>;
  stateEntries: Array<[string, YearLessonState]>;
  inactiveEntries: Array<[string, StudentInactivePeriod[]]>;
};

function serializeScheduleBundle(bundle: StudentsScheduleBundle): SerializableScheduleBundle {
  return {
    students: bundle.students,
    recEntries: [...bundle.recMap.entries()],
    stateEntries: [...bundle.stateMap.entries()],
    inactiveEntries: [...bundle.inactivePeriodsById.entries()],
  };
}

function deserializeScheduleBundle(serialized: SerializableScheduleBundle): StudentsScheduleBundle {
  return {
    students: serialized.students,
    recMap: new Map(serialized.recEntries),
    stateMap: new Map(serialized.stateEntries),
    inactivePeriodsById: new Map(serialized.inactiveEntries),
  };
}

async function loadStudentsScheduleBundleUncached(year: number): Promise<{
  bundle: StudentsScheduleBundle | null;
  error: string | null;
}> {
  try {
    const [studentsCtx, yearSchedule] = await Promise.all([
      loadScheduleStudentsForYear(year),
      loadYearScheduleData(year),
    ]);

    const recMap = new Map<string, unknown>();
    const stateMap = new Map<string, YearLessonState>();
    for (const st of studentsCtx.activeStudents) {
      recMap.set(st.id, yearSchedule.normalizedRecordsById[st.id] ?? []);
      stateMap.set(st.id, yearSchedule.stateById[st.id] ?? emptyState());
    }

    return {
      bundle: {
        students: studentsCtx.activeStudents,
        recMap,
        stateMap,
        inactivePeriodsById: studentsCtx.inactivePeriodsById,
      },
      error: null,
    };
  } catch (error) {
    return {
      bundle: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const loadStudentsScheduleBundleCached = unstable_cache(
  async (year: number): Promise<{ bundle: SerializableScheduleBundle | null; error: string | null }> => {
    const result = await loadStudentsScheduleBundleUncached(year);
    if (result.error || !result.bundle) {
      return { bundle: null, error: result.error };
    }
    return { bundle: serializeScheduleBundle(result.bundle), error: null };
  },
  ["students-schedule-bundle-v4"],
  // Heavy bundle (students + records + states). Keep longer TTL; tags will bust after edits.
  // Longer TTL: lesson saves still bust via SCHEDULE_CACHE_TAG_AGGREGATES.
  { revalidate: SCHEDULE_CACHE_REVALIDATE_SEC.aggregates, tags: [SCHEDULE_CACHE_TAG_AGGREGATES] },
);

async function loadStudentsScheduleBundle(year: number): Promise<{
  bundle: StudentsScheduleBundle | null;
  error: string | null;
}> {
  const cached = await loadStudentsScheduleBundleCached(year);
  if (cached.error) return { bundle: null, error: cached.error };
  if (!cached.bundle) {
    return {
      bundle: {
        students: [],
        recMap: new Map(),
        stateMap: new Map(),
        inactivePeriodsById: new Map(),
      },
      error: null,
    };
  }
  return { bundle: deserializeScheduleBundle(cached.bundle), error: null };
}

async function fetchRoomScheduleAggregateUncached(
  slug: string,
  year: number,
  month: number,
  options?: { startIso?: string; endIso?: string },
): Promise<RoomScheduleAggregateResult> {
  const perfStartedAt = PERF_LOG_ENABLED ? Date.now() : 0;
  const perfDbStartedAt = PERF_LOG_ENABLED ? Date.now() : 0;
  const roomLabel = await fetchClassroomScheduleLabel(slug);
  if (!roomLabel) {
    return { roomLabel: "", rows: [], loadError: null, yearStatesByStudentId: {}, ...EMPTY_EXAM_MAPS };
  }

  const { bundle, error, stats } = await loadRoomScheduleBundleFromSharedCache(year, roomLabel);
  const perfDbElapsedMs = PERF_LOG_ENABLED ? Date.now() - perfDbStartedAt : 0;
  if (error) {
    return { roomLabel, rows: [], loadError: error, yearStatesByStudentId: {}, ...EMPTY_EXAM_MAPS };
  }
  if (!bundle || bundle.students.length === 0) {
    return { roomLabel, rows: [], loadError: null, yearStatesByStudentId: {}, ...EMPTY_EXAM_MAPS };
  }

  const { students, recMap, stateMap, inactivePeriodsById } = bundle;
  const [roomSlotTutorRules, gradeContext] = await Promise.all([
    loadRoomSlotTutorRulesCached(),
    loadStudentsGradeContext(),
  ]);
  const heldBackYearsByStudentId = gradeContext.heldBackYearsByStudentId;
  const gradeHistoryByStudentId = gradeContext.gradeHistoryByStudentId;
  const gradeOnDate = (studentId: string, currentGrade: string, dateIso: string) =>
    getStudentGradeForDate({
      currentGrade,
      dateIso,
      historyByAcademicYear: gradeHistoryByStudentId[studentId],
      heldBackYears: heldBackYearsByStudentId[studentId],
    });
  const normalizedRecordsById = new Map<string, YearLessonRecord[]>();
  const roomCandidateStudents: ScheduleStudentRow[] = students;
  for (const st of students) {
    normalizedRecordsById.set(st.id, recordsFromBundleEntry(recMap.get(st.id)));
  }
  const startIso = options?.startIso?.trim() || "";
  const endIso = options?.endIso?.trim() || "";
  const rangeActive = Boolean(startIso && endIso);
  const monthsToLoad = rangeActive
    ? monthsToLoadForRange(startIso, endIso, month)
    : [month];
  const out: RoomScheduleRow[] = [];

  for (const st of roomCandidateStudents) {
    const records = normalizedRecordsById.get(st.id) ?? [];
    const state = stateMap.get(st.id) ?? emptyState();
    const monthRows = monthsToLoad.flatMap((m) =>
      buildYearScheduleRowsForMonth(records, state, year, m, { roomSlotTutorRules }),
    );
    const filtered = monthRows
      .filter(
        (r) =>
          r.lessonType !== "取消" &&
          r.lessonType !== PENDING_MAKEUP_TYPE_LABEL &&
          scheduleRoomsMatch(r.room, roomLabel),
      )
      .filter((r) => {
        const nd = normalizeCalendarDateIso(r.date);
        if (!nd || !isOnOrAfterLessonSystemStart(nd, year)) return false;
        if (!rangeActive) return Number(nd.slice(5, 7)) === month;
        const ns = normalizeCalendarDateIso(startIso) ?? startIso;
        const ne = normalizeCalendarDateIso(endIso) ?? endIso;
        return nd >= ns && nd <= ne;
      });
    const periods = inactivePeriodsById.get(st.id) ?? [];
    const visibilityFiltered = periods.length
      ? filtered.filter(
          (r) =>
            !shouldHideScheduledLessonForInactivePeriod({
              periods,
              dateIso: r.date,
              lessonType: r.lessonType,
            }),
        )
      : filtered;
    const name = formatStudentDisplayName(
      { id: st.id, name_zh: st.name_zh, name_en: st.name_en, nickname_en: st.nickname_en },
      "full",
    );

    for (const [idx, r] of visibilityFiltered.entries()) {
      out.push({
        rowKey: `${st.id}:${r.rowId}:${r.date}:${r.time}:${idx}`,
        studentId: st.id,
        studentName: name,
        grade: gradeOnDate(st.id, (st.grade ?? "").toString(), r.date),
        attendanceKey: r.attendanceKey,
        scheduleRuleId: r.scheduleRuleId,
        attended: isScheduleAttendanceMarked(state.attendance, {
          attendanceKey: r.attendanceKey,
          dateIso: r.date,
          lessonType: r.lessonType,
          scheduleRuleId: r.scheduleRuleId,
        }),
        dateIso: r.date,
        dateDisplay: formatDateSlash(r.date),
        weekdayDisplay: weekdayCnParen(r.date),
        time: r.time,
        room: r.room,
        tutor: r.tutorDisplay,
        note: r.noteDisplay,
        school: (st.school ?? "").toString(),
        textbookPublisher: (st.textbook_publisher ?? "").toString(),
        profileExtra: "",
        lessonType: r.lessonType,
        sortTime: r.sortTime,
      });
    }
  }

  const inactiveFromByName = await fetchInactiveTutorFromByName(getSupabaseAdmin());
  for (const r of out) {
    if (shouldBlankInactiveTutorForDate(inactiveFromByName, r.tutor, r.dateIso)) r.tutor = "";
  }

  const sortedRows = sortAggregatedRoomRows(out);
  if (PERF_LOG_ENABLED) {
    const elapsedMs = Date.now() - perfStartedAt;
    const computeMs = Math.max(0, elapsedMs - perfDbElapsedMs);
    console.info(
      `[perf] fetchRoomScheduleAggregate slug=${slug} room=${roomLabel} y=${year} m=${month} active=${stats?.active ?? students.length} stateLoads=${stats?.stateLoads ?? students.length} candidates=${roomCandidateStudents.length} rows=${sortedRows.length} dbMs=${perfDbElapsedMs} computeMs=${computeMs} elapsedMs=${elapsedMs}`,
    );
  }
  const yearStatesByStudentId: Record<string, YearLessonState> = {};
  for (const st of roomCandidateStudents) {
    yearStatesByStudentId[st.id] = stateMap.get(st.id) ?? emptyState();
  }

  const examStudentIds = Array.from(new Set(sortedRows.map((r) => r.studentId).filter(Boolean)));
  const examMaps = await loadVisibleExamMapsForStudents(examStudentIds);

  return {
    roomLabel,
    rows: sortedRows,
    loadError: null,
    yearStatesByStudentId,
    ...examMaps,
  };
}

export type RoomScheduleAggregateResult = {
  roomLabel: string;
  rows: RoomScheduleRow[];
  loadError: string | null;
  yearStatesByStudentId: Record<string, YearLessonState>;
  examDatesByStudentId: Record<string, string>;
  examContentsByStudentId: Record<string, string>;
};

/** Cached full-room expand (heavy); short TTL keeps edits near-real-time while cutting repeat DB load. */
export async function fetchRoomScheduleAggregate(
  slug: string,
  year: number,
  month: number,
  options?: { startIso?: string; endIso?: string },
): Promise<RoomScheduleAggregateResult> {
  const startIso = options?.startIso?.trim() ?? "";
  const endIso = options?.endIso?.trim() ?? "";
  const slugKey = slug.trim().toLowerCase();
  return unstable_cache(
    async () => fetchRoomScheduleAggregateUncached(slug, year, month, { startIso, endIso }),
    ["room-schedule-aggregate-v6", slugKey, String(year), String(month), startIso, endIso],
    // Heavy full-room expand; longer TTL + tag busting keeps UI snappy.
    { revalidate: SCHEDULE_CACHE_REVALIDATE_SEC.aggregates, tags: [SCHEDULE_CACHE_TAG_AGGREGATES] },
  )();
}

/** 導師月度上堂明細（與學生課表／房間課表同一套展開邏輯）；依課表上的導師顯示名稱比對 */
export type TutorMonthLessonRow = {
  rowKey: string;
  studentId: string;
  studentName: string;
  grade: string;
  dateIso: string;
  dateDisplay: string;
  weekdayDisplay: string;
  time: string;
  room: string;
  lessonType: string;
  note: string;
  attended: boolean;
  sortTime: string;
  /** Reschedule from-dates for stale-override detection in materializeTutorMonthPayRows. */
  _makeupFromDates?: ReadonlySet<string>;
  /** Slot overrides for stale-override detection in materializeTutorMonthPayRows. */
  _overrides?: Record<string, unknown>;
  /** Schedule rule id for stale-override detection in materializeTutorMonthPayRows. */
  _scheduleRuleId?: string;
  /** True when hidden by a student inactive/graduated visibility period (never guarantees). */
  _hiddenFromPeriods?: boolean;
  /**
   * Past/today room+time had this tutor scheduled, but every student in that slot was unticked.
   * Counts as 1× Single Student Rate with student count 0.
   */
  zeroAttendanceGuarantee?: boolean;
  /** Admin-added 0·Single guarantee (no room/student); still uses Single rate via zeroAttendanceGuarantee. */
  manualGuarantee?: boolean;
  /** DB id when {@link manualGuarantee} is true — used for delete. */
  manualGuaranteeId?: string;
};

async function fetchTutorMonthLessonRowsUncached(
  tutorDisplayNames: string[],
  year: number,
  month: number,
): Promise<{ rows: TutorMonthLessonRow[]; loadError: string | null }> {
  const perfStartedAt = PERF_LOG_ENABLED ? Date.now() : 0;
  const perfDbStartedAt = PERF_LOG_ENABLED ? Date.now() : 0;
  const nameSet = new Set(tutorDisplayNames.map((s) => s.trim()).filter(Boolean));
  if (nameSet.size === 0) {
    return { rows: [], loadError: null };
  }

  const { bundle, error } = await loadStudentsScheduleBundle(year);
  const perfDbElapsedMs = PERF_LOG_ENABLED ? Date.now() - perfDbStartedAt : 0;
  if (error) {
    return { rows: [], loadError: error };
  }
  if (!bundle || bundle.students.length === 0) {
    return { rows: [], loadError: null };
  }

  const { students, recMap, stateMap, inactivePeriodsById } = bundle;
  const [roomSlotTutorRules, gradeContext] = await Promise.all([
    loadRoomSlotTutorRulesCached(),
    loadStudentsGradeContext(),
  ]);
  const heldBackYearsByStudentId = gradeContext.heldBackYearsByStudentId;
  const gradeHistoryByStudentId = gradeContext.gradeHistoryByStudentId;
  const gradeOnDate = (studentId: string, currentGrade: string, dateIso: string) =>
    getStudentGradeForDate({
      currentGrade,
      dateIso,
      historyByAcademicYear: gradeHistoryByStudentId[studentId],
      heldBackYears: heldBackYearsByStudentId[studentId],
    });
  const candidates: TutorMonthLessonRow[] = [];
  const makeupFromDatesByStudentId = new Map<string, Set<string>>();
  const normalizedRecordsById = new Map<string, YearLessonRecord[]>();
  const hasTutorCandidateById = new Map<string, boolean>();
  for (const st of students) {
    const records = recordsFromBundleEntry(recMap.get(st.id));
    normalizedRecordsById.set(st.id, records);
    const state = stateMap.get(st.id) ?? emptyState();
    makeupFromDatesByStudentId.set(st.id, rescheduleFromDates(state.rescheduleEntries));
    hasTutorCandidateById.set(st.id, hasTutorNameCandidate(records, state, nameSet, roomSlotTutorRules));
  }

  for (const st of students) {
    const records = normalizedRecordsById.get(st.id) ?? [];
    const state = stateMap.get(st.id) ?? emptyState();
    if (!hasTutorCandidateById.get(st.id)) continue;
    const periods = inactivePeriodsById.get(st.id) ?? [];
    // Tutor 0·Single guarantee semantics:
    //   A lesson slot that the tutor was rostered for still counts as "the tutor
    //   turned up but had no student" when the rostered student was on leave
    //   (Pending makeup) or when the lesson was moved to a makeup slot.
    //
    //   We key off the reschedule entry (not `lessonType`) because the same leave
    //   event flips `Pending makeup` → `取消` once the makeup is scheduled; a
    //   `lessonType`-based filter would make the guarantee disappear at that point
    //   and silently rewrite historical payroll.
    //
    //   Students hidden by an inactive / graduated period still never guarantee.
    const makeupFromDates = rescheduleFromDates(state.rescheduleEntries);
    const filtered = buildYearScheduleRowsForMonth(records, state, year, month, {
      roomSlotTutorRules,
    }).filter((r) => r.lessonType !== "取消" || makeupFromDates.has(r.date));
    const studentName = formatStudentDisplayName(
      { id: st.id, name_zh: st.name_zh, name_en: st.name_en, nickname_en: st.nickname_en },
      "full",
    );

    for (const r of filtered) {
      const td = r.tutorDisplay.trim();
      // If schedule tutor is explicitly set to someone else, skip — even if a
      // room-slot rule would otherwise assign this slot to the target tutor.
      if (td && !nameSet.has(td)) continue;
      // If schedule tutor is empty, fall back to room-slot rules (already
      // filtered by hasTutorNameCandidate). If no room-slot match, skip.
      if (!td) {
        const weekday = weekdayCnFromIsoDate(r.date);
        const time = String(r.time ?? "").trim();
        const room = String(r.room ?? "").trim();
        const key = roomSlotScheduleKey({ weekday, time, room });
        const tutorSlots = new Set<string>();
        for (const rule of roomSlotTutorRules) {
          const tutorName = String(rule.tutor_name ?? "").trim();
          if (tutorName && nameSet.has(tutorName)) {
            tutorSlots.add(roomSlotScheduleKey(rule));
          }
        }
        if (!key || !tutorSlots.has(key)) continue;
      }
      const attended = isTutorMonthAttendanceMarked(state.attendance, {
        attendanceKey: r.attendanceKey,
        dateIso: r.date,
        lessonType: r.lessonType,
        scheduleRuleId: r.scheduleRuleId,
      });
      // Match Rooms visibility: hidden inactive/graduated lessons do not create
      // empty-slot Single guarantees. Attended ticks still count for pay.
      const hidden = shouldHideScheduledLessonForInactivePeriod({
        periods,
        dateIso: r.date,
        lessonType: r.lessonType,
      });
      if (hidden && !attended) continue;
      candidates.push({
        rowKey: `${st.id}:${r.rowId}`,
        studentId: st.id,
        studentName,
        grade: gradeOnDate(st.id, (st.grade ?? "").toString(), r.date),
        dateIso: r.date,
        dateDisplay: formatDateSlash(r.date),
        weekdayDisplay: weekdayCnParen(r.date),
        time: r.time,
        room: r.room,
        lessonType: r.lessonType,
        note: r.noteDisplay,
        attended,
        sortTime: r.sortTime,
        /** Reschedule from-dates for stale-override detection in materializeTutorMonthPayRows. */
        _makeupFromDates: makeupFromDatesByStudentId.get(st.id),
        _overrides: state.overrides ?? {},
        _hiddenFromPeriods: hidden,
        _scheduleRuleId: r.scheduleRuleId,
      });
    }
  }

  const todayIso = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const out = sortAggregatedRoomRows(
    materializeTutorMonthPayRows(candidates, todayIso, makeupFromDatesByStudentId),
  );
  if (PERF_LOG_ENABLED) {
    const elapsedMs = Date.now() - perfStartedAt;
    const computeMs = Math.max(0, elapsedMs - perfDbElapsedMs);
    console.info(
      `[perf] fetchTutorMonthLessonRows y=${year} m=${month} nameCount=${nameSet.size} students=${students.length} rows=${out.length} dbMs=${perfDbElapsedMs} computeMs=${computeMs} elapsedMs=${elapsedMs}`,
    );
  }
  return { rows: out, loadError: null };
}

export async function fetchTutorMonthLessonRows(
  tutorDisplayNames: string[],
  year: number,
  month: number,
): Promise<{ rows: TutorMonthLessonRow[]; loadError: string | null }> {
  const nameKey = [...new Set(tutorDisplayNames.map((s) => s.trim()).filter(Boolean))]
    .sort()
    .join("\0");
  if (!nameKey) return { rows: [], loadError: null };
  return unstable_cache(
    async () => fetchTutorMonthLessonRowsUncached(tutorDisplayNames, year, month),
    ["tutor-month-lessons-v11", nameKey, String(year), String(month)],
    { revalidate: SCHEDULE_CACHE_REVALIDATE_SEC.aggregates, tags: [SCHEDULE_CACHE_TAG_AGGREGATES] },
  )();
}
