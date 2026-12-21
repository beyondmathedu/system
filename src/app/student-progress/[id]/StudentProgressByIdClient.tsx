"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import StudentTextbookSummary from "@/components/StudentTextbookSummary";
import StudentExamInfoSummary from "@/components/StudentExamInfoSummary";
import AppTopNav from "@/components/AppTopNav";
import type { AppTopNavViewer } from "@/lib/appTopNavViewer";
import { supabase } from "@/lib/supabase";
import { loadExamInfo } from "@/lib/studentExamClient";
import { formatStudentDisplayNameOrEmpty } from "@/lib/studentDisplayName";
import { studentPortalHomePath } from "@/lib/studentPortalAccess";
import { normalizeStudentId } from "@/lib/studentId";
import { formatGradeDisplay } from "@/lib/grade";
import { getCurrentStudentGrade, loadGradeHistoryByStudentIds } from "@/lib/studentGradeHistory";
import { loadHeldBackYearsByStudentIds } from "@/lib/studentHeldBackYears";
import { PRIMARY_GRADIENT } from "@/lib/appTheme";
import {
  EMPTY_STUDENT_EXAM_INFO,
  listVisibleExamPapers,
  normalizeStudentExamInfo,
  type StudentExamInfo,
} from "@/lib/studentExamInfo";
import {
  buildProgressSheetColumns,
  textbookOptionsForProgressSheet,
  type ProgressSheetColumn,
} from "@/lib/studentProgressTextbookColumns";
import {
  CUT_OFF_SHEET,
  DEFAULT_YEAR_GRADE_THRESHOLDS,
  F6_BY_YEARS_SHEET,
  F6_SHEET,
  PU_SHEET,
  getHighlightedProgressSheetNames,
  isF6ByTopicsStyleSheet,
  parseCutOffThresholds,
  appendNextCutOffYear,
  parseGradeLevel,
  parseYear,
  syncF6ByYearsWithCutOff,
  trimCutOffSheet,
  type ProgressSheet,
} from "@/lib/studentProgressWorkbook";
import {
  coerceProgressSelectionMap,
  progressSelectionsEqual,
  type ProgressSelectionMap,
} from "@/lib/studentProgressSelections";
import {
  loadStudentProgressSelectionsClient,
  saveStudentProgressSelectionsClient,
} from "@/lib/studentProgressSelectionsClient";
import {
  PU_MIN_VISIBLE_ROWS,
  getPuEntryAt,
  patchPuEntryField,
  visiblePuEntryCount,
} from "@/lib/studentProgressPuNotes";
import {
  F6_MOCK_SET_OPTIONS,
  F6_MOCK_YEAR_OPTIONS,
  F6_SCHOOL_MOCK_SHEET,
  normalizeMockSetLabels,
  normalizeMockYearLabels,
} from "@/lib/studentProgressMockSets";

type StudentSummary = {
  id: string;
  nameZh: string;
  nameEn: string;
  nicknameEn: string;
  grade: string;
  school: string;
  textbookPublisher: string;
  mathLanguage: string;
  takesM1: boolean;
  takesM2: boolean;
  m1TextbookPublisher: string;
  m2TextbookPublisher: string;
};

export type StudentProgressInitialPayload = {
  studentSummary: StudentSummary;
  studentNotFound: boolean;
  examInfo: StudentExamInfo;
  sheets: ProgressSheet[];
  cutOffSheet: ProgressSheet | null;
  yearGradeThresholds?: Record<number, number[]>;
  progressSelections?: ProgressSelectionMap;
  progressSelectionsUpdatedAt?: string | null;
  progressSelectionsTableMissing?: boolean;
};

const PROGRESS_LEVEL_OPTIONS = ["Remedial", "Good", "Mastered"] as const;

const SELECTABLE_HEADERS = new Set([
  "basic concept",
  "chapter diagnosis",
  "exam type questions(mc)",
  "exam type questions(lq)",
  "road to dse(mc)",
  "road to dse(lq)",
  "a1",
  "a2",
  "b",
  "paper 2",
]);

/** Expanded mobile card for F1–F6: only these columns (plus their Date columns). */
const F1_TO_F6_DETAIL_HEADERS = new Set([
  "basic concept",
  "chapter diagnosis",
  "date",
  "exam type questions(mc)",
  "exam type questions(lq)",
  "remarks",
]);

type SheetColumn = ProgressSheetColumn;

function normalizeHeaderName(input: string): string {
  return input
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*\)\s*/g, ")")
    .trim();
}

function getSelectionStorageKey(studentId: string): string {
  return `student-progress-selection:${studentId}`;
}

function getLocalMigratedKey(studentId: string): string {
  return `student-progress-selection-migrated:${studentId}`;
}

type ProgressSaveStatus = "idle" | "saving" | "saved" | "error" | "table_missing";

const SELECTION_SAVE_DEBOUNCE_MS = 600;

function buildSelectionCellKey(sheetName: string, rowIndex: number, colIndex: number): string {
  return `${sheetName}::${rowIndex}::${colIndex}`;
}

function parseIntegerOrZero(value: string): number {
  const cleaned = value.replace(/[^\d]/g, "");
  if (!cleaned) return 0;
  const n = Number.parseInt(cleaned, 10);
  return Number.isFinite(n) ? n : 0;
}

function parseNumberOrZero(value: string): number {
  const cleaned = value.replace(/[^\d.]/g, "");
  if (!cleaned) return 0;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

const GRADE_LABELS = ["-", "2", "3", "4", "5", "5*", "5**"] as const;

/** F6 學校mock卷 Excel LOOKUP thresholds for Grade(Case 1) / Grade(Case 2). */
const MOCK_GRADE_CASE1_THRESHOLDS = [0, 49, 61, 68, 82, 87, 94] as const;
const MOCK_GRADE_CASE2_THRESHOLDS = [0, 36, 50, 61, 76, 81, 89] as const;

function findNormalColumn(columns: SheetColumn[], headerNames: string[]): SheetColumn | undefined {
  const wanted = new Set(headerNames.map((name) => normalizeHeaderName(name)));
  return columns.find((c) => c.kind === "normal" && wanted.has(normalizeHeaderName(c.header || "")));
}

function computePaperTotals(
  sheetName: string,
  row: string[],
  rowIndex: number,
  columns: SheetColumn[],
  progressSelections: ProgressSelectionMap,
): { paper1: number; paper2: number; percent: number } {
  const paper1Col = findNormalColumn(columns, ["paper 1"]);
  const paper2Col = findNormalColumn(columns, ["paper 2"]);
  const marksAfterPaper2Col = columns.find(
    (c) =>
      c.kind === "normal" &&
      c.colIndex > (paper2Col?.kind === "normal" ? paper2Col.colIndex : -1) &&
      normalizeHeaderName(c.header || "") === "marks",
  );

  const paper1MarksCols =
    paper1Col && paper1Col.kind === "normal"
      ? columns.filter(
          (c) =>
            c.kind === "normal" &&
            c.colIndex < paper1Col.colIndex &&
            normalizeHeaderName(c.header || "") === "marks",
        )
      : [];
  // 學校mock卷: Paper 1 = A1 + A2 + B when any part is filled; otherwise the manually typed Paper 1.
  let mockPartTotal: number | null = null;
  if (sheetName === F6_SCHOOL_MOCK_SHEET) {
    const partCols = (["a1", "a2", "b"] as const)
      .map((part) => findNormalColumn(columns, [part]))
      .filter((c): c is Extract<ProgressSheetColumn, { kind: "normal" }> => Boolean(c) && c!.kind === "normal");
    const partValue = (c: Extract<ProgressSheetColumn, { kind: "normal" }>) => {
      const key = buildSelectionCellKey(sheetName, rowIndex, c.colIndex);
      return String(progressSelections[key] ?? row[c.colIndex] ?? "").trim();
    };
    const hasAnyPart = partCols.some((c) => partValue(c) !== "");
    if (hasAnyPart) {
      mockPartTotal = partCols.reduce((sum, c) => sum + parseIntegerOrZero(partValue(c)), 0);
    } else if (paper1Col && paper1Col.kind === "normal") {
      const key = buildSelectionCellKey(sheetName, rowIndex, paper1Col.colIndex);
      mockPartTotal = parseIntegerOrZero(String(progressSelections[key] ?? row[paper1Col.colIndex] ?? ""));
    }
  }

  const paper1Total =
    mockPartTotal !== null
      ? mockPartTotal
      : paper1Col && paper1Col.kind === "normal"
        ? paper1MarksCols.length > 0
          ? paper1MarksCols.reduce((sum, c) => {
              if (c.kind !== "normal") return sum;
              const leftKey = buildSelectionCellKey(sheetName, rowIndex, c.colIndex);
              const leftRaw = progressSelections[leftKey] ?? row[c.colIndex] ?? "";
              return sum + parseIntegerOrZero(String(leftRaw));
            }, 0)
          : parseIntegerOrZero(
              String(
                progressSelections[buildSelectionCellKey(sheetName, rowIndex, paper1Col.colIndex)] ??
                  row[paper1Col.colIndex] ??
                  "",
              ),
            )
        : 0;

  // Prefer a Marks column after Paper 2 (F6 By Years); else Paper 2 itself is the mark (學校mock卷).
  const paper2MarksColIndex =
    marksAfterPaper2Col && marksAfterPaper2Col.kind === "normal"
      ? marksAfterPaper2Col.colIndex
      : paper2Col && paper2Col.kind === "normal"
        ? paper2Col.colIndex
        : -1;
  const paper2Key =
    paper2MarksColIndex >= 0 ? buildSelectionCellKey(sheetName, rowIndex, paper2MarksColIndex) : "";
  const paper2Raw =
    paper2MarksColIndex >= 0 ? progressSelections[paper2Key] ?? row[paper2MarksColIndex] ?? "" : "";
  const paper2Marks = parseNumberOrZero(String(paper2Raw));

  return {
    paper1: paper1Total,
    paper2: paper2Marks,
    percent: (paper1Total / 105) * 65 + (paper2Marks / 45) * 35,
  };
}

function computeRowPercent(
  sheetName: string,
  row: string[],
  rowIndex: number,
  columns: SheetColumn[],
  progressSelections: ProgressSelectionMap,
): number {
  return computePaperTotals(sheetName, row, rowIndex, columns, progressSelections).percent;
}

function lookupGradeFromThresholdList(percent: number, thresholds: readonly number[]): string {
  let idx = 0;
  for (let i = 0; i < thresholds.length; i += 1) {
    if (percent >= thresholds[i]) idx = i;
  }
  return GRADE_LABELS[idx] ?? "-";
}

function lookupGradeByThresholds(
  year: number | null,
  percent: number,
  yearGradeThresholds: Record<number, number[]>,
): string {
  if (!year) return "-";
  const thresholds = yearGradeThresholds[year];
  if (!thresholds) return "-";
  return lookupGradeFromThresholdList(percent, thresholds);
}

function loadCutOffOverride(): ProgressSheet | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CUT_OFF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const headers = Array.isArray((parsed as ProgressSheet).headers)
      ? (parsed as ProgressSheet).headers.map((h) => String(h ?? ""))
      : null;
    const rows = Array.isArray((parsed as ProgressSheet).rows)
      ? (parsed as ProgressSheet).rows.map((row) =>
          Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : [],
        )
      : null;
    if (!headers?.length || !rows) return null;
    return { name: CUT_OFF_SHEET, headers, rows };
  } catch {
    return null;
  }
}

