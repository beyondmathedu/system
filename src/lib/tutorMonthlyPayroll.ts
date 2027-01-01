import type { TutorMonthLessonRow } from "@/lib/roomScheduleAggregate";
import { canonicalScheduleTimeLabel } from "@/lib/dayTimetableShared";
import { formatDateSlash, weekdayCnParen } from "@/lib/yearScheduleCore";

export type TutorMonthLessonRowWithPay = TutorMonthLessonRow & {
  hours: number;
  subtotal: number;
};

export const ZERO_ATTENDANCE_GUARANTEE_STUDENT_ID = "__zero_attendance_guarantee__";
export const ZERO_ATTENDANCE_GUARANTEE_LABEL = "No students attended (0 · Single rate)";

export const MANUAL_GUARANTEE_STUDENT_ID = "__manual_guarantee__";
export const MANUAL_GUARANTEE_LABEL = "Manual guarantee (0 · Single)";

function normalizePayTimeKey(time: string): string {
  return time.trim().toLowerCase().replace(/\s+/g, " ");
}

function sortTimeFromDisplay(time: string): string {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(time.trim());
  if (!m) return time.padStart(5, "0");
  let h = Number(m[1]);
  const min = m[2];
  const ap = m[3].toUpperCase();
  if (ap === "PM" && h !== 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${min}`;
}

export function tutorMonthDateTimeKey(dateIso: string, time: string): string {
  return `${dateIso}|||${normalizePayTimeKey(canonicalScheduleTimeLabel(time))}`;
}

export type ManualGuaranteeSource = {
  id: string;
  dateIso: string;
  time: string;
};

/**
 * Append admin manual 0·Single rows. Skips when the same date+time already has a
 * pay row (attended student or auto zero-attendance guarantee) so existing pay
 * logic is unchanged and Single is never double-counted.
 */
export function mergeManualTutorGuarantees(
  rows: TutorMonthLessonRow[],
  manuals: ManualGuaranteeSource[],
): TutorMonthLessonRow[] {
  if (!manuals.length) return rows;
  const occupied = new Set(rows.map((r) => tutorMonthDateTimeKey(r.dateIso, r.time)));
  const out = [...rows];
  for (const m of manuals) {
    const dateIso = String(m.dateIso ?? "").trim().slice(0, 10);
    const time = canonicalScheduleTimeLabel(String(m.time ?? ""));
    if (!dateIso || !time) continue;
    const k = tutorMonthDateTimeKey(dateIso, time);
    if (occupied.has(k)) continue;
    occupied.add(k);
    out.push({
      rowKey: `manual-guarantee:${m.id}`,
      studentId: MANUAL_GUARANTEE_STUDENT_ID,
      studentName: MANUAL_GUARANTEE_LABEL,
      grade: "",
      dateIso,
      dateDisplay: formatDateSlash(dateIso),
      weekdayDisplay: weekdayCnParen(dateIso),
      time,
      room: "—",
      lessonType: "保底",
      note: "",
      attended: false,
      sortTime: sortTimeFromDisplay(time),
      zeroAttendanceGuarantee: true,
      manualGuarantee: true,
      manualGuaranteeId: m.id,
    });
  }
  return out;
}

/** date + time + room — one classroom session for zero-attendance guarantee. */
export function tutorMonthSlotKey(dateIso: string, time: string, room: string): string {
  return `${dateIso}|||${normalizePayTimeKey(time)}|||${String(room ?? "").trim().toLowerCase()}`;
}

/**
 * A `取消` row whose student was moved away from this original date is not an
 * actively rostered lesson for the tutor. Excluding these rows prevents a fully
 * rescheduled-away slot (e.g. holiday early dismissal where nobody attends and
 * no tutor is present) from minting a 0·Single guarantee from a room-slot or
 * schedule-rule tutor default. Rows hidden by a student inactive/graduated
 * visibility period are likewise not actively rostered.
 *
 * `Pending makeup` (student on leave, makeup not yet scheduled) is deliberately
 * NOT treated as cancelled-away — the tutor is still rostered and guaranteed.
 */
function isRescheduledAwayCancelledRow(
  r: TutorMonthLessonRow,
  makeupFromDatesByStudentId?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (r._hiddenFromPeriods) return true;
  if (r.lessonType !== "取消") return false;
  const dates = makeupFromDatesByStudentId?.get(r.studentId) ?? r._makeupFromDates;
  return Boolean(dates?.has(r.dateIso));
}

/**
 * A cancelled/moved original row whose tutor came ONLY from a stale slot/date
 * override (rescheduled away) must not mint a 0·Single guarantee for that tutor.
 *
 * Legitimate leave guarantees still pass:
 *   - `Pending makeup` rows (no slot key override needed)
 *   - cancelled originals whose tutor resolves from the Room Slot Tutor default
 *     or the student's own recurring schedule rule (no `slot:` / date override)
 */
function isRescheduledAwaySlotCandidate(
  r: TutorMonthLessonRow,
  makeupFromDatesByStudentId?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (r.lessonType !== "取消") return false;
  const dates = makeupFromDatesByStudentId?.get(r.studentId) ?? r._makeupFromDates;
  if (!dates?.has(r.dateIso)) return false;

  const overrides = r._overrides;
  // No overrides means tutor came from room-slot / rule default → legitimate.
  if (!overrides || Object.keys(overrides).length === 0) return false;

  const rowIdTail = String(r.rowKey ?? "").split(":").pop() ?? "";
  const cancelledMatch = /^cancelled-([^:]*?)-(\d{4}-\d{2}-\d{2})-/.exec(rowIdTail);
  const slotIdFromRowKey = cancelledMatch
    ? cancelledMatch[1]
    : String(r.rowKey ?? "").split(":")[1] ?? "";
  const slotRuleId =
    r._scheduleRuleId && r._scheduleRuleId !== slotIdFromRowKey
      ? r._scheduleRuleId
      : slotIdFromRowKey;
  const hasSlotOverride = Boolean(slotRuleId && `slot:${slotRuleId}:${r.dateIso}` in overrides);
  const hasDateOverride = r.dateIso in overrides;
  if (!hasSlotOverride && !hasDateOverride) return false;

  // If the override explicitly names a tutor (the case that caused Pammi's
  // false $180), it is stale for a rescheduled-away slot.
  const effectiveOverride = hasSlotOverride
    ? overrides[`slot:${slotRuleId}:${r.dateIso}`]
    : overrides[r.dateIso];
  if (effectiveOverride && typeof effectiveOverride === "object") {
    return Boolean(String((effectiveOverride as { tutor?: unknown }).tutor ?? "").trim());
  }
  return false;
}

/**
 * From tutor-matched scheduled lessons (tutor = room/student/time assignment):
 * keep only per-lesson attended ticks; if a past/today date+time+room has a tutor
 * but every student in that slot is unticked, emit one Single-rate guarantee row.
 */
export function materializeTutorMonthPayRows(
  candidates: TutorMonthLessonRow[],
  todayIso: string,
  makeupFromDatesByStudentId?: ReadonlyMap<string, ReadonlySet<string>>,
): TutorMonthLessonRow[] {
  const today = String(todayIso ?? "").trim();
  const bySlot = new Map<string, TutorMonthLessonRow[]>();
  for (const r of candidates) {
    if (r.zeroAttendanceGuarantee) continue;
    const k = tutorMonthSlotKey(r.dateIso, r.time, r.room);
    const list = bySlot.get(k) ?? [];
    list.push(r);
    bySlot.set(k, list);
  }

  const out: TutorMonthLessonRow[] = [];
  for (const [, list] of bySlot) {
    // Exclude students whose original lesson was rescheduled away from this slot.
    // If nobody remains rostered here, no tutor turned up and no guarantee applies.
    const rostered = list.filter(
      (r) => !isRescheduledAwayCancelledRow(r, makeupFromDatesByStudentId),
    );
    if (rostered.length === 0) continue;
    const attended = rostered.filter((r) => r.attended);
    if (attended.length > 0) {
      out.push(...attended);
      continue;
    }
    const sample = rostered[0];
    if (!sample) continue;
    if (!today || sample.dateIso > today) continue;
    // A rescheduled-away original slot must never pay a 0·Single guarantee on a
    // stale tutor override (room-slot default may still be the actual tutor).
    if (list.every((r) => isRescheduledAwaySlotCandidate(r, makeupFromDatesByStudentId))) {
      continue;
    }
    out.push({
      rowKey: `guarantee:${tutorMonthSlotKey(sample.dateIso, sample.time, sample.room)}`,
      studentId: ZERO_ATTENDANCE_GUARANTEE_STUDENT_ID,
      studentName: ZERO_ATTENDANCE_GUARANTEE_LABEL,
      grade: "",
      dateIso: sample.dateIso,
      dateDisplay: sample.dateDisplay,
      weekdayDisplay: sample.weekdayDisplay,
      time: sample.time,
      room: sample.room,
      lessonType: sample.lessonType,
      note: "",
      attended: false,
      sortTime: sample.sortTime,
      zeroAttendanceGuarantee: true,
    });
  }
  return out;
}

/** 來自 latest_tutor_rates／Tutor 頁 */
export type TutorPayRates = {
  junior: number;
  senior: number;
  single: number;
};

type Band = "junior" | "senior";

/** 初中／高中；無法辨識時視為初中（標準代碼 F1~F6） */
export function classifyGradeBand(grade: string): Band {
  const raw = grade.trim();
  if (!raw) return "junior";
  const g = raw.replace(/\s+/g, "");

  const compact = g.toUpperCase().replace(/\./g, "");
  const fm = /^F([1-6])$/i.exec(compact);
  if (fm) {
    const n = Number(fm[1]);
    if (n <= 3) return "junior";
    if (n <= 6) return "senior";
  }
  const p = /^P([1-6])$/i.exec(compact);
  if (p) return "junior";

  if (/^小[一二三四五六]$/.test(g)) return "junior";

  return "junior";
}

/** 無年級／無法辨識：排序時排最後（不拿多人第一席位金額） */
const GRADE_RANK_UNKNOWN = 9999;

/**
 * 年級權重（越大 = 年級越高），用於多人時段決定誰拿「第一席位」金額。
 * 小學 1–6 低於 F1~F6（7–12）；無法辨識時為 {@link GRADE_RANK_UNKNOWN}（排最後）。
 */
export function gradeRank(grade: string): number {
  const raw = grade.trim();
  if (!raw) return GRADE_RANK_UNKNOWN;
  const g = raw.replace(/\s+/g, "");
  const zhDigit: Record<string, number> = {
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
  };

  const siu = /^小([一二三四五六])$/.exec(g);
  if (siu) return zhDigit[siu[1]] ?? 0;

  const compact = g.toUpperCase().replace(/\./g, "");
  const fm = /^F([1-6])$/i.exec(compact);
  if (fm) return 6 + Number(fm[1]);

  const p = /^P([1-6])$/i.exec(compact);
  if (p) return Number(p[1]);

  return GRADE_RANK_UNKNOWN;
}

function bandRate(band: Band, rates: TutorPayRates): number {
  return band === "senior" ? rates.senior : rates.junior;
}

/**
 * 同一時段：1 人＝單人價；2 人起第一位＝firstSeatAmount，其餘依初中／高中價。
 * 排序：年級最低者拿「第一席位」金額；同年級則依學號。
 */
function allocateSlotSubtotals(bands: Band[], rates: TutorPayRates, firstSeatAmount: number): number[] {
  const n = bands.length;
  if (n === 0) return [];
  if (n === 1) return [rates.single];
  return bands.map((band, i) => (i === 0 ? firstSeatAmount : bandRate(band, rates)));
}

/** 與 parseLessonHours 共用：還原課表字串裡的起迄時間（12h 制顯示用） */
function parseHmTo24(h: number, m: number, apRaw?: string): { h24: number; m: number } {
  let hh = h;
  const apu = (apRaw ?? "").toLowerCase().replace(/\./g, "");
  if (apu.includes("p")) hh = hh === 12 ? 12 : hh + 12;
  if (apu.includes("a") && apu.includes("m") && hh === 12) hh = 0;
  return { h24: hh, m };
}

function parseHmDecimal(h: number, m: number, apRaw?: string): number {
  const { h24, m: mm } = parseHmTo24(h, m, apRaw);
  return h24 + mm / 60;
}

function normalizeLessonTimeRaw(t: string): string {
  return t
    .trim()
    .replace(/\s*->\s*/gi, " – ")
    .replace(/(a\.m\.|p\.m\.)\s*\.\s*(?=[-–—~至到])/gi, "$1 ")
    .replace(/\s+/g, " ");
}

function tryMatchTimeRange(t: string): RegExpExecArray | null {
  const apSuffix = String.raw`(a\.m\.|p\.m\.|AM|PM|am|pm)?`;
  const between = String.raw`\s*\.?\s*[-–—~至到]\s*`;
  const variants = [t, normalizeLessonTimeRaw(t), normalizeLessonTimeRaw(t).replace(/\s+/g, "")];
  for (const v of variants) {
    const spaced = new RegExp(
      String.raw`(\d{1,2}):(\d{2})\s*${apSuffix}${between}(\d{1,2}):(\d{2})\s*${apSuffix}`,
      "i",
    ).exec(v);
    if (spaced) return spaced;
    const glued = new RegExp(
      String.raw`(\d{1,2}):(\d{2})${apSuffix}[-–—~至到](\d{1,2}):(\d{2})${apSuffix}`,
      "i",
    ).exec(v.replace(/\s+/g, ""));
    if (glued) return glued;
  }
  return null;
}

function formatClock24En(h24: number, m: number): string {
  const d = new Date(Date.UTC(2000, 0, 1, h24 % 24, m, 0));
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }).format(d);
}

/** 課表常只存單一「4:30 PM」；24h「16:30」亦支援 */
function tryParseSingleClock(t: string): { h24: number; m: number } | null {
  const s = t.trim();
  if (!s || s === "待定") return null;
  const apSuffix = String.raw`(a\.m\.|p\.m\.|AM|PM|am|pm)?`;
  const withAp = new RegExp(String.raw`^(\d{1,2}):(\d{2})\s*${apSuffix}\s*$`, "i").exec(s);
  if (withAp) {
    return parseHmTo24(Number(withAp[1]), Number(withAp[2]), withAp[3]);
  }
  const h24m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (h24m) {
    const h = Number(h24m[1]);
    const mm = Number(h24m[2]);
    if (h >= 0 && h < 24 && mm >= 0 && mm < 60) return { h24: h, m: mm };
  }
  return null;
}

function addHoursToClock(h24: number, m: number, dh: number): { h24: number; m: number } {
  const totalMin = h24 * 60 + m + Math.round(dh * 60);
  const wrapped = ((totalMin % (24 * 60)) + (24 * 60)) % (24 * 60);
  return { h24: Math.floor(wrapped / 60), m: wrapped % 60 };
}

/**
 * 導師月表「時間」欄：正規化為「4:30 PM – 6:00 PM」。
 * - 若字串已是區間則直接格式化；
 * - 若只有開始時間（與課表預設一致），用 **hours** 推算結束時間。
 */
export function formatLessonTimeRangeLine(rawTime: string, hours: number): string | null {
  const range = tryMatchTimeRange(rawTime);
  if (range) {
    const a = parseHmDecimal(Number(range[1]), Number(range[2]), range[3]);
    const b = parseHmDecimal(Number(range[4]), Number(range[5]), range[6]);
    const d = Math.abs(b - a);
    if (d < 0.25 || d > 6) return null;
    const s = parseHmTo24(Number(range[1]), Number(range[2]), range[3]);
    const e = parseHmTo24(Number(range[4]), Number(range[5]), range[6]);
    return `${formatClock24En(s.h24, s.m)} – ${formatClock24En(e.h24, e.m)}`;
  }

  const start = tryParseSingleClock(rawTime);
  if (start && hours > 0 && hours <= 8) {
    const end = addHoursToClock(start.h24, start.m, hours);
    return `${formatClock24En(start.h24, start.m)} – ${formatClock24En(end.h24, end.m)}`;
  }

  return null;
}

/** 例：1.5 hr period（與時數欄數字一致） */
export function formatLessonHoursPeriodLabel(hours: number): string {
  const x = Math.round(hours * 100) / 100;
  let s: string;
  if (Number.isInteger(x)) s = String(x);
  else if (Math.abs(x * 10 - Math.round(x * 10)) < 1e-9) s = x.toFixed(1);
  else s = x.toFixed(2);
  return `${s} hr period`;
}

export function parseLessonHours(time: string): number {
  const t = time.trim();
  if (!t) return 1.5;

  const range = tryMatchTimeRange(t);
  if (range) {
    const a = parseHmDecimal(Number(range[1]), Number(range[2]), range[3]);
    const b = parseHmDecimal(Number(range[4]), Number(range[5]), range[6]);
    const d = Math.abs(b - a);
    if (d >= 0.25 && d <= 6) return Math.round(d * 100) / 100;
  }

  return 1.5;
}

function payGroupKey(dateIso: string, time: string): string {
  return `${dateIso}|||${time.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

function sortRowsInPayGroup(rows: TutorMonthLessonRow[]): TutorMonthLessonRow[] {
  return [...rows].sort((a, b) => {
    const ra = gradeRank(a.grade);
    const rb = gradeRank(b.grade);
    if (ra !== rb) return ra - rb;
    return a.studentId.localeCompare(b.studentId);
  });
}

export function enrichTutorMonthRowsWithPay(
  rows: TutorMonthLessonRow[],
  rates: TutorPayRates,
  multiStudentFirstAmount: number,
): { rowsWithPay: TutorMonthLessonRowWithPay[]; monthTotal: number } {
  const bandCache = new Map<string, Band>();
  function bandOf(grade: string): Band {
    let b = bandCache.get(grade);
    if (b === undefined) {
      b = classifyGradeBand(grade);
      bandCache.set(grade, b);
    }
    return b;
  }

  const hoursCache = new Map<string, number>();
  function hoursOf(time: string): number {
    let h = hoursCache.get(time);
    if (h === undefined) {
      h = parseLessonHours(time);
      hoursCache.set(time, h);
    }
    return h;
  }

  const groups = new Map<string, TutorMonthLessonRow[]>();
  const guaranteeRows: TutorMonthLessonRow[] = [];
  for (const r of rows) {
    if (r.zeroAttendanceGuarantee) {
      guaranteeRows.push(r);
      continue;
    }
    const k = payGroupKey(r.dateIso, r.time);
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }

  const subtotalByRowKey = new Map<string, number>();
  for (const [, groupRows] of groups) {
    const sorted = sortRowsInPayGroup(groupRows);
    const bands = sorted.map((r) => bandOf(r.grade));
    const amounts = allocateSlotSubtotals(bands, rates, multiStudentFirstAmount);
    sorted.forEach((r, i) => {
      subtotalByRowKey.set(r.rowKey, amounts[i] ?? 0);
    });
  }
  for (const r of guaranteeRows) {
    // One classroom session with 0 ticks → Single Student Rate (never merged into multi-student pay).
    subtotalByRowKey.set(r.rowKey, rates.single);
  }

  let monthTotal = 0;
  const rowsWithPay: TutorMonthLessonRowWithPay[] = rows.map((r) => {
    const hours = hoursOf(r.time);
    const subtotal = subtotalByRowKey.get(r.rowKey) ?? 0;
    monthTotal += subtotal;
    return { ...r, hours, subtotal };
  });

  return { rowsWithPay, monthTotal };
}