function saveCutOffOverride(sheet: ProgressSheet) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CUT_OFF_STORAGE_KEY, JSON.stringify(sheet));
}

type CutOffDisplayModel = {
  levelHeaders: string[];
  yearRows: string[][];
};

function buildCutOffDisplayModel(sheet: ProgressSheet): CutOffDisplayModel {
  const levelHeaders = [sheet.headers[0] || "Level 等級", ...sheet.rows.map((row) => String(row[0] ?? "").trim())];
  const yearRows: string[][] = [];
  for (let yearCol = 1; yearCol < sheet.headers.length; yearCol += 1) {
    yearRows.push([sheet.headers[yearCol] ?? "", ...sheet.rows.map((row) => row[yearCol] ?? "")]);
  }
  return { levelHeaders, yearRows };
}

function applyCutOffDisplayCellUpdate(
  sheet: ProgressSheet,
  displayRowIndex: number,
  displayColIndex: number,
  value: string,
): ProgressSheet {
  const yearCol = displayRowIndex + 1;
  if (displayColIndex === 0) {
    const headers = sheet.headers.map((cell, index) => (index === yearCol ? value : cell));
    return { ...sheet, headers };
  }
  const levelRowIndex = displayColIndex - 1;
  const rows = sheet.rows.map((row, rowIndex) => {
    if (rowIndex !== levelRowIndex) return row;
    const next = [...row];
    while (next.length <= yearCol) next.push("");
    next[yearCol] = value;
    return next;
  });
  return { ...sheet, rows };
}

function normalizeDateForInput(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const slashMatch = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const dd = slashMatch[1].padStart(2, "0");
    const mm = slashMatch[2].padStart(2, "0");
    const yyyy = slashMatch[3];
    return `${yyyy}-${mm}-${dd}`;
  }
  return "";
}

function getProgressLevelKey(value: string): "remedial" | "good" | "mastered" | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "remedial") return "remedial";
  if (normalized === "good") return "good";
  if (normalized === "mastered") return "mastered";
  return null;
}

const PROGRESS_LEVEL_COLORS = {
  remedial: { bg: "bg-red-600", border: "border-red-700", soft: "bg-red-600/90" },
  good: { bg: "bg-[#ff6a00]", border: "border-[#e05e00]", soft: "bg-[#ff6a00]/90" },
  mastered: { bg: "bg-[#1d76c2]", border: "border-[#1866a8]", soft: "bg-[#1d76c2]/90" },
} as const;

function getProgressLevelSelectClass(value: string): string {
  const key = getProgressLevelKey(value);
  if (!key) return "border-slate-300 bg-white text-slate-800";
  const colors = PROGRESS_LEVEL_COLORS[key];
  return `${colors.border} ${colors.bg} text-white`;
}

function getProgressLevelRowClass(levelValue: string): string {
  const key = getProgressLevelKey(levelValue);
  return key ? PROGRESS_LEVEL_COLORS[key].soft : "";
}

function getProgressLevelStickyBgClass(levelValue: string): string {
  const key = getProgressLevelKey(levelValue);
  return key ? PROGRESS_LEVEL_COLORS[key].soft : "bg-white";
}

function getProgressLevelCellClass(levelValue: string): string {
  const key = getProgressLevelKey(levelValue);
  if (key === "remedial" || key === "good" || key === "mastered") {
    return "font-semibold text-white";
  }
  return "text-slate-700";
}

function getProgressLevelLegendPillClass(key: string): string {
  if (key === "remedial") return `${PROGRESS_LEVEL_COLORS.remedial.bg} text-white`;
  if (key === "good") return `${PROGRESS_LEVEL_COLORS.good.bg} text-white`;
  if (key === "mastered") return `${PROGRESS_LEVEL_COLORS.mastered.bg} text-white`;
  return "bg-slate-200 text-slate-700";
}

const LEGEND_ORDER = ["remedial", "good", "mastered"] as const;

type LegendEntry = {
  label: string;
  description: string;
  key: (typeof LEGEND_ORDER)[number];
};

function extractLegendEntries(rows: string[][]): LegendEntry[] {
  const entries: LegendEntry[] = [];
  for (const row of rows) {
    const key = getProgressLevelKey(row[0] || "");
    if (!key) continue;
    entries.push({
      label: (row[0] || "").trim(),
      description: (row[1] || "").trim(),
      key,
    });
  }
  return entries.sort((a, b) => LEGEND_ORDER.indexOf(a.key) - LEGEND_ORDER.indexOf(b.key));
}

function isLegendDataRow(row: string[]): boolean {
  return getProgressLevelKey(row[0] || "") !== null;
}

/** Grade shown by a progress tab (the page's form), not the student's own grade. */
function progressSheetGradeLabel(sheetName: string): string {
  if (/^F[1-6]$/.test(sheetName)) return `F.${sheetName[1]}`;
  if (sheetName.startsWith("F6")) return "F.6";
  if (sheetName === "M1" || sheetName === "M2") return sheetName;
  return "";
}

function getPercentInputClass(): string {
  return "border-slate-300 bg-slate-100 text-slate-700";
}

const CUT_OFF_STORAGE_KEY = "beyondmath-student-progress-cutoff";
const CUT_OFF_YEAR_CELL_PAD = "px-2 py-2";
const CUT_OFF_YEAR_INPUT_CLASS =
  "min-w-[114px] max-w-[114px] rounded-md border border-slate-300 bg-white px-[0.45rem] py-1 text-sm text-slate-800";
const CUT_OFF_YEAR_HEADER_INPUT_CLASS =
  "min-w-[114px] max-w-[114px] rounded-md border border-slate-300 bg-white px-[0.45rem] py-1 text-sm font-semibold text-slate-800";
const CUT_OFF_TABLE_BODY_SCROLL_CLASS =
  "min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable_both-edges] [&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar]:w-3 [&::-webkit-scrollbar-track]:bg-slate-100 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300 hover:[&::-webkit-scrollbar-thumb]:bg-slate-400";

const F6_YEARS_FROZEN_COL0_CLASS = "min-w-[4.5rem] max-w-[4.5rem]";

type F6TopicColorKey = "lq-a1" | "lq-a2" | "lq-b" | "lq-a2-b";

function normalizeTopicText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s,，、.()（）&]/g, "")
    .trim();
}

const F6_TOPIC_COLOR_BY_TEXT: Record<string, F6TopicColorKey> = {
  // LQ A1 — pink
  [normalizeTopicText("Factorization,Basic Equation Solving")]: "lq-a1",
  [normalizeTopicText("Percentage")]: "lq-a1",
  [normalizeTopicText("Rate and Ratio")]: "lq-a1",
  [normalizeTopicText("Number System, Complex Number, Appro.& Error")]: "lq-a1",
  [normalizeTopicText("Inequality")]: "lq-a1",
  [normalizeTopicText("因式分解，基本解方程")]: "lq-a1",
  [normalizeTopicText("百分比")]: "lq-a1",
  [normalizeTopicText("率與比")]: "lq-a1",
  [normalizeTopicText("數系進制,複數,估算與誤差")]: "lq-a1",
  [normalizeTopicText("不等式")]: "lq-a1",
  // LQ A2 — yellow
  [normalizeTopicText("Mensuration")]: "lq-a2",
  [normalizeTopicText("Variations")]: "lq-a2",
  [normalizeTopicText("More about Polynomials")]: "lq-a2",
  [normalizeTopicText("Properties of Circle")]: "lq-a2",
  [normalizeTopicText("Statistics")]: "lq-a2",
  [normalizeTopicText("Geometry")]: "lq-a2",
  [normalizeTopicText("求積法")]: "lq-a2",
  [normalizeTopicText("變分")]: "lq-a2",
  [normalizeTopicText("續多項式")]: "lq-a2",
  [normalizeTopicText("圓的性質")]: "lq-a2",
  [normalizeTopicText("統計學")]: "lq-a2",
  [normalizeTopicText("幾何")]: "lq-a2",
  // LQ B — green
  [normalizeTopicText("Exponendral and Logarithmise")]: "lq-b",
  [normalizeTopicText("Permutation, Combination, Probability")]: "lq-b",
  [normalizeTopicText("Quadratic Equations")]: "lq-b",
  [normalizeTopicText("Graphs of Functions")]: "lq-b",
  [normalizeTopicText("Linear Programming")]: "lq-b",
  [normalizeTopicText("Arithmetic,Geometric Sequence")]: "lq-b",
  [normalizeTopicText("3D Trigonometry")]: "lq-b",
  [normalizeTopicText("Trigonometry")]: "lq-b",
  [normalizeTopicText("指數及對數函數")]: "lq-b",
  [normalizeTopicText("排列，組合，概率")]: "lq-b",
  [normalizeTopicText("一元二次方程")]: "lq-b",
  [normalizeTopicText("函數圖像")]: "lq-b",
  [normalizeTopicText("線性規劃")]: "lq-b",
  [normalizeTopicText("等差/等比序列")]: "lq-b",
  [normalizeTopicText("3D 三角學")]: "lq-b",
  [normalizeTopicText("三角學")]: "lq-b",
  // LQ A2 B — purple
  [normalizeTopicText("Coordinate Geometry")]: "lq-a2-b",
  [normalizeTopicText("(Equation Straight Line)")]: "lq-a2-b",
  [normalizeTopicText("座標幾何")]: "lq-a2-b",
  [normalizeTopicText("(直線方程)")]: "lq-a2-b",
};

function getF6TopicColorKey(row: string[], columns: SheetColumn[]): F6TopicColorKey | null {
  const textCol = columns.find((c) => c.kind === "textbookCombined");
  if (!textCol || textCol.kind !== "textbookCombined") return null;
  const en = normalizeTopicText(row[textCol.colIndexEn] || "");
  const zh = normalizeTopicText(row[textCol.colIndexZh] || "");
  return F6_TOPIC_COLOR_BY_TEXT[en] ?? F6_TOPIC_COLOR_BY_TEXT[zh] ?? null;
}

function getF6TextbookCellClass(key: F6TopicColorKey): string {
  if (key === "lq-a1") return "bg-[#f4b5b5] text-slate-900";
  if (key === "lq-a2") return "bg-[#ffff00] text-slate-900";
  if (key === "lq-b") return "bg-[#92d050] text-slate-900";
  return "bg-[#b4a7d6] text-slate-900";
}

const F6_LQ_LABELS: Record<F6TopicColorKey, string> = {
  "lq-a1": "LQ A1",
  "lq-a2": "LQ A2",
  "lq-b": "LQ B",
  "lq-a2-b": "LQ A2 B",
};

type F6Col0Display = {
  primary: string;
  secondary: string | null;
  lqKey: F6TopicColorKey | null;
};

function getF6Col0Label(
  rowIndex: number,
  row: string[],
  rows: string[][],
  columns: SheetColumn[],
): F6Col0Display {
  const col0 = (row[0] || "").trim();
  const category = getF6TopicColorKey(row, columns);

  if (col0 === "F.6") {
    if (category === "lq-a1") {
      return { primary: "F.6", secondary: F6_LQ_LABELS["lq-a1"], lqKey: "lq-a1" };
    }
    return { primary: "F.6", secondary: null, lqKey: null };
  }

  if (!category) return { primary: col0 || " ", secondary: null, lqKey: null };

  const prevRow = rowIndex > 0 ? rows[rowIndex - 1] : null;
  const prevCategory =
    prevRow && !isLegendDataRow(prevRow) ? getF6TopicColorKey(prevRow, columns) : null;
  if (category !== prevCategory) {
    return { primary: F6_LQ_LABELS[category], secondary: null, lqKey: category };
  }
  return { primary: " ", secondary: null, lqKey: null };
}

function isF6ByYearsSheet(sheetName: string): boolean {
  return sheetName === F6_BY_YEARS_SHEET;
}

function isF6ByYearsFrozenCol0(sheetName: string, colIndex: number): boolean {
  return isF6ByYearsSheet(sheetName) && colIndex === 0;
}

function isF6ByYearsFrozenDse(sheetName: string, headerName: string): boolean {
  return isF6ByYearsSheet(sheetName) && headerName === "dse";
}

export default function StudentProgressByIdClient({
  navViewer = null,
  readOnly = false,
  initial = null,
}: {
  navViewer?: AppTopNavViewer | null;
  readOnly?: boolean;
  initial?: StudentProgressInitialPayload | null;
}) {
  const params = useParams<{ id: string }>();
  const studentId = normalizeStudentId(String(params?.id || ""));
  const viewerRole = String(navViewer?.role ?? "").toLowerCase();
  const isStudentViewer = viewerRole === "student";
  const isTutorViewerRole = viewerRole === "tutor";
  const canEditCutOff = !readOnly && viewerRole === "admin";
  const canEditPu = !readOnly && viewerRole === "admin";
  const canEditMockSets = !readOnly && viewerRole === "admin";
  const backHref = isStudentViewer
    ? studentPortalHomePath(studentId)
    : `/students/${encodeURIComponent(studentId)}/lessons`;
  const backAriaLabel = isStudentViewer ? "Back to my lessons" : "Back to student lesson record";
  const [studentSummary, setStudentSummary] = useState<StudentSummary>(
    () =>
      initial?.studentSummary ?? {
        id: studentId,
        nameZh: "",
        nameEn: "",
        nicknameEn: "",
        grade: "",
        school: "",
        textbookPublisher: "",
        mathLanguage: "English",
        takesM1: false,
        takesM2: false,
        m1TextbookPublisher: "",
        m2TextbookPublisher: "",
      },
  );
  const [examInfo, setExamInfo] = useState<StudentExamInfo>(() =>
    normalizeStudentExamInfo(initial?.examInfo ?? EMPTY_STUDENT_EXAM_INFO),
  );
  const showExamInfo =
    listVisibleExamPapers(examInfo, {
      takesM1: studentSummary.takesM1,
      takesM2: studentSummary.takesM2,
    }).length > 0;
  const [studentLoaded, setStudentLoaded] = useState(() => Boolean(initial));
  const [studentNotFound, setStudentNotFound] = useState(() => Boolean(initial?.studentNotFound));
  const [progressSheets, setProgressSheets] = useState<ProgressSheet[]>(() => initial?.sheets ?? []);
  const [progressLoading, setProgressLoading] = useState(
    () => Boolean(initial && parseGradeLevel(initial.studentSummary.grade) && !(initial.sheets?.length)),
  );
  const [progressError, setProgressError] = useState("");
  const [progressSelections, setProgressSelections] = useState<ProgressSelectionMap>(() =>
    coerceProgressSelectionMap(initial?.progressSelections),
  );
  const [selectionSaveStatus, setSelectionSaveStatus] = useState<ProgressSaveStatus>(() => {
    if (initial?.progressSelectionsUpdatedAt) return "saved";
    if (initial?.progressSelections && Object.keys(initial.progressSelections).length > 0) {
      return "saved";
    }
    return "idle";
  });
  const [selectionsUpdatedAt, setSelectionsUpdatedAt] = useState<string | null>(
    () => initial?.progressSelectionsUpdatedAt ?? null,
  );
  const [selectionSaveError, setSelectionSaveError] = useState("");
  const lastSavedSelectionsRef = useRef<ProgressSelectionMap>(
    coerceProgressSelectionMap(initial?.progressSelections),
  );
  const skipNextSelectionSaveRef = useRef(true);
  const [yearGradeThresholds, setYearGradeThresholds] = useState<Record<number, number[]>>(
    () => initial?.yearGradeThresholds ?? DEFAULT_YEAR_GRADE_THRESHOLDS,
  );
  const [cutOffSheet, setCutOffSheet] = useState<ProgressSheet | null>(() => initial?.cutOffSheet ?? null);
  const [activeSheetName, setActiveSheetName] = useState("");
  const [puRowFloor, setPuRowFloor] = useState(PU_MIN_VISIBLE_ROWS);
  const [mockSetOptions, setMockSetOptions] = useState<string[]>(() => [...F6_MOCK_SET_OPTIONS]);
  const [mockYearOptions, setMockYearOptions] = useState<string[]>(() => [...F6_MOCK_YEAR_OPTIONS]);
  const [mockCatalogEditor, setMockCatalogEditor] = useState<"set" | "year" | null>(null);
  const [mockSetDraft, setMockSetDraft] = useState<string[]>([]);
  const [mockSetSaveError, setMockSetSaveError] = useState("");
  const [mockSetSaving, setMockSetSaving] = useState(false);
  // Mobile-only accordion state: which sheet row cards are expanded.
  const [expandedMobileRows, setExpandedMobileRows] = useState<Record<string, boolean>>({});
  const toggleMobileRow = (key: string) =>
    setExpandedMobileRows((prev) => ({ ...prev, [key]: !prev[key] }));
  const gradeLevel = parseGradeLevel(studentSummary.grade);
  const puVisibleRowCount = Math.max(puRowFloor, visiblePuEntryCount(progressSelections));
  const activeProgressSheet =
    progressSheets.find((sheet) => sheet.name === activeSheetName) ?? progressSheets[0] ?? null;
  const activeDisplaySheet =
    activeProgressSheet?.name === CUT_OFF_SHEET && cutOffSheet ? cutOffSheet : activeProgressSheet;
  const activeLegendEntries = activeDisplaySheet ? extractLegendEntries(activeDisplaySheet.rows) : [];

  const commitCutOffSheet = (next: ProgressSheet) => {
    if (!canEditCutOff) return;
    const trimmed = trimCutOffSheet(next);
    setCutOffSheet(trimmed);
    setProgressSheets((prev) =>
      prev.map((sheet) => {
        if (sheet.name === CUT_OFF_SHEET) return trimmed;
        if (sheet.name === F6_BY_YEARS_SHEET) return syncF6ByYearsWithCutOff(sheet, trimmed);
        return sheet;
      }),
    );
    saveCutOffOverride(trimmed);
    const thresholds = parseCutOffThresholds([trimmed.headers, ...trimmed.rows]);
    setYearGradeThresholds({ ...DEFAULT_YEAR_GRADE_THRESHOLDS, ...thresholds });
  };

  const updateCutOffDisplayCell = (displayRowIndex: number, displayColIndex: number, value: string) => {
    if (!cutOffSheet) return;
    commitCutOffSheet(applyCutOffDisplayCellUpdate(cutOffSheet, displayRowIndex, displayColIndex, value));
  };

  const addCutOffRow = () => {
    if (!cutOffSheet) return;
    const newYear = `${new Date().getFullYear()}/0(%)`;
    const headers = [cutOffSheet.headers[0] ?? "Level 等級", newYear, ...cutOffSheet.headers.slice(1)];
    const rows = cutOffSheet.rows.map((row) => [row[0] ?? "", "", ...row.slice(1)]);
    commitCutOffSheet({ ...cutOffSheet, headers, rows });
  };

  const addF6ByYearsYear = () => {
    if (!cutOffSheet) return;
    commitCutOffSheet(appendNextCutOffYear(cutOffSheet));
  };

  useEffect(() => {
    if (!progressSheets.length) {
      setActiveSheetName("");
      return;
    }
    if (activeSheetName && progressSheets.some((sheet) => sheet.name === activeSheetName)) return;
    if (gradeLevel) {
      const preferred = getHighlightedProgressSheetNames(gradeLevel, {
        takesM1: studentSummary.takesM1,
        takesM2: studentSummary.takesM2,
      });
      const match = preferred.find((name) => progressSheets.some((sheet) => sheet.name === name));
      if (match) {
        setActiveSheetName(match);
        return;
      }
    }
    setActiveSheetName(progressSheets[0].name);
  }, [progressSheets, gradeLevel, activeSheetName, studentSummary.takesM1, studentSummary.takesM2]);

  useEffect(() => {
    if (!studentId) return;
    if (initial && initial.studentSummary.id === studentId) {
      // Already hydrated from RSC.
      return;
    }
    let cancelled = false;
    setStudentLoaded(false);
    setStudentNotFound(false);

    void (async () => {
      const [studentRes, exam, gradeHistoryRes, heldBackRes] = await Promise.all([
        supabase
          .from("students")
          .select(
            "id, name_zh, name_en, nickname_en, grade, school, textbook_publisher, math_language, takes_m1, takes_m2, m1_textbook_publisher, m2_textbook_publisher",
          )
          .eq("id", studentId)
          .maybeSingle(),
        loadExamInfo(studentId),
        loadGradeHistoryByStudentIds([studentId]),
        loadHeldBackYearsByStudentIds([studentId]),
      ]);

      if (cancelled) return;
      setExamInfo(exam);

      const data = studentRes.data;
      if (!data) {
        setStudentSummary({
          id: studentId,
          nameZh: "",
          nameEn: "",
          nicknameEn: "",
          grade: "",
          school: "",
          textbookPublisher: "",
          mathLanguage: "English",
          takesM1: false,
          takesM2: false,
          m1TextbookPublisher: "",
          m2TextbookPublisher: "",
        });
        setStudentNotFound(true);
        setStudentLoaded(true);
        return;
      }

      const infoGrade = data.grade ?? "";
      const effectiveGrade = getCurrentStudentGrade({
        studentGrade: infoGrade,
        historyByAcademicYear: gradeHistoryRes.byStudentId[studentId],
        heldBackYears: heldBackRes.byStudentId[studentId] ?? [],
      });

      setStudentSummary({
        id: data.id,
        nameZh: data.name_zh ?? "",
        nameEn: data.name_en ?? "",
        nicknameEn: data.nickname_en ?? "",
        grade: effectiveGrade || infoGrade,
        school: data.school ?? "",
        textbookPublisher: data.textbook_publisher ?? "",
        mathLanguage: data.math_language ?? "English",
        takesM1: Boolean(data.takes_m1),
        takesM2: Boolean(data.takes_m2),
        m1TextbookPublisher: data.m1_textbook_publisher ?? "",
        m2TextbookPublisher: data.m2_textbook_publisher ?? "",
      });
      setStudentNotFound(false);
      setStudentLoaded(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [studentId, initial]);

  const hydratedStudentIdRef = useRef<string>("");

  // Load cloud selections (SSR initial + one-time localStorage migration).
  useEffect(() => {
    setPuRowFloor(PU_MIN_VISIBLE_ROWS);
  }, [studentId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/student-progress/mock-sets", { credentials: "same-origin" });
        if (!res.ok) return;
        const body = (await res.json()) as { ok?: boolean; labels?: unknown; years?: unknown };
        if (!body.ok || cancelled) return;
        const labels = normalizeMockSetLabels(body.labels);
        const years = normalizeMockYearLabels(body.years);
        if (labels.length) setMockSetOptions(labels);
        if (years.length) setMockYearOptions(years);
      } catch {
        // keep built-in list
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!studentId) {
      setProgressSelections({});
      lastSavedSelectionsRef.current = {};
      hydratedStudentIdRef.current = "";
      return;
    }
    if (hydratedStudentIdRef.current === studentId) return;
    hydratedStudentIdRef.current = studentId;

    let cancelled = false;

    void (async () => {
      let cloud: ProgressSelectionMap = {};
      let updatedAt: string | null = null;

      if (initial?.studentSummary.id === studentId) {
        cloud = coerceProgressSelectionMap(initial.progressSelections);
        updatedAt = initial.progressSelectionsUpdatedAt ?? null;
      } else {
        const loaded = await loadStudentProgressSelectionsClient(studentId);
        if (cancelled) return;
        if (loaded.error && !loaded.row) {
          setSelectionSaveError(loaded.error);
        }
        cloud = loaded.row?.selections ?? {};
        updatedAt = loaded.row?.updatedAt ?? null;
      }

      // One-time migrate browser-local progress into cloud when cloud is empty.
      if (!readOnly && Object.keys(cloud).length === 0) {
        try {
          const migrated = window.localStorage.getItem(getLocalMigratedKey(studentId));
          if (!migrated) {
            const raw = window.localStorage.getItem(getSelectionStorageKey(studentId));
            const local = raw ? coerceProgressSelectionMap(JSON.parse(raw) as unknown) : {};
            if (Object.keys(local).length > 0) {
              const saved = await saveStudentProgressSelectionsClient({
                studentId,
                selections: local,
                updatedBy: viewerRole || "migrate-local",
              });
              if (saved.ok) {
                cloud = local;
                updatedAt = saved.updatedAt ?? updatedAt;
                window.localStorage.setItem(getLocalMigratedKey(studentId), "1");
              }
            } else {
              window.localStorage.setItem(getLocalMigratedKey(studentId), "1");
            }
          }
        } catch {
          // ignore local migration errors
        }
      }

      if (cancelled) return;
      skipNextSelectionSaveRef.current = true;
      lastSavedSelectionsRef.current = cloud;
      setProgressSelections(cloud);
      setSelectionsUpdatedAt(updatedAt);
      setSelectionSaveStatus(updatedAt || Object.keys(cloud).length > 0 ? "saved" : "idle");
      setSelectionSaveError("");
    })();

    return () => {
      cancelled = true;
    };
  }, [studentId, readOnly, initial, viewerRole]);

  // Debounced cloud save + 「已儲存」 status.
  useEffect(() => {
    if (!studentId || readOnly) return;
    if (skipNextSelectionSaveRef.current) {
      skipNextSelectionSaveRef.current = false;
      return;
    }
    if (progressSelectionsEqual(progressSelections, lastSavedSelectionsRef.current)) return;

    setSelectionSaveStatus("saving");
    setSelectionSaveError("");
    const snapshot = progressSelections;
    const timer = window.setTimeout(() => {
      void (async () => {
        const saved = await saveStudentProgressSelectionsClient({
          studentId,
          selections: snapshot,
          updatedBy: viewerRole || "",
        });
        if (!saved.ok) {
          setSelectionSaveStatus("error");
          setSelectionSaveError(saved.error ?? "儲存失敗");
          // Keep a local backup so work is not lost if cloud is briefly unavailable.
          try {
            window.localStorage.setItem(
              getSelectionStorageKey(studentId),
              JSON.stringify(snapshot),
            );
          } catch {
            // ignore
          }
          return;
        }
        lastSavedSelectionsRef.current = snapshot;
        setSelectionsUpdatedAt(saved.updatedAt ?? new Date().toISOString());
        setSelectionSaveStatus("saved");
        setSelectionSaveError("");
      })();
    }, SELECTION_SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [studentId, progressSelections, readOnly, viewerRole]);

  useEffect(() => {
    const level = gradeLevel;
    if (!level) {
      setProgressSheets([]);
      setCutOffSheet(null);
      setProgressError("");
      setProgressLoading(false);
      return;
    }

    const takesM1 = Boolean(studentSummary.takesM1);
    const takesM2 = Boolean(studentSummary.takesM2);

    // Apply browser Cut Off override onto SSR sheets without refetching workbook.
    // If F.5+ payload is missing the new "F6" tab (stale SSR/cache), fall through to API.
    if (
      initial &&
      initial.studentSummary.id === studentId &&
      parseGradeLevel(initial.studentSummary.grade) === level &&
      Boolean(initial.studentSummary.takesM1) === takesM1 &&
      Boolean(initial.studentSummary.takesM2) === takesM2 &&
      initial.sheets.length > 0 &&
      (level < 5 || initial.sheets.some((sheet) => sheet.name === F6_SHEET))
    ) {
      const savedCutOff = loadCutOffOverride();
      const baseSheets = initial.sheets;
      const sheets = savedCutOff
        ? baseSheets.map((sheet) => {
            if (sheet.name === CUT_OFF_SHEET) return savedCutOff;
            if (sheet.name === F6_BY_YEARS_SHEET) return syncF6ByYearsWithCutOff(sheet, savedCutOff);
            return sheet;
          })
        : baseSheets;
      setProgressSheets(sheets);
      if (savedCutOff) {
        setCutOffSheet(savedCutOff);
        const thresholds = parseCutOffThresholds([savedCutOff.headers, ...savedCutOff.rows]);
        setYearGradeThresholds({ ...DEFAULT_YEAR_GRADE_THRESHOLDS, ...thresholds });
      }
      setProgressLoading(false);
      setProgressError("");
      return;
    }

    let cancelled = false;
    setProgressLoading(true);
    setProgressError("");

    void (async () => {
      try {
        const qs = new URLSearchParams({
          level: String(level),
          ...(takesM1 ? { m1: "1" } : {}),
          ...(takesM2 ? { m2: "1" } : {}),
        });
        const res = await fetch(`/api/student-progress/sheets?${qs}`, {
          credentials: "same-origin",
        });
        if (!res.ok) throw new Error("Progress sheets request failed");
        const body = (await res.json()) as {
          ok?: boolean;
          sheets?: ProgressSheet[];
          cutOffSheet?: ProgressSheet | null;
          yearGradeThresholds?: Record<number, number[]>;
        };
        if (!body.ok || !Array.isArray(body.sheets)) throw new Error("Invalid progress payload");

        const savedCutOff = loadCutOffOverride();
        const loadedCutOffSheet = savedCutOff ?? body.cutOffSheet ?? null;
        let sheets = body.sheets;
        if (savedCutOff) {
          sheets = body.sheets.map((sheet) => {
            if (sheet.name === CUT_OFF_SHEET) return savedCutOff;
            if (sheet.name === F6_BY_YEARS_SHEET) return syncF6ByYearsWithCutOff(sheet, savedCutOff);
            return sheet;
          });
        }

        if (!cancelled) {
          setProgressSheets(sheets);
          setCutOffSheet(loadedCutOffSheet);
          if (loadedCutOffSheet) {
            const parsedThresholds = parseCutOffThresholds([
              loadedCutOffSheet.headers,
              ...loadedCutOffSheet.rows,
            ]);
            setYearGradeThresholds({ ...DEFAULT_YEAR_GRADE_THRESHOLDS, ...parsedThresholds });
          } else {
            setYearGradeThresholds(body.yearGradeThresholds ?? DEFAULT_YEAR_GRADE_THRESHOLDS);
          }
        }
      } catch {
        if (!cancelled) {
          setProgressSheets([]);
          setCutOffSheet(null);
          setProgressError("無法讀取 Student Progress Excel。");
          setYearGradeThresholds(DEFAULT_YEAR_GRADE_THRESHOLDS);
        }
      } finally {
        if (!cancelled) setProgressLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [gradeLevel, initial, studentId, studentSummary.takesM1, studentSummary.takesM2]);

  return (
    <div className="min-h-screen bg-slate-100 py-3 sm:py-10">
      <div className="mx-auto w-full max-w-[1500px] px-3 sm:px-5 lg:px-6">
        <AppTopNav highlight={isTutorViewerRole ? "daily-timetable" : "students"} viewer={navViewer} />

        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div
            className="sticky top-[52px] z-50 rounded-t-2xl px-3 py-3 text-white shadow-[0_4px_12px_rgba(15,23,42,0.12)] sm:top-[56px] sm:px-6 sm:py-5"
            style={{ backgroundImage: PRIMARY_GRADIENT }}
          >
            <div className="flex items-center gap-3">
              <Link
                href={backHref}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/20 text-xl font-bold leading-none hover:bg-white/30"
                aria-label={backAriaLabel}
              >
                ←
              </Link>
              <h1 className="text-2xl font-bold tracking-tight">Student Lesson Record</h1>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-blue-100">
              <span>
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
              </span>
              {!readOnly ? (
                <span
                  className={
                    selectionSaveStatus === "error"
                      ? "rounded-full bg-rose-500/25 px-2.5 py-0.5 text-xs font-semibold text-rose-50"
                      : selectionSaveStatus === "saving"
                        ? "rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-blue-50"
                        : selectionSaveStatus === "saved"
                          ? "rounded-full bg-emerald-500/25 px-2.5 py-0.5 text-xs font-semibold text-emerald-50"
                          : "rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-blue-100/90"
                  }
                  title={
                    selectionSaveError ||
                    (selectionsUpdatedAt ? `上次儲存：${selectionsUpdatedAt}` : undefined)
                  }
                >
                  {selectionSaveStatus === "saving"
                    ? "儲存中…"
                    : selectionSaveStatus === "saved"
                      ? "已儲存"
                      : selectionSaveStatus === "error"
                        ? "儲存失敗"
                        : "尚未更改"}
                </span>
              ) : null}
            </div>
            {selectionSaveError ? (
              <p className="mt-1 text-xs font-medium text-rose-100">{selectionSaveError}</p>
            ) : null}
          </div>

          {studentLoaded && studentNotFound && (
            <div className="mx-6 mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Student record {studentId} was not found.
            </div>
          )}

          <div className="border-b border-slate-200 bg-slate-50 p-3 sm:p-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,32%)_minmax(0,1fr)]">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <p className="text-xs font-semibold tracking-wider text-slate-500">Student ID</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">{studentId || "—"}</p>
                </div>
                <div className="md:col-span-2">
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
                  <p className="mt-1 text-sm font-bold text-slate-900">{formatGradeDisplay(studentSummary.grade) || "—"}</p>
                </div>
                <div className="md:col-span-2">
                  <p className="text-xs font-semibold tracking-wider text-slate-500">School</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">{studentSummary.school || "—"}</p>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <div className="grid grid-cols-1 gap-3">
                  {showExamInfo ? (
                    <StudentExamInfoSummary
                      examInfo={examInfo}
                      takesM1={studentSummary.takesM1}
                      takesM2={studentSummary.takesM2}
                    />
                  ) : null}
                  <StudentTextbookSummary
                    textbookPublisher={studentSummary.textbookPublisher}
                    takesM1={studentSummary.takesM1}
                    takesM2={studentSummary.takesM2}
                    m1TextbookPublisher={studentSummary.m1TextbookPublisher}
                    m2TextbookPublisher={studentSummary.m2TextbookPublisher}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="p-3 sm:p-6">
            <h2 className="text-lg font-bold text-slate-900">Student Progress Content</h2>

            {progressLoading ? (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                正在載入工作簿…
              </div>
            ) : null}

            {progressError ? (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                {progressError}
              </div>
            ) : null}

            {!progressLoading && !progressError && !progressSheets.length ? (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                當前學生年級未能匹配到可顯示的進度內容。
              </div>
            ) : null}

            {activeProgressSheet ? (
              <div className="mt-4 flex flex-col rounded-xl border border-slate-200 bg-white">
                <fieldset
                  disabled={readOnly}
                  className="min-w-0 border-0 p-0 m-0 disabled:opacity-100 disabled:[&_input]:cursor-default disabled:[&_input:not([readonly])]:bg-slate-100 disabled:[&_select]:cursor-default disabled:[&_select]:bg-slate-100 disabled:[&_textarea]:cursor-default disabled:[&_textarea]:bg-slate-100"
                >
                <div
                  className={`max-h-[70vh] min-h-0 rounded-t-xl ${
                    activeProgressSheet.name === CUT_OFF_SHEET
                      ? "flex flex-col overflow-hidden"
                      : "overflow-auto [scrollbar-gutter:stable_both-edges] [&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar]:w-3 [&::-webkit-scrollbar-track]:bg-slate-100 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300 hover:[&::-webkit-scrollbar-thumb]:bg-slate-400"
                  }`}
                >
                  {(() => {
                    const sheet = activeProgressSheet;
                    const isCutOffSheet = sheet.name === CUT_OFF_SHEET;
                    const isPuSheet = sheet.name === PU_SHEET;
                    const activeSheet = isCutOffSheet && cutOffSheet ? cutOffSheet : sheet;
                    const columns = buildProgressSheetColumns(
                      activeSheet.headers,
                      textbookOptionsForProgressSheet(sheet.name, studentSummary),
                    );
                    const cutOffDisplay = isCutOffSheet ? buildCutOffDisplayModel(activeSheet) : null;
                    // Shared cell renderer used by both the desktop table and the mobile accordion.
                    let mobileRowIndex = 0;
                    let mobileRow: string[] = [];
                    function renderTextbookContent(col: Extract<ProgressSheetColumn, { kind: "textbookCombined" }>) {
                      const row = mobileRow;
                      const isF6TopicsSheet = isF6ByTopicsStyleSheet(sheet.name);
                      const en = row[col.colIndexEn] || "";
                      const zh = row[col.colIndexZh] || "";
                      const useChinese = studentSummary.mathLanguage === "Chinese";
                      const textbookText = useChinese ? zh : en;
                      return (
                        <span className={`block ${isF6TopicsSheet ? "leading-4" : "leading-5"}`}>
                          {textbookText || " "}
                        </span>
                      );
                    }
                    function textbookCellClassFor() {
                      const row = mobileRow;
                      const isF6TopicsSheet = isF6ByTopicsStyleSheet(sheet.name);
                      const f6TopicKey = isF6TopicsSheet ? getF6TopicColorKey(row, columns) : null;
                      return f6TopicKey
                        ? getF6TextbookCellClass(f6TopicKey)
                        : `${getProgressLevelStickyBgClass(row[0] || "")} ${getProgressLevelCellClass(row[0] || "")}`;
                    }
                    function renderCellContent(col: Exclude<ProgressSheetColumn, { kind: "textbookCombined" }>) {
                      const row = mobileRow;
                      const rowIndex = mobileRowIndex;
                      const isF6TopicsSheet = isF6ByTopicsStyleSheet(sheet.name);
                      const colIndex = col.colIndex;
                      const headerName = normalizeHeaderName(col.header || "");
                      const isF6Col0 = isF6TopicsSheet && colIndex === 0;
                      const f6Col0Info = isF6TopicsSheet
                        ? getF6Col0Label(rowIndex, row, activeSheet.rows, columns)
                        : null;
                      const selectionKey = buildSelectionCellKey(sheet.name, rowIndex, colIndex);
                      if (isF6Col0 && f6Col0Info) {
                        if (f6Col0Info.secondary) {
                          return (
                            <>
                              <span className="block font-semibold leading-5">{f6Col0Info.primary}</span>
                              <span className="block leading-5">{f6Col0Info.secondary}</span>
                            </>
                          );
                        }
                        return f6Col0Info.primary;
                      }
                      if (headerName === "%") {
                        const percentage = computeRowPercent(
                          sheet.name,
                          row,
                          rowIndex,
                          columns,
                          progressSelections,
                        );
                        const display = Number.isFinite(percentage) ? percentage.toFixed(1) : "0.0";
                        return (
                          <input
                            type="text"
                            value={display}
                            readOnly
                            className={`w-[120px] min-w-[90px] rounded-md border px-2 py-1 text-sm font-semibold ${getPercentInputClass()}`}
                          />
                        );
                      }
                      if (headerName.startsWith("grade")) {
                        const percent = computeRowPercent(
                          sheet.name,
                          row,
                          rowIndex,
                          columns,
                          progressSelections,
                        );
                        let grade = "-";
                        if (headerName === "grade(case 1)") {
                          grade = lookupGradeFromThresholdList(percent, MOCK_GRADE_CASE1_THRESHOLDS);
                        } else if (headerName === "grade(case 2)") {
                          grade = lookupGradeFromThresholdList(percent, MOCK_GRADE_CASE2_THRESHOLDS);
                        } else {
                          const yearCol = findNormalColumn(columns, ["year", "dse"]);
                          const yearRaw =
                            yearCol && yearCol.kind === "normal"
                              ? String(row[yearCol.colIndex] ?? "")
                              : "";
                          const year = parseYear(yearRaw);
                          grade = lookupGradeByThresholds(year, percent, yearGradeThresholds);
                        }
                        return (
                          <input
                            type="text"
                            value={grade}
                            readOnly
                            className="w-[120px] min-w-[90px] rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-sm font-semibold text-slate-700"
                          />
                        );
                      }
                      if (headerName === "paper 1") {
                        if (sheet.name === F6_SCHOOL_MOCK_SHEET) {
                          const mockPartCols = (["a1", "a2", "b"] as const)
                            .map((part) => findNormalColumn(columns, [part]))
                            .filter((c): c is Extract<ProgressSheetColumn, { kind: "normal" }> => Boolean(c) && c!.kind === "normal");
                          const partRawValue = (c: Extract<ProgressSheetColumn, { kind: "normal" }>) => {
                            const key = buildSelectionCellKey(sheet.name, rowIndex, c.colIndex);
                            return String(progressSelections[key] ?? row[c.colIndex] ?? "").trim();
                          };
                          const hasAnyPart = mockPartCols.some((c) => partRawValue(c) !== "");
                          if (hasAnyPart) {
                            const total = mockPartCols.reduce((sum, c) => sum + parseIntegerOrZero(partRawValue(c)), 0);
                            return (
                              <div className="flex flex-col gap-0.5">
                                <input
                                  type="number"
                                  value={String(total)}
                                  readOnly
                                  className="w-[100px] min-w-[80px] rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-sm font-semibold text-slate-700"
                                />
                                <span className="text-[10px] font-medium text-slate-500">auto: A1+A2+B</span>
                              </div>
                            );
                          }
                          // No A1/A2/B detail entered → Paper 1 can be typed directly.
                          const stored = progressSelections[selectionKey];
                          const rawValue = stored ?? row[colIndex] ?? "";
                          const value = typeof rawValue === "string" ? rawValue.trim() : String(rawValue ?? "").trim();
                          return (
                            <div className="flex flex-col gap-0.5">
                              <input
                                type="number"
                                inputMode="numeric"
                                step={1}
                                min={0}
                                value={value}
                                onChange={(e) => {
                                  const cleaned = e.target.value.replace(/[^\d]/g, "");
                                  setProgressSelections((prev) => {
                                    if (!cleaned) {
                                      const next = { ...prev };
                                      delete next[selectionKey];
                                      return next;
                                    }
                                    return { ...prev, [selectionKey]: cleaned };
                                  });
                                }}
                                className="w-[100px] min-w-[80px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                              />
                              <span className="text-[10px] font-medium text-slate-500">manual</span>
                            </div>
                          );
                        }
                        const paper1MarksCols = columns.filter(
                          (c) =>
                            c.kind === "normal" &&
                            c.colIndex < colIndex &&
                            normalizeHeaderName(c.header || "") === "marks",
                        );
                        if (paper1MarksCols.length > 0) {
                          const total = paper1MarksCols.reduce((sum, c) => {
                            if (c.kind !== "normal") return sum;
                            const leftKey = buildSelectionCellKey(sheet.name, rowIndex, c.colIndex);
                            const leftRaw = progressSelections[leftKey] ?? row[c.colIndex] ?? "";
                            return sum + parseIntegerOrZero(String(leftRaw));
                          }, 0);
                          return (
                            <input
                              type="number"
                              value={String(total)}
                              readOnly
                              className="w-[120px] min-w-[90px] rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-sm font-semibold text-slate-700"
                            />
                          );
                        }
                        const stored = progressSelections[selectionKey];
                        const rawValue = stored ?? row[colIndex] ?? "";
                        const value = typeof rawValue === "string" ? rawValue.trim() : String(rawValue ?? "").trim();
                        return (
                          <input
                            type="number"
                            inputMode="numeric"
                            step={1}
                            min={0}
                            value={value}
                            onChange={(e) => {
                              const nextRaw = e.target.value;
                              const cleaned = nextRaw.replace(/[^\d]/g, "");
                              setProgressSelections((prev) => {
                                if (!cleaned) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: cleaned };
                              });
                            }}
                            className="w-[120px] min-w-[90px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                          />
                        );
                      }
                      if (headerName === "marks") {
                        const stored = progressSelections[selectionKey];
                        const rawValue = stored ?? row[colIndex] ?? "";
                        const value = typeof rawValue === "string" ? rawValue.trim() : String(rawValue ?? "").trim();
                        return (
                          <input
                            type="number"
                            inputMode="numeric"
                            step={1}
                            min={0}
                            value={value}
                            onChange={(e) => {
                              const nextRaw = e.target.value;
                              const cleaned = nextRaw.replace(/[^\d]/g, "");
                              setProgressSelections((prev) => {
                                if (!cleaned) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: cleaned };
                              });
                            }}
                            className="w-[120px] min-w-[90px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                          />
                        );
                      }
                      if (headerName === "date") {
                        const dateValue = normalizeDateForInput(
                          progressSelections[selectionKey] ?? row[colIndex] ?? "",
                        );
                        return (
                          <input
                            type="date"
                            value={dateValue}
                            onChange={(e) => {
                              const nextValue = e.target.value;
                              setProgressSelections((prev) => {
                                if (!nextValue) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: nextValue };
                              });
                            }}
                            className="min-w-[145px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                          />
                        );
                      }
                      if (headerName === "remarks") {
                        const value = progressSelections[selectionKey] ?? row[colIndex] ?? "";
                        return (
                          <textarea
                            value={value}
                            onChange={(e) => {
                              const nextValue = e.target.value;
                              setProgressSelections((prev) => {
                                if (!nextValue.trim()) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: nextValue };
                              });
                            }}
                            rows={2}
                            className="min-h-[2rem] w-[200px] min-w-[160px] resize-y rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                          />
                        );
                      }
                      if (
                        sheet.name === F6_SCHOOL_MOCK_SHEET &&
                        (headerName === "set" || headerName === "year")
                      ) {
                        const options = headerName === "year" ? mockYearOptions : mockSetOptions;
                        const selected = String(progressSelections[selectionKey] ?? row[colIndex] ?? "").trim();
                        const known = options.includes(selected);
                        return (
                          <select
                            value={selected}
                            onChange={(e) => {
                              const nextValue = e.target.value;
                              setProgressSelections((prev) => {
                                if (!nextValue) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: nextValue };
                              });
                            }}
                            className={
                              headerName === "year"
                                ? "min-w-[110px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                                : "max-w-[420px] min-w-[220px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                            }
                          >
                            <option value="">—</option>
                            {selected && !known ? (
                              <option value={selected}>{selected}</option>
                            ) : null}
                            {options.map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        );
                      }
                      // 學校mock卷: A1 / A2 / B / Paper 2 = integer marks (Paper 1 handled above as A1+A2+B).
                      if (
                        sheet.name === F6_SCHOOL_MOCK_SHEET &&
                        (headerName === "a1" || headerName === "a2" || headerName === "b" || headerName === "paper 2")
                      ) {
                        const stored = progressSelections[selectionKey];
                        const rawValue = stored ?? row[colIndex] ?? "";
                        const value =
                          typeof rawValue === "string" ? rawValue.trim() : String(rawValue ?? "").trim();
                        return (
                          <input
                            type="number"
                            inputMode="numeric"
                            step={1}
                            min={0}
                            value={value === "0" && !stored ? "" : value}
                            onChange={(e) => {
                              const cleaned = e.target.value.replace(/[^\d]/g, "");
                              setProgressSelections((prev) => {
                                if (!cleaned) {
                                  const next = { ...prev };
                                  delete next[selectionKey];
                                  return next;
                                }
                                return { ...prev, [selectionKey]: cleaned };
                              });
                            }}
                            className="w-[100px] min-w-[80px] rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                          />
                        );
                      }
                      if (!SELECTABLE_HEADERS.has(headerName)) return row[colIndex] || " ";
                      const selected = progressSelections[selectionKey] ?? "";
                      return (
                        <select
                          value={selected}
                          onChange={(e) => {
                            const nextValue = e.target.value;
                            setProgressSelections((prev) => {
                              if (!nextValue) {
                                const next = { ...prev };
                                delete next[selectionKey];
                                return next;
                              }
                              return { ...prev, [selectionKey]: nextValue };
                            });
                          }}
                          className={`min-w-[120px] rounded-md border px-2 py-1 text-sm font-semibold ${getProgressLevelSelectClass(selected)}`}
                        >
                          <option value="">—</option>
                          {PROGRESS_LEVEL_OPTIONS.map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      );
                    }
                    if (isPuSheet) {
                      const puInputClass = canEditPu
                        ? "rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800"
                        : "cursor-default rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-sm text-slate-800";
                      return (
                        <div className="flex min-h-0 flex-1 flex-col px-4 py-4">
                          <p className="text-left text-base font-semibold text-slate-900">
                            {studentSummary.school.trim() || "—"}
                          </p>
                          <div className="mt-6">
                            <p className="text-sm font-bold text-slate-800">Date</p>
                            <table className="mt-2 w-full min-w-[520px] border-separate border-spacing-0 text-sm">
                              <tbody>
                                {Array.from({ length: puVisibleRowCount }, (_, rowIndex) => {
                                  const entry = getPuEntryAt(progressSelections, rowIndex);
                                  return (
                                    <tr key={`pu-row-${rowIndex}`} className="border-t border-slate-100">
                                      <td className="w-[160px] whitespace-nowrap py-1.5 pr-3 align-top">
                                        <input
                                          type="date"
                                          value={normalizeDateForInput(entry.date)}
                                          readOnly={!canEditPu}
                                          onChange={(e) => {
                                            if (!canEditPu) return;
                                            const nextValue = e.target.value;
                                            setProgressSelections((prev) =>
                                              patchPuEntryField(prev, rowIndex, "date", nextValue),
                                            );
                                            if (rowIndex >= puVisibleRowCount - 1) {
                                              setPuRowFloor((floor) => Math.max(floor, rowIndex + 2));
                                            }
                                          }}
                                          className={`min-w-[145px] ${puInputClass}`}
                                        />
                                      </td>
                                      <td className="py-1.5 align-top">
                                        <textarea
                                          value={entry.note}
                                          readOnly={!canEditPu}
                                          onChange={(e) => {
                                            if (!canEditPu) return;
                                            const nextValue = e.target.value;
                                            setProgressSelections((prev) =>
                                              patchPuEntryField(prev, rowIndex, "note", nextValue),
                                            );
                                            if (rowIndex >= puVisibleRowCount - 1) {
                                              setPuRowFloor((floor) => Math.max(floor, rowIndex + 2));
                                            }
                                          }}
                                          rows={2}
                                          className={`min-h-[2.5rem] w-full resize-y ${puInputClass}`}
                                        />
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                          {canEditPu ? (
                            <div className="mt-3 flex shrink-0 flex-wrap gap-2 border-t border-slate-200 pt-3">
                              <button
                                type="button"
                                onClick={() =>
                                  setPuRowFloor((floor) => Math.max(floor, puVisibleRowCount) + 1)
                                }
                                className="rounded-md bg-[#1d76c2] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90"
                              >
                                + Add Row
                              </button>
                            </div>
                          ) : null}
                        </div>
                      );
                    }
                    return (
                      <>
                        {isCutOffSheet && cutOffDisplay ? (
                          <div className="flex min-h-0 flex-1 flex-col">
                            <div className={CUT_OFF_TABLE_BODY_SCROLL_CLASS}>
                              <table className="min-w-full border-separate border-spacing-0 text-sm">
                                <thead>
                                  <tr>
                                    {cutOffDisplay.levelHeaders.map((label, colIndex) => (
                                      <th
                                        key={`${sheet.name}-cutoff-head-${colIndex}`}
                                        className={`sticky top-0 whitespace-nowrap bg-slate-100 text-left font-semibold text-slate-700 shadow-[inset_0_-1px_0_0_rgba(226,232,240,1)] ${
                                          colIndex === 0
                                            ? `sticky left-0 top-0 z-40 ${CUT_OFF_YEAR_CELL_PAD} shadow-[inset_-1px_0_0_rgba(226,232,240,1),inset_0_-1px_0_0_rgba(226,232,240,1)]`
                                            : `sticky top-0 z-30 ${colIndex === 1 ? CUT_OFF_YEAR_CELL_PAD : "px-3 py-2"}`
                                        }`}
                                      >
                                        <span>{label || " "}</span>
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {cutOffDisplay.yearRows.map((displayRow, displayRowIndex) => (
                                    <tr
                                      key={`${sheet.name}-cutoff-year-${displayRowIndex}`}
                                      className="border-t border-slate-100"
                                    >
                                      {displayRow.map((cell, displayColIndex) => (
                                        <td
                                          key={`${sheet.name}-cutoff-year-${displayRowIndex}-col-${displayColIndex}`}
                                          className={
                                            displayColIndex === 0
                                              ? `sticky left-0 z-20 bg-white ${CUT_OFF_YEAR_CELL_PAD} shadow-[inset_-1px_0_0_rgba(241,245,249,1)]`
                                              : CUT_OFF_YEAR_CELL_PAD
                                          }
                                        >
                                          <input
                                            type="text"
                                            value={cell}
                                            readOnly={!canEditCutOff}
                                            onChange={(e) =>
                                              updateCutOffDisplayCell(displayRowIndex, displayColIndex, e.target.value)
                                            }
                                            className={`${
                                              displayColIndex === 0
                                                ? CUT_OFF_YEAR_HEADER_INPUT_CLASS
                                                : CUT_OFF_YEAR_INPUT_CLASS
                                            }${canEditCutOff ? "" : " cursor-default bg-slate-100"}`}
                                          />
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            {canEditCutOff ? (
                              <div className="flex shrink-0 flex-wrap gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
                                <button
                                  type="button"
                                  onClick={addCutOffRow}
                                  className="rounded-md bg-[#1d76c2] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90"
                                >
                                  + Add Row
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ) : (
                        <>
                        <table className="hidden min-w-full text-sm sm:table">
                      <thead className="sticky top-0 z-20 bg-slate-100">
                        <tr>
                          {columns.map((col) => {
                            if (col.kind === "textbookCombined") {
                              return (
                                <th
                                  key={`${sheet.name}-head-textbook-${col.colIndexEn}`}
                                  className="sticky left-0 z-30 min-w-[270px] max-w-[320px] whitespace-normal bg-slate-100 px-3 py-2 text-left font-semibold text-slate-700 shadow-[inset_-1px_0_0_rgba(226,232,240,1),inset_0_-1px_0_0_rgba(226,232,240,1)]"
                                >
                                  <span className="inline-block rounded bg-[#ffff00] px-2 py-0.5 text-xs font-bold leading-5 text-slate-900">
                                    {col.displayLabel}
                                  </span>
                                </th>
                              );
                            }
                            const headerNameHead = normalizeHeaderName(col.header || "");
                            const frozenCol0Head = isF6ByYearsFrozenCol0(sheet.name, col.colIndex);
                            const frozenDseHead = isF6ByYearsFrozenDse(sheet.name, headerNameHead);
                            return (
                              <th
                                key={`${sheet.name}-head-${col.colIndex}`}
                                className={`whitespace-nowrap px-3 py-2 text-left font-semibold text-slate-700 shadow-[inset_0_-1px_0_0_rgba(226,232,240,1)] ${
                                  frozenCol0Head
                                    ? `sticky left-0 z-30 ${F6_YEARS_FROZEN_COL0_CLASS} bg-slate-100 shadow-[inset_-1px_0_0_rgba(226,232,240,1),inset_0_-1px_0_0_rgba(226,232,240,1)]`
                                    : frozenDseHead
                                      ? "sticky left-[4.5rem] z-30 min-w-[5.5rem] bg-slate-100 shadow-[inset_-1px_0_0_rgba(226,232,240,1),inset_0_-1px_0_0_rgba(226,232,240,1)]"
                                      : ""
                                }`}
                              >
                                {(() => {
                                  if (headerNameHead === "marks") {
                                    return "Marks";
                                  }
                                  if (
                                    canEditMockSets &&
                                    sheet.name === F6_SCHOOL_MOCK_SHEET &&
                                    (headerNameHead === "set" || headerNameHead === "year")
                                  ) {
                                    const kind = headerNameHead === "year" ? "year" : "set";
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setMockSetDraft(kind === "year" ? [...mockYearOptions] : [...mockSetOptions]);
                                          setMockSetSaveError("");
                                          setMockCatalogEditor(kind);
                                        }}
                                        className="rounded-md bg-[#1d76c2] px-2 py-0.5 text-xs font-bold text-white hover:opacity-90"
                                      >
                                        {kind === "year" ? "Year" : "Set"}
                                      </button>
                                    );
                                  }
                                  return col.header || " ";
                                })()}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {activeSheet.rows.map((row, rowIndex) => {
                          mobileRow = row;
                          mobileRowIndex = rowIndex;
                          if (isLegendDataRow(row)) return null;
                          const textbookCol = columns.find((col) => col.kind === "textbookCombined");
                          if (textbookCol && textbookCol.kind === "textbookCombined") {
                            const chapterEn = String(row[textbookCol.colIndexEn] ?? "").trim();
                            const chapterZh = String(row[textbookCol.colIndexZh] ?? "").trim();
                            if (!chapterEn && !chapterZh) return null;
                          }
                          const rowLevelValue = row[0] || "";
                          const isF6TopicsSheet = isF6ByTopicsStyleSheet(sheet.name);
                          const f6Col0Info = isF6TopicsSheet
                            ? getF6Col0Label(rowIndex, row, activeSheet.rows, columns)
                            : null;
                          const rowPad = isF6TopicsSheet ? "px-3 py-0.5" : "px-3 py-2";
                          return (
                            <tr
                              key={`${sheet.name}-row-${rowIndex}`}
                              className={`border-t border-slate-100 ${getProgressLevelRowClass(rowLevelValue)} ${
                                isF6TopicsSheet ? "[&_input]:py-0.5 [&_select]:py-0.5" : ""
                              }`}
                            >
                              {columns.map((col) => {
                                  if (col.kind === "textbookCombined") {
                                    return (
                                      <td
                                        key={`${sheet.name}-row-${rowIndex}-textbook-${col.colIndexEn}`}
                                        className={`whitespace-normal ${rowPad} ${textbookCellClassFor()}`}
                                      >
                                        {renderTextbookContent(col)}
                                      </td>
                                    );
                                  }
                                  const colIndex = col.colIndex;
                                  const headerName = normalizeHeaderName(col.header || "");
                                  const isF6Col0 = isF6TopicsSheet && colIndex === 0;
                                  const frozenCol0 = isF6ByYearsFrozenCol0(sheet.name, colIndex);
                                  const frozenDse = isF6ByYearsFrozenDse(sheet.name, headerName);
                                  const col0CellClass =
                                    isF6Col0 && f6Col0Info?.lqKey
                                      ? getF6TextbookCellClass(f6Col0Info.lqKey)
                                      : getProgressLevelCellClass(rowLevelValue);
                                  return (
                                    <td
                                      key={`${sheet.name}-row-${rowIndex}-col-${colIndex}`}
                                      className={`${headerName === "remarks" ? "whitespace-normal" : "whitespace-nowrap"} ${rowPad} ${col0CellClass} ${
                                        frozenCol0
                                          ? `sticky left-0 z-10 ${F6_YEARS_FROZEN_COL0_CLASS} shadow-[inset_-1px_0_0_rgba(241,245,249,1)] ${getProgressLevelStickyBgClass(
                                              rowLevelValue,
                                            )}`
                                          : frozenDse
                                            ? `sticky left-[4.5rem] z-10 min-w-[5.5rem] shadow-[inset_-1px_0_0_rgba(241,245,249,1)] ${getProgressLevelStickyBgClass(
                                                rowLevelValue,
                                              )}`
                                            : ""
                                      }`}
                                    >
                                      {renderCellContent(col)}
                                    </td>
                                  );
                                })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                        <div className="flex flex-col gap-1.5 bg-slate-50/70 p-2 sm:hidden">
                          {(() => {
                            const gradeLabel = progressSheetGradeLabel(activeSheet.name);
                            const tbCol = columns.find((col) => col.kind === "textbookCombined");
                            const publisherLabel =
                              tbCol && tbCol.kind === "textbookCombined"
                                ? tbCol.publisherLabel || tbCol.displayLabel
                                : "";
                            if (!gradeLabel && !publisherLabel) return null;
                            return (
                              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
                                {gradeLabel ? (
                                  <span className="rounded bg-[#1d76c2] px-2 py-0.5 text-xs font-bold text-white">
                                    {gradeLabel}
                                  </span>
                                ) : null}
                                {publisherLabel ? (
                                  <span className="text-xs font-semibold text-slate-600">{publisherLabel}</span>
                                ) : null}
                              </div>
                            );
                          })()}
                          {activeSheet.rows.map((row, rowIndex) => {
                            mobileRow = row;
                            mobileRowIndex = rowIndex;
                            if (isLegendDataRow(row)) return null;
                            const textbookCol = columns.find((col) => col.kind === "textbookCombined");
                            if (textbookCol && textbookCol.kind === "textbookCombined") {
                              const chapterEn = String(row[textbookCol.colIndexEn] ?? "").trim();
                              const chapterZh = String(row[textbookCol.colIndexZh] ?? "").trim();
                              if (!chapterEn && !chapterZh) return null;
                            }
                            const rowLevelValue = row[0] || "";
                            const levelKey = getProgressLevelKey(rowLevelValue);
                            const isF6TopicsSheet = isF6ByTopicsStyleSheet(sheet.name);
                            const f6TopicKey = isF6TopicsSheet ? getF6TopicColorKey(row, columns) : null;
                            const f6Col0Info = isF6TopicsSheet
                              ? getF6Col0Label(rowIndex, row, activeSheet.rows, columns)
                              : null;
                            const cardKey = `${sheet.name}-card-${rowIndex}`;
                            const isOpen = Boolean(expandedMobileRows[cardKey]);
                            const textbookText = textbookCol && textbookCol.kind === "textbookCombined"
                              ? (studentSummary.mathLanguage === "Chinese"
                                  ? row[textbookCol.colIndexZh] || ""
                                  : row[textbookCol.colIndexEn] || "")
                              : "";
                            const summaryLabel = String(textbookText || row[0] || "").trim() || "（未命名課題）";
                            const readLevelForHeader = (...names: string[]): string => {
                              const col = findNormalColumn(columns, names);
                              if (!col || col.kind !== "normal") return "";
                              return String(
                                progressSelections[
                                  buildSelectionCellKey(sheet.name, rowIndex, col.colIndex)
                                ] ??
                                  row[col.colIndex] ??
                                  "",
                              ).trim();
                            };
                            const isF6YearsSheet = isF6ByYearsSheet(sheet.name);
                            const isMockSheet = sheet.name === F6_SCHOOL_MOCK_SHEET;
                            const f6YearValue = readLevelForHeader("dse");
                            const f6PaperTotals =
                              isF6YearsSheet
                                ? computePaperTotals(
                                    sheet.name,
                                    row,
                                    rowIndex,
                                    columns,
                                    progressSelections,
                                  )
                                : null;
                            const f6Paper1Value = f6PaperTotals ? String(f6PaperTotals.paper1) : "";
                            const f6Paper2Value = f6PaperTotals ? String(f6PaperTotals.paper2) : "";
                            const f6GradeValue = f6PaperTotals
                              ? lookupGradeByThresholds(
                                  parseYear(f6YearValue),
                                  f6PaperTotals.percent,
                                  yearGradeThresholds,
                                )
                              : "";
                            const basicConceptValue = readLevelForHeader("basic concept");
                            const mcLevelValue = readLevelForHeader("road to dse(mc)");
                            const lqLevelValue = readLevelForHeader("road to dse(lq)");
                            const hasMcColumn = isF6TopicsSheet && Boolean(findNormalColumn(columns, ["road to dse(mc)"]));
                            const hasLqColumn = isF6TopicsSheet && Boolean(findNormalColumn(columns, ["road to dse(lq)"]));
                            const levelLabel = basicConceptValue;
                            const levelKeyForLabel = getProgressLevelKey(basicConceptValue);
                            const detailCols = (() => {
                              if (isMockSheet) {
                                // F6 學校mock卷: show every column (desktop order) in the expanded card.
                                return columns;
                              }
                              if (isF6YearsSheet) {
                                // F6 By Years: year is in the header; show the papers, marks, dates, % and grade.
                                return columns.filter((col) => {
                                  if (col.kind !== "normal") return false;
                                  const hn = normalizeHeaderName(col.header || "");
                                  return hn !== "dse";
                                });
                              }
                              if (!isF6TopicsSheet) {
                                // F1–F6: Basic Concept, Chapter Diagnosis, Date, Exam Type Questions(MC)+Date,
                                // Exam Type Questions(LQ)+Date, Remarks. F4/F5 have runs of Date columns, so
                                // keep only the first Date of each run.
                                const out: SheetColumn[] = [];
                                let prevWasDate = false;
                                for (const col of columns) {
                                  if (col.kind !== "normal") continue;
                                  const hn = normalizeHeaderName(col.header || "");
                                  if (!F1_TO_F6_DETAIL_HEADERS.has(hn)) continue;
                                  if (hn === "date") {
                                    if (prevWasDate) continue;
                                    prevWasDate = true;
                                  } else {
                                    prevWasDate = false;
                                  }
                                  out.push(col);
                                }
                                return out;
                              }
                              // F6 By Topics: topic is already in the card header.
                              return columns.filter((col) => {
                                if (col.kind === "textbookCombined") return false;
                                const hn = normalizeHeaderName(col.header || "");
                                if (hn === "exam date") return false;
                                // col 0 is the LQ group label, already shown in the header.
                                if (col.colIndex === 0) return false;
                                return true;
                              });
                            })();
                            return (
                              <div
                                key={cardKey}
                                className={`overflow-hidden rounded-lg border border-slate-200 ${
                                  levelKey ? getProgressLevelRowClass(rowLevelValue) : "bg-white"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleMobileRow(cardKey)}
                                  className={`flex w-full items-start gap-2 px-2.5 py-2 text-left ${
                                    isF6TopicsSheet && f6TopicKey
                                      ? getF6TextbookCellClass(f6TopicKey)
                                      : isOpen
                                        ? ""
                                        : "hover:bg-slate-50"
                                  }`}
                                  aria-expanded={isOpen}
                                >
                                  <span className="min-w-0 flex-1">
                                    {isMockSheet ? (
                                      (() => {
                                        const setValue = readLevelForHeader("set");
                                        const yearValue = readLevelForHeader("year");
                                        const mockPercent = computeRowPercent(
                                          sheet.name,
                                          row,
                                          rowIndex,
                                          columns,
                                          progressSelections,
                                        );
                                        const case1 = lookupGradeFromThresholdList(
                                          mockPercent,
                                          MOCK_GRADE_CASE1_THRESHOLDS,
                                        );
                                        const case2 = lookupGradeFromThresholdList(
                                          mockPercent,
                                          MOCK_GRADE_CASE2_THRESHOLDS,
                                        );
                                        return (
                                          <span
                                            className="line-clamp-2 block text-sm font-semibold leading-5 text-slate-800"
                                            title={`%: ${mockPercent.toFixed(1)} · Grade(Case 2): ${case2}`}
                                          >
                                            {setValue || "（未設定 Set）"} {yearValue} Grade: {case1}
                                          </span>
                                        );
                                      })()
                                    ) : isF6YearsSheet ? (
                                      <>
                                        <span className="line-clamp-1 block text-sm font-semibold leading-5 text-slate-800">
                                          {f6YearValue || "（未設定年份）"}
                                        </span>
                                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-slate-600">
                                          <span>Paper 1: {f6Paper1Value || "0"}</span>
                                          <span>Paper 2: {f6Paper2Value || "0"}</span>
                                          <span>Grade: {f6GradeValue || "-"}</span>
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        {f6Col0Info?.lqKey ? (
                                          <span className="mb-0.5 block text-[11px] font-bold uppercase tracking-wide text-slate-700">
                                            {F6_LQ_LABELS[f6Col0Info.lqKey]}
                                          </span>
                                        ) : null}
                                        <span className="line-clamp-3 block text-sm font-semibold leading-5 text-slate-800">
                                          {summaryLabel}
                                        </span>
                                      </>
                                    )}
                                  </span>
                                  <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                                    {levelLabel ? (
                                      <span
                                        className={`rounded-md px-2 py-0.5 text-xs font-bold tracking-wide shadow-sm ${
                                          levelKeyForLabel
                                            ? getProgressLevelLegendPillClass(levelKeyForLabel)
                                            : "bg-slate-200 text-slate-700"
                                        }`}
                                        title={`Basic Concept: ${levelLabel}`}
                                      >
                                        {levelLabel}
                                      </span>
                                    ) : null}
                                    {hasMcColumn ? (
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                                        MC:
                                        {mcLevelValue ? (
                                          <span
                                            className={`rounded px-1.5 py-0.5 font-bold ${
                                              getProgressLevelKey(mcLevelValue)
                                                ? getProgressLevelLegendPillClass(getProgressLevelKey(mcLevelValue)!)
                                                : "bg-slate-200 text-slate-700"
                                            }`}
                                          >
                                            {mcLevelValue}
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">/</span>
                                        )}
                                      </span>
                                    ) : null}
                                    {hasLqColumn ? (
                                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                                        LQ:
                                        {lqLevelValue ? (
                                          <span
                                            className={`rounded px-1.5 py-0.5 font-bold ${
                                              getProgressLevelKey(lqLevelValue)
                                                ? getProgressLevelLegendPillClass(getProgressLevelKey(lqLevelValue)!)
                                                : "bg-slate-200 text-slate-700"
                                            }`}
                                          >
                                            {lqLevelValue}
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">/</span>
                                        )}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span
                                    className={`shrink-0 text-xs text-[#1d76c2] transition-transform ${isOpen ? "rotate-180" : ""}`}
                                    aria-hidden
                                  >
                                    ▼
                                  </span>
                                </button>
                                {isOpen ? (
                                  <div className="space-y-1.5 border-t border-slate-200/70 bg-slate-50/60 px-2.5 py-2">
                                    {detailCols.map((col) => {
                                      const label = col.kind === "textbookCombined"
                                        ? col.displayLabel
                                        : String(col.header || "").trim() || `Column ${col.colIndex + 1}`;
                                      const headerName = col.kind === "normal" ? normalizeHeaderName(col.header || "") : "";
                                      // Label on the left, control on the right; Remarks needs the full width.
                                      const stacked = headerName === "remarks";
                                      const control = col.kind === "textbookCombined" ? renderTextbookContent(col) : renderCellContent(col);
                                      return (
                                        <div
                                          key={col.kind === "textbookCombined" ? `tb-${col.colIndexEn}` : `c-${col.colIndex}`}
                                          className={stacked ? "flex flex-col gap-0.5" : "flex items-center gap-2"}
                                        >
                                          <span
                                            className={`text-[11px] font-semibold uppercase tracking-wide text-slate-500 ${
                                              stacked ? "" : "min-w-0 flex-1"
                                            }`}
                                          >
                                            {label}
                                          </span>
                                          <div
                                            className={`min-w-0 ${
                                              stacked
                                                ? "[&_input]:w-full [&_input]:max-w-full [&_select]:w-full [&_select]:max-w-full [&_textarea]:w-full [&_textarea]:max-w-full"
                                                : "w-[52%] shrink-0 [&_input]:w-full [&_input]:max-w-full [&_input]:min-w-0 [&_select]:w-full [&_select]:max-w-full [&_select]:min-w-0 [&_textarea]:w-full [&_textarea]:max-w-full"
                                            }`}
                                          >
                                            {control}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                        </>
                        )}
                    </>
                    );
                  })()}
                </div>

                {canEditCutOff && activeProgressSheet?.name === F6_BY_YEARS_SHEET ? (
                  <div className="flex shrink-0 flex-wrap gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
                    <button
                      type="button"
                      onClick={addF6ByYearsYear}
                      className="rounded-md bg-[#1d76c2] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90"
                    >
                      + Add Year
                    </button>
                  </div>
                ) : null}

                {activeLegendEntries.length > 0 ? (
                  <div className="shrink-0 overflow-x-auto border-t border-slate-200 bg-slate-50 px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                      {activeLegendEntries.map((entry) => (
                        <span key={entry.key} className="inline-flex items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-md px-2.5 py-1 text-xs font-bold tracking-wide shadow-sm ${getProgressLevelLegendPillClass(entry.key)}`}
                          >
                            {entry.label}
                          </span>
                          {entry.description ? (
                            <span className="font-normal text-slate-600">{entry.description}</span>
                          ) : null}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
                </fieldset>

                <div className="sticky bottom-0 z-40 flex shrink-0 overflow-x-auto rounded-b-xl border-t border-slate-300 bg-[#eef2f6] shadow-[0_-4px_12px_rgba(15,23,42,0.08)]">
                  {progressSheets.map((tabSheet) => {
                    const isActive = tabSheet.name === activeSheetName;
                    return (
                      <button
                        key={tabSheet.name}
                        type="button"
                        onClick={() => setActiveSheetName(tabSheet.name)}
                        className={`shrink-0 border-r border-slate-300 px-4 py-2 text-sm font-semibold transition ${
                          isActive
                            ? "bg-[#1d76c2] text-white"
                            : "bg-[#eef2f6] text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {tabSheet.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {mockCatalogEditor ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-lg font-bold text-slate-900">
                {mockCatalogEditor === "year" ? "Edit Year" : "Edit Set"}
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                {mockCatalogEditor === "year"
                  ? "Add, edit, or delete. Saved list is sorted by year."
                  : "Add, edit, or delete. Saved list is sorted A–Z."}
              </p>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-auto px-5 py-4">
              {mockSetDraft.map((label, index) => (
                <div key={`mock-set-${index}`} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => {
                      const nextValue = e.target.value;
                      setMockSetDraft((prev) => prev.map((item, i) => (i === index ? nextValue : item)));
                    }}
                    className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => setMockSetDraft((prev) => prev.filter((_, i) => i !== index))}
                    className="shrink-0 rounded-md border border-red-200 px-2 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setMockSetDraft((prev) => [...prev, ""])}
                className="rounded-md bg-[#1d76c2] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90"
              >
                {mockCatalogEditor === "year" ? "+ Add Year" : "+ Add Set"}
              </button>
              {mockSetSaveError ? <p className="text-sm text-red-700">{mockSetSaveError}</p> : null}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4">
              <button
                type="button"
                onClick={() => setMockCatalogEditor(null)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mockSetSaving}
                onClick={() => {
                  const editingYear = mockCatalogEditor === "year";
                  const labels = editingYear
                    ? normalizeMockYearLabels(mockSetDraft)
                    : normalizeMockSetLabels(mockSetDraft);
                  if (!labels.length) {
                    setMockSetSaveError(editingYear ? "至少要保留一個 Year。" : "至少要保留一個 Set。");
                    return;
                  }
                  setMockSetSaving(true);
                  setMockSetSaveError("");
                  void (async () => {
                    try {
                      const res = await fetch("/api/student-progress/mock-sets", {
                        method: "PUT",
                        credentials: "same-origin",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(editingYear ? { years: labels } : { labels }),
                      });
                      const body = (await res.json()) as {
                        ok?: boolean;
                        labels?: unknown;
                        years?: unknown;
                        error?: string;
                      };
                      if (!res.ok || !body.ok) {
                        setMockSetSaveError(body.error || "儲存失敗");
                        return;
                      }
                      if (editingYear) {
                        const saved = normalizeMockYearLabels(body.years);
                        setMockYearOptions(saved.length ? saved : labels);
                      } else {
                        const saved = normalizeMockSetLabels(body.labels);
                        setMockSetOptions(saved.length ? saved : labels);
                      }
                      setMockCatalogEditor(null);
                    } catch {
                      setMockSetSaveError("儲存失敗");
                    } finally {
                      setMockSetSaving(false);
                    }
                  })();
                }}
                className="rounded-md bg-[#1d76c2] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {mockSetSaving ? "儲存中…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
