import { PENDING_MAKEUP_TYPE_LABEL } from "@/lib/pendingMakeup";
import { canonicalScheduleRoomLabel } from "@/lib/dayTimetableShared";
import {
  LESSON_OVERRIDE_EXTRA_ID_PREFIX,
  LESSON_OVERRIDE_RESCHEDULE_ID_PREFIX,
  readLessonOverrideField,
} from "@/lib/lessonDayOverrides";

const BARE_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 平日規則：同一 effectiveDate 為一版課表；較新生效日取代舊版（非按星期几疊加）。 */

/** Map Mon/Monday/星期一 → 一 for schedule row expansion. */
export function normalizeScheduleWeekday(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (["一", "二", "三", "四", "五", "六", "日"].includes(s)) return s;
  if (s.startsWith("星期")) {
    const c = s.slice(2, 3);
    if (["一", "二", "三", "四", "五", "六", "日"].includes(c)) return c;
  }
  const lower = s.toLowerCase();
  if (lower === "mon" || lower === "monday") return "一";
  if (lower === "tue" || lower === "tuesday") return "二";
  if (lower === "wed" || lower === "wednesday") return "三";
  if (lower === "thu" || lower === "thursday") return "四";
  if (lower === "fri" || lower === "friday") return "五";
  if (lower === "sat" || lower === "saturday") return "六";
  if (lower === "sun" || lower === "sunday") return "日";
  return s;
}

export type LessonScheduleVersionRule = {
  effectiveDate: string;
  weekday: string;
  createdAt?: number;
  id?: string;
};

export type LessonScheduleSlotRule = LessonScheduleVersionRule & {
  time: string;
  room: string;
  tutor?: string;
};

export function scheduleSlotKey(rule: { weekday: string; time: string; room: string }): string {
  const weekday = normalizeScheduleWeekday(rule.weekday);
  return `${weekday}|${String(rule.time).trim()}|${canonicalScheduleRoomLabel(rule.room)}`;
}

/** Stable React list key — unique even when legacy patch ids collide across weekdays. */
export function scheduleRecordRowKey(rule: {
  id?: string;
  effectiveDate?: string;
  weekday: string;
  time: string;
  room: string;
}): string {
  const id = String(rule.id ?? "").trim();
  const slot = scheduleSlotKey(rule);
  const eff = String(rule.effectiveDate ?? "").trim();
  return id ? `${id}|${slot}|${eff}` : `${slot}|${eff}`;
}

const WEEKDAY_ID_TOKEN: Record<string, string> = {
  日: "0",
  一: "1",
  二: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
};

/** ASCII token for rule ids (avoids stripping Chinese weekdays to `_`). */
export function scheduleRuleSlotIdToken(rule: {
  weekday: string;
  time: string;
  room: string;
}): string {
  const wd =
    WEEKDAY_ID_TOKEN[normalizeScheduleWeekday(rule.weekday)] ??
    normalizeScheduleWeekday(rule.weekday);
  const time = String(rule.time).trim().replace(/[^a-zA-Z0-9]/g, "_");
  const room = canonicalScheduleRoomLabel(rule.room).replace(/[^a-zA-Z0-9]/g, "_");
  return `wd${wd}-${time}-${room}`;
}

/**
 * Fix records that share the same `id` but represent different weekday/time/room slots.
 * (Legacy May 2026 tutor patch ids stripped Chinese weekdays, causing collisions.)
 */
export function repairCollidingScheduleRuleIds<T extends LessonScheduleSlotRule>(
  rules: T[],
): { rules: T[]; repairedCount: number } {
  const seenIds = new Set<string>();
  const out: T[] = [];
  let repairedCount = 0;

  for (const r of rules) {
    const id = String(r.id ?? "").trim();
    if (!id) {
      out.push(r);
      continue;
    }

    if (!seenIds.has(id)) {
      seenIds.add(id);
      out.push(r);
      continue;
    }

    const existing = out.find((x) => x.id === id);
    if (existing && scheduleSlotKey(existing) === scheduleSlotKey(r)) {
      const idx = out.indexOf(existing);
      if (idx >= 0) out[idx] = pickPreferredDuplicateScheduleRule(existing, r);
      continue;
    }

    const token = scheduleRuleSlotIdToken(r);
    let newId = `${id}__${token}`;
    let suffix = 2;
    while (seenIds.has(newId)) {
      newId = `${id}__${token}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(newId);
    out.push({ ...r, id: newId });
    repairedCount += 1;
  }

  return { rules: out, repairedCount };
}

export type DuplicateScheduleRuleGroup<T extends LessonScheduleSlotRule> = {
  effectiveDate: string;
  weekday: string;
  time: string;
  room: string;
  rules: T[];
  keep: T;
  remove: T[];
};

export function findDuplicateScheduleRuleGroups<T extends LessonScheduleSlotRule>(
  rules: T[],
): DuplicateScheduleRuleGroup<T>[] {
  const byVersion = new Map<string, T[]>();
  for (const r of rules) {
    const list = byVersion.get(r.effectiveDate) ?? [];
    list.push(r);
    byVersion.set(r.effectiveDate, list);
  }
  const groups: DuplicateScheduleRuleGroup<T>[] = [];
  for (const [effectiveDate, list] of byVersion) {
    const bySlot = new Map<string, T[]>();
    for (const r of list) {
      const key = scheduleSlotKey(r);
      const slotList = bySlot.get(key) ?? [];
      slotList.push(r);
      bySlot.set(key, slotList);
    }
    for (const slotRules of bySlot.values()) {
      if (slotRules.length <= 1) continue;
      const keep = slotRules.reduce((best, r) => pickPreferredDuplicateScheduleRule(best, r));
      groups.push({
        effectiveDate,
        weekday: slotRules[0].weekday,
        time: slotRules[0].time,
        room: slotRules[0].room,
        rules: slotRules,
        keep,
        remove: slotRules.filter((r) => r.id !== keep.id),
      });
    }
  }
  groups.sort((a, b) => {
    const ed = a.effectiveDate.localeCompare(b.effectiveDate);
    if (ed !== 0) return ed;
    return scheduleSlotKey(a).localeCompare(scheduleSlotKey(b));
  });
  return groups;
}

export function hasDuplicateScheduleSlotInVersion<T extends LessonScheduleSlotRule>(
  rules: T[],
  slot: { effectiveDate: string; weekday: string; time: string; room: string },
  excludeId?: string,
): boolean {
  const key = scheduleSlotKey(slot);
  return rules.some(
    (r) =>
      r.effectiveDate === slot.effectiveDate &&
      scheduleSlotKey(r) === key &&
      (!excludeId || r.id !== excludeId),
  );
}

export function formatScheduleRuleSlotLabel(
  rule: { weekday: string; time: string; room: string; tutor?: string },
  weekdayLabel?: (wd: string) => string,
  formatRoom?: (room: string) => string,
): string {
  const wd = weekdayLabel ? weekdayLabel(rule.weekday) : rule.weekday;
  const tutor = String(rule.tutor ?? "").trim();
  const room = formatRoom ? formatRoom(rule.room) : rule.room;
  return `${wd} ${rule.time} · ${room}${tutor ? ` · ${tutor}` : ""}`;
}

/** 同版本內：同一星期几＋時間＋房間只保留一條（優先有導師、較新）。 */
export function dedupeScheduleRulesByWeekdaySlot<T extends LessonScheduleSlotRule>(rules: T[]): T[] {
  const slotMap = new Map<string, T>();
  for (const r of rules) {
    const key = scheduleSlotKey(r);
    const existing = slotMap.get(key);
    if (!existing) {
      slotMap.set(key, r);
      continue;
    }
    slotMap.set(key, pickPreferredDuplicateScheduleRule(existing, r));
  }
  return [...slotMap.values()];
}

function pickPreferredDuplicateScheduleRule<T extends LessonScheduleSlotRule>(a: T, b: T): T {
  const aTutor = String(a.tutor ?? "").trim();
  const bTutor = String(b.tutor ?? "").trim();
  if (aTutor && !bTutor) return a;
  if (bTutor && !aTutor) return b;
  return Number(b.createdAt ?? 0) >= Number(a.createdAt ?? 0) ? b : a;
}

/** 按 effectiveDate 分組去重，回傳整理後列表與刪除條數。 */
export function pruneDuplicateScheduleRules<T extends LessonScheduleSlotRule>(
  rules: T[],
): { rules: T[]; removedCount: number } {
  const byVersion = new Map<string, T[]>();
  for (const r of rules) {
    const list = byVersion.get(r.effectiveDate) ?? [];
    list.push(r);
    byVersion.set(r.effectiveDate, list);
  }
  const kept: T[] = [];
  let removedCount = 0;
  for (const list of byVersion.values()) {
    const deduped = dedupeScheduleRulesByWeekdaySlot(list);
    removedCount += list.length - deduped.length;
    kept.push(...deduped);
  }
  kept.sort((a, b) => {
    const ed = a.effectiveDate.localeCompare(b.effectiveDate);
    if (ed !== 0) return ed;
    return Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0);
  });
  return { rules: kept, removedCount };
}

/** 當日適用的課表版本（<= dateIso 的最晚 effectiveDate）。 */
export function getActiveScheduleVersionDate(
  rules: Array<{ effectiveDate: string }>,
  dateIso: string,
): string | null {
  let latest = "";
  for (const r of rules) {
    if (r.effectiveDate <= dateIso && r.effectiveDate > latest) {
      latest = r.effectiveDate;
    }
  }
  return latest || null;
}

/**
 * 建立一個新課表版本（生效日 = effectiveDate）時，要承接上一個版本的規則。
 *
 * 資料庫現況：同一 effectiveDate 為一版課表；較新生效日取代舊版（非按星期几疊加）。
 * 即是說，新版本係「該生效日起生效嘅完整課表快照」，唔係增量。
 *
 * 但實務上管理介面係「由上一版加一格」咁用：如果新版本淨係得新加嗰一條，
 * 舊版所有時段就會喺新生效日之後全部消失（172/172 有多於一格嘅學生都會失去其餘課堂）。
 * 所以新增版本時要把上一版嘅規則一併帶過去。
 *
 * 取代規則：同星期几＋時間（房間可變）視為同一格，新嗰條取代舊嗰條；
 * 例如 2026-05-01 五 04:30 PM/Hope → 2026-06-01 五 04:30 PM/M前 呢類實際資料。
 * 同一星期几可以有多過一格不同時間（實測資料確實有），所以唔係按星期几取代。
 *
 * 規則 id：每版獨立（實測資料 id 都帶生效日 suffix，例如 `...-0501` / `...-0601`）。
 * 沿用上一版規則時要換新 id，否則 `repairCollidingScheduleRuleIds` 會當成重複規則，
 * 令舊版嗰條被靜靜刪走（規則跌到得返新版本）。
 */
export function buildScheduleVersionWithCarryForward<T extends LessonScheduleSlotRule>(
  existingRules: T[],
  newRules: Array<
    Omit<LessonScheduleSlotRule, "effectiveDate" | "createdAt"> & {
      effectiveDate?: string;
      id?: string;
      createdAt?: number;
    }
  >,
  effectiveDate: string,
): T[] {
  const target = String(effectiveDate ?? "").trim();
  if (!target) return existingRules;

  // 同一生效日 = 編輯現有版本：保留該版本其他規則，只係合併新嗰條。
  const sameVersion = existingRules.filter((r) => r.effectiveDate === target);
  const others = existingRules.filter((r) => r.effectiveDate !== target);

  // 上一個版本（< target 最晚生效日）嘅規則；即係新生效日之前嘅最後一版。
  const previousVersionDate = getActiveScheduleVersionDate(others, target);
  const previousRules = previousVersionDate
    ? others.filter((r) => r.effectiveDate === previousVersionDate)
    : [];

  // 承接：上一版規則搬到新生效日，但換上新 id（每版獨立）。
  const carried: T[] = previousRules.map((r) => ({
    ...r,
    effectiveDate: target,
    id: scheduleRuleIdForVersion(r, target),
  }));
  // 同一格 = 星期几＋時間（房間可變）。
  const carriedBySlot = new Map(carried.map((r) => [scheduleWeekdayTimeKey(r), r]));

  const added: T[] = [];
  for (const r of newRules) {
    const slotKey = scheduleWeekdayTimeKey(r);
    const existing = carriedBySlot.get(slotKey);
    if (existing) {
      // 同一格：當作取代，保留承接規則嘅新 id（唔會撞 id）。
      const idx = carried.findIndex((c) => scheduleWeekdayTimeKey(c) === slotKey);
      if (idx >= 0) {
        carried[idx] = {
          ...existing,
          ...r,
          effectiveDate: target,
          id: existing.id ?? r.id,
          createdAt: r.createdAt ?? existing.createdAt,
        } as T;
      }
      continue;
    }
    added.push({ ...r, effectiveDate: target } as T);
  }

  // 編輯現有版本：原本該版本嘅規則 + 新增嗰條（同格取代）。
  const mergedSameVersion = mergeRulesIntoVersion(sameVersion, added);
  if (sameVersion.length > 0) {
    return [...others, ...mergedSameVersion];
  }

  return [...others, ...carried, ...added];
}

/**
 * 由上一版規則 id 推導新版本 id。
 *
 * 實測資料用 `...-MMDD` suffix 標明生效日（例如 `may26-tutor-00040-_|06_00_PM|B-0501`
 * → `...-0601`），所以沿用同一格式：保留 base id，只換生效日 suffix。
 * id 冇 suffix 嘅（timestamp 形式）就加返一個，避免同上一版撞 id。
 *
 * ⚠️ MMDD suffix 唔帶年份，所以 2026-06-01 同 2027-06-01 會產生**同一個** id
 * （例如 `xxx-B-0601`），`repairCollidingScheduleRuleIds` 會當成重複規則，令舊版嗰條被靜靜刪走
 * （規則跌到得返新版本，即係隔年嘅課表會消失）。
 * 所以呢度要保留年份：suffix 用 `YYMMDD`，並且沿用 base id 已經有嘅年份前綴。
 */
export function scheduleRuleIdForVersion(
  rule: { id?: string; weekday: string; time: string; room: string },
  effectiveDate: string,
): string {
  const base = String(rule.id ?? "").trim();
  const suffix = effectiveDateSuffix(effectiveDate);
  if (!base) return `${scheduleRuleSlotIdToken(rule)}-${suffix}`;

  // 已經係新格式（-YYMMDD）：直接換成新生效日嘅 suffix。
  const ymd = /^(.*)-(\d{6})$/.exec(base);
  if (ymd) return `${ymd[1]}-${suffix}`;

  // 舊格式 `-MMDD`（例如 `xxx-B-0501`）：保留 base，但 suffix 要帶年份避免跨年撞 id。
  const md = /^(.*)-(\d{4})$/.exec(base);
  if (md) return `${md[1]}-${suffix}`;

  return `${base}-${suffix}`;
}

/** 生效日 → id suffix（YYMMDD，含年份避免跨年撞 id）。 */
export function effectiveDateSuffix(effectiveDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(effectiveDate ?? "").trim());
  if (!m) return "000000";
  return `${m[1].slice(2)}${m[2]}${m[3]}`;
}

/** 同星期几＋時間 = 同一格課堂（房間可以改）。 */
export function scheduleWeekdayTimeKey(rule: { weekday: string; time: string }): string {
  return `${normalizeScheduleWeekday(rule.weekday)}|${String(rule.time).trim()}`;
}

/** 將新規則合併入同一版本：同星期几＋時間者取代，其餘附加。 */
function mergeRulesIntoVersion<T extends LessonScheduleSlotRule>(
  versionRules: T[],
  newRules: T[],
): T[] {
  if (!newRules.length) return versionRules;
  const merged = [...versionRules];
  for (const r of newRules) {
    const key = scheduleWeekdayTimeKey(r);
    const idx = merged.findIndex((c) => scheduleWeekdayTimeKey(c) === key);
    if (idx >= 0) {
      merged[idx] = { ...merged[idx], ...r, id: merged[idx].id ?? r.id };
    } else {
      merged.push(r);
    }
  }
  return merged;
}

/** 當日適用的全部規則（同一版本可含同一星期几多個時段）。 */
export function getActiveScheduleRulesForDate<T extends LessonScheduleVersionRule>(
  sortedRulesAsc: T[],
  dateIso: string,
  versionCache?: Map<string, T[]>,
): T[] {
  const versionDate = getActiveScheduleVersionDate(sortedRulesAsc, dateIso);
  if (!versionDate) return [];
  const cached = versionCache?.get(versionDate);
  if (cached) return cached;
  const rules: T[] = [];
  for (const r of sortedRulesAsc) {
    if (r.effectiveDate === versionDate) {
      rules.push(r);
    }
  }
  versionCache?.set(versionDate, rules);
  return rules;
}

/** 當日適用規則；同星期几＋時間＋房間只保留一條（避免重複保存導致雙倍課堂行）。 */
export function getActiveDedupedScheduleRulesForDate<T extends LessonScheduleSlotRule>(
  sortedRulesAsc: T[],
  dateIso: string,
  versionCache?: Map<string, T[]>,
): T[] {
  return dedupeScheduleRulesByWeekdaySlot(
    getActiveScheduleRulesForDate(sortedRulesAsc, dateIso, versionCache),
  );
}

/** 當日各星期几的規則列表（同一星期几可有多條不同時段）。 */
export function buildActiveRulesByWeekdayForDate<T extends LessonScheduleSlotRule>(
  sortedRulesAsc: T[],
  dateIso: string,
  versionCache?: Map<string, T[]>,
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of getActiveDedupedScheduleRulesForDate(sortedRulesAsc, dateIso, versionCache)) {
    const list = map.get(r.weekday) ?? [];
    list.push(r);
    map.set(r.weekday, list);
  }
  return map;
}

/** 讀取 overrides（房間頁／調堂日用 dateIso = toDate；可帶 scheduleRuleId 做 per-slot）。 */
export function readLessonDayOverrideField(
  overrides: Record<string, unknown> | undefined,
  dateIso: string,
  field: "tutor" | "lessonSummary",
  scheduleRuleId?: string | null,
): string {
  const hasSlotId = Boolean(String(scheduleRuleId ?? "").trim());
  // Tutor must stay per-slot (no date-wide smear). Lesson summary may still fall back to a
  // legacy date note until each lesson has its own summary.
  const allowDateFallback = field === "tutor" ? !hasSlotId : true;
  return readLessonOverrideField(
    overrides,
    { dateIso, scheduleRuleId, allowDateFallback },
    field,
  );
}

function isMakeupOrExtraOverrideId(scheduleRuleId?: string | null): boolean {
  const id = String(scheduleRuleId ?? "").trim();
  return (
    id.startsWith(LESSON_OVERRIDE_RESCHEDULE_ID_PREFIX) ||
    id.startsWith(LESSON_OVERRIDE_EXTRA_ID_PREFIX)
  );
}

/** 導師顯示：slot override → Room 時段預設 → 排課規則；Reschedule/Extra 最後先用舊嘅成日 override。 */
export function tutorDisplayForLessonRow(opts: {
  overrides?: Record<string, unknown>;
  dateIso: string;
  scheduleRuleId?: string | null;
  roomSlotTutor?: string;
  scheduleRuleTutor?: string;
  pendingLabel?: string;
}): string {
  const {
    overrides,
    dateIso,
    scheduleRuleId,
    roomSlotTutor,
    scheduleRuleTutor,
    pendingLabel = "待定",
  } = opts;
  const fromOverride = readLessonDayOverrideField(overrides, dateIso, "tutor", scheduleRuleId);
  if (fromOverride) return fromOverride;
  const fromSlot = String(roomSlotTutor ?? "").trim();
  if (fromSlot) return fromSlot;
  const fromRule = String(scheduleRuleTutor ?? "").trim();
  if (fromRule) return fromRule;
  // Reschedule/Extra have no schedule-rule tutor; allow legacy date-wide tutor so Band
  // does not fall through to 待定 when Room Slot Tutor is unset but date override has Li.
  if (isMakeupOrExtraOverrideId(scheduleRuleId)) {
    const legacyDateTutor = readLessonOverrideField(
      overrides,
      { dateIso, allowDateFallback: true },
      "tutor",
    );
    if (legacyDateTutor) return legacyDateTutor;
  }
  return pendingLabel;
}

const REGULAR_ATTENDANCE_KEY_RE = /^regular:([^:]+):(\d{4}-\d{2}-\d{2})$/;

export function parseRegularAttendanceRuleId(attendanceKey: string): string | null {
  const m = REGULAR_ATTENDANCE_KEY_RE.exec(attendanceKey);
  return m ? m[1] : null;
}

/** Remove legacy rule-wide `regular:id` when saving a per-date regular key. */
export function attendanceAfterRegularToggle(
  attendance: Record<string, boolean>,
  attendanceKey: string,
  checked: boolean,
): Record<string, boolean> {
  const next = { ...attendance, [attendanceKey]: checked };
  const m = REGULAR_ATTENDANCE_KEY_RE.exec(attendanceKey);
  if (m) delete next[`regular:${m[1]}`];
  return next;
}

/** 常規課打勾 key（每堂獨立）；兼容舊資料 regular:id 與 dateIso。 */
export function regularLessonAttendanceKey(rule: { id?: string }, dateIso: string): string {
  return rule.id ? `regular:${rule.id}:${dateIso}` : dateIso;
}

export function attendanceAfterRescheduleDelete(
  attendance: Record<string, boolean>,
  entry: {
    id: string;
    fromDate: string;
    fromScheduleRuleId?: string | null;
    fromTime?: string | null;
    fromRoom?: string | null;
  },
): Record<string, boolean> {
  const next = { ...attendance };
  const rescheduleKey = `reschedule:${entry.id}`;
  const wasMarked = Boolean(next[rescheduleKey]);
  delete next[rescheduleKey];

  const slotKey = cancelledOriginalSlotKey({
    baseRuleId: entry.fromScheduleRuleId ?? undefined,
    time: entry.fromTime ?? undefined,
    room: entry.fromRoom ?? undefined,
  });
  delete next[buildCancelledOriginalAttendanceKey(entry.id, entry.fromDate, slotKey)];

  if (!wasMarked) return next;

  const regularKey = entry.fromScheduleRuleId
    ? regularLessonAttendanceKey({ id: entry.fromScheduleRuleId }, entry.fromDate)
    : entry.fromDate;
  return attendanceAfterRegularToggle(next, regularKey, true);
}

export function deleteRescheduleEntryAndAttendance(
  attendance: Record<string, boolean>,
  rescheduleEntries: Array<{
    id: string;
    fromDate: string;
    toDate: string;
    time: string;
    room: string;
    pending?: boolean;
    fromScheduleRuleId?: string;
    fromTime?: string;
    fromRoom?: string;
  }>,
  entryId: string,
): {
  attendance: Record<string, boolean>;
  rescheduleEntries: Array<{
    id: string;
    fromDate: string;
    toDate: string;
    time: string;
    room: string;
    pending?: boolean;
    fromScheduleRuleId?: string;
    fromTime?: string;
    fromRoom?: string;
  }>;
} {
  const targetId = String(entryId);
  const entry = rescheduleEntries.find((e) => String(e.id) === targetId);
  if (!entry) {
    return { attendance: { ...attendance }, rescheduleEntries };
  }

  const nextAttendance = { ...attendance };
  delete nextAttendance[`reschedule:${entry.id}`];
  const slotKey = cancelledOriginalSlotKey({
    baseRuleId: entry.fromScheduleRuleId ?? undefined,
    time: entry.fromTime ?? undefined,
    room: entry.fromRoom ?? undefined,
  });
  delete nextAttendance[buildCancelledOriginalAttendanceKey(entry.id, entry.fromDate, slotKey)];
  return {
    attendance: nextAttendance,
    rescheduleEntries: rescheduleEntries.filter((e) => String(e.id) !== targetId),
  };
}

export function deleteExtraEntryAndAttendance(
  attendance: Record<string, boolean>,
  extraEntries: Array<{
    id: string;
    date: string;
    time: string;
    room: string;
    originDate?: string;
    originTime?: string;
    originRoom?: string;
    pending?: boolean;
  }>,
  entryId: string,
): {
  attendance: Record<string, boolean>;
  extraEntries: Array<{
    id: string;
    date: string;
    time: string;
    room: string;
    originDate?: string;
    originTime?: string;
    originRoom?: string;
    pending?: boolean;
  }>;
} {
  const targetId = String(entryId);
  const entry = extraEntries.find((e) => String(e.id) === targetId);
  const nextAttendance = { ...attendance };
  const attendanceKey = `extra:${targetId}`;
  delete nextAttendance[attendanceKey];

  if (!entry) {
    return { attendance: nextAttendance, extraEntries };
  }

  const originDate = String(entry.originDate ?? "").trim();
  const moved = Boolean(originDate && originDate !== entry.date);
  if (!moved) {
    return {
      attendance: nextAttendance,
      extraEntries: extraEntries.filter((e) => String(e.id) !== targetId),
    };
  }

  const restored = {
    ...entry,
    date: originDate,
    time: String(entry.originTime ?? "").trim() || entry.time,
    room: String(entry.originRoom ?? "").trim() || entry.room,
  };
  delete restored.originDate;
  delete restored.originTime;
  delete restored.originRoom;
  delete restored.pending;

  return {
    attendance: nextAttendance,
    extraEntries: extraEntries.map((e) => (String(e.id) === targetId ? restored : e)),
  };
}

/**
 * Cancelled-original row identity. Include slotKey so two lessons on the same
 * fromDate (e.g. double weekly slots) do not share a React key.
 */
export function cancelledOriginalSlotKey(slot: {
  baseRuleId?: string | null;
  time?: string;
  room?: string;
  fallbackRowId?: string;
}): string {
  const ruleId = String(slot.baseRuleId ?? "").trim();
  if (ruleId) return ruleId;
  const time = String(slot.time ?? "").trim();
  const room = String(slot.room ?? "").trim();
  if (time || room) return `${time}|${room}`;
  return String(slot.fallbackRowId ?? "slot").trim() || "slot";
}

export function buildCancelledOriginalRowId(
  entryId: string,
  fromDate: string,
  slotKey: string,
): string {
  return `cancelled-${entryId}-${fromDate}-${slotKey}`;
}

export function buildCancelledOriginalAttendanceKey(
  entryId: string,
  fromDate: string,
  slotKey: string,
): string {
  return `cancelled:${fromDate}:${entryId}:${slotKey}`;
}

/** Parse cancelled-original rowId; supports legacy `cancelled-{id}-{date}` without slot. */
export function parseCancelledOriginalRowId(
  rowId: string,
): { entryId: string; fromDate: string; slotKey: string } | null {
  const m = /^cancelled-(.+)-(\d{4}-\d{2}-\d{2})(?:-(.+))?$/.exec(String(rowId ?? ""));
  if (!m) return null;
  return {
    entryId: m[1],
    fromDate: m[2],
    slotKey: m[3] ?? "",
  };
}

export function isRegularLessonAttended(
  attendance: Record<string, boolean>,
  rule: { id?: string },
  dateIso: string,
): boolean {
  if (!rule.id) {
    return Boolean(attendance[dateIso]);
  }
  if (attendance[regularLessonAttendanceKey(rule, dateIso)]) return true;
  // Legacy: one key marked every matching weekday in the year.
  if (attendance[`regular:${rule.id}`]) return true;
  if (attendance[dateIso]) return true;
  return false;
}

function isSyntheticExtraOrRescheduleId(id: string | undefined): boolean {
  const s = String(id ?? "");
  return (
    s.startsWith(LESSON_OVERRIDE_EXTRA_ID_PREFIX) ||
    s.startsWith(LESSON_OVERRIDE_RESCHEDULE_ID_PREFIX)
  );
}

function isExtraOrRescheduleAttendanceKey(key: string | undefined): boolean {
  const s = String(key ?? "");
  return s.startsWith("extra:") || s.startsWith("reschedule:");
}

/** 房間／導師月度與學生課表一致的出席判斷（恆常兼容 regular:id 與 dateIso）。 */
export function isScheduleAttendanceMarked(
  attendance: Record<string, boolean>,
  opts: {
    attendanceKey: string;
    dateIso: string;
    lessonType: "恆常" | "補堂" | "加堂" | "取消" | typeof PENDING_MAKEUP_TYPE_LABEL;
    scheduleRuleId?: string;
  },
): boolean {
  const { attendanceKey, dateIso, lessonType, scheduleRuleId } = opts;
  if (lessonType === "取消" || lessonType === PENDING_MAKEUP_TYPE_LABEL) return false;
  if (lessonType === "補堂" || lessonType === "加堂") {
    return Boolean(attendance[attendanceKey]);
  }
  // Defense: Extra/Reschedule rows sometimes arrive with rowKind "normal" + ex:/rs: ids.
  // Never resolve those via regular:{id}:{date} — Room saves under extra:/reschedule:.
  if (
    isSyntheticExtraOrRescheduleId(scheduleRuleId) ||
    isExtraOrRescheduleAttendanceKey(attendanceKey)
  ) {
    return Boolean(attendance[attendanceKey]);
  }
  if (scheduleRuleId) {
    return isRegularLessonAttended(attendance, { id: scheduleRuleId }, dateIso);
  }
  return Boolean(attendance[attendanceKey]) || Boolean(attendance[dateIso]);
}

export type SanitizeLessonAttendanceOptions = {
  /** Known schedule rule ids (from student_lesson_records). */
  knownRuleIds?: Iterable<string>;
  /** Attendance keys that still map to a visible/built schedule row (plus legacy helpers). */
  liveKeys?: Iterable<string>;
  /** Regular lessons used to migrate bare `YYYY-MM-DD` ticks → `regular:id:date`. */
  regularSlots?: Array<{ ruleId: string; dateIso: string }>;
  /** Existing extra / reschedule entry ids (orphan keys for missing ids are dropped). */
  extraEntryIds?: Iterable<string>;
  rescheduleEntryIds?: Iterable<string>;
};

/**
 * Clean attendance maps: drop cancelled:/orphan keys, migrate bare dates to per-slot keys,
 * remove bogus `regular:ex:` / `regular:rs:` ticks.
 */
export function sanitizeLessonAttendance(
  attendance: Record<string, boolean>,
  opts: SanitizeLessonAttendanceOptions = {},
): { attendance: Record<string, boolean>; changes: string[] } {
  const next: Record<string, boolean> = { ...attendance };
  const changes: string[] = [];
  const filterKnownRules = opts.knownRuleIds !== undefined;
  const filterLiveKeys = opts.liveKeys !== undefined;
  const filterExtra = opts.extraEntryIds !== undefined;
  const filterReschedule = opts.rescheduleEntryIds !== undefined;
  const knownRuleIds = new Set(
    [...(opts.knownRuleIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  );
  const liveKeys = new Set([...(opts.liveKeys ?? [])].map(String));
  const extraIds = new Set(
    [...(opts.extraEntryIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  );
  const rescheduleIds = new Set(
    [...(opts.rescheduleEntryIds ?? [])].map((id) => String(id).trim()).filter(Boolean),
  );
  const regularSlots = opts.regularSlots ?? [];

  // Migrate bare date ticks → per-slot regular keys (preserves “attended that day”).
  for (const [key, marked] of Object.entries(next)) {
    if (!marked || !BARE_ISO_DATE_RE.test(key)) continue;
    const slots = regularSlots.filter((s) => s.dateIso === key && s.ruleId);
    if (slots.length === 0) {
      delete next[key];
      changes.push(`drop_orphan_bare_date:${key}`);
      continue;
    }
    for (const slot of slots) {
      const dated = regularLessonAttendanceKey({ id: slot.ruleId }, key);
      if (!next[dated]) {
        next[dated] = true;
        changes.push(`migrate_bare_date:${key}->${dated}`);
      }
    }
    delete next[key];
    changes.push(`drop_bare_date_after_migrate:${key}`);
  }

  for (const [key, marked] of Object.entries(next)) {
    if (!marked) {
      // Drop explicit false noise for cancelled / synthetic-regular junk.
      if (
        key.startsWith("cancelled:") ||
        key.startsWith("regular:ex:") ||
        key.startsWith("regular:rs:")
      ) {
        delete next[key];
        changes.push(`drop_false_junk:${key}`);
      }
      continue;
    }

    if (key.startsWith("cancelled:")) {
      delete next[key];
      changes.push(`drop_cancelled_key:${key}`);
      continue;
    }
    if (key.startsWith("regular:ex:") || key.startsWith("regular:rs:")) {
      delete next[key];
      changes.push(`drop_bogus_regular_synthetic:${key}`);
      continue;
    }

    if (key.startsWith("extra:")) {
      const id = key.slice("extra:".length);
      if (filterExtra && !extraIds.has(id)) {
        delete next[key];
        changes.push(`drop_orphan_extra:${key}`);
      }
      continue;
    }
    if (key.startsWith("reschedule:")) {
      const id = key.slice("reschedule:".length);
      if (filterReschedule && !rescheduleIds.has(id)) {
        delete next[key];
        changes.push(`drop_orphan_reschedule:${key}`);
      }
      continue;
    }

    const dated = REGULAR_ATTENDANCE_KEY_RE.exec(key);
    if (dated) {
      const ruleId = dated[1];
      const dateIso = dated[2];
      if (filterKnownRules && !knownRuleIds.has(ruleId)) {
        delete next[key];
        changes.push(`drop_orphan_regular_unknown_rule:${key}`);
        continue;
      }
      const inRegularSlots = regularSlots.some(
        (s) => s.ruleId === ruleId && s.dateIso === dateIso,
      );
      // Exact dated key or known slot only — do not keep all dates just because legacy
      // `regular:{id}` exists in liveKeys (that would preserve every stale dated tick).
      if (filterLiveKeys && !liveKeys.has(key) && !inRegularSlots) {
        delete next[key];
        changes.push(`drop_stale_regular_dated:${key}`);
      }
      continue;
    }

    if (/^regular:[^:]+$/.test(key)) {
      const ruleId = key.slice("regular:".length);
      if (filterKnownRules && !knownRuleIds.has(ruleId)) {
        delete next[key];
        changes.push(`drop_orphan_legacy_regular:${key}`);
      }
    }
  }

  return { attendance: next, changes };
}

/**
 * Tutor Monthly pay: only count a per-lesson tick for that room/time session.
 * Does not treat legacy year-wide `regular:id` or bare `dateIso` as attended
 * (those over-count students who were never ticked for this slot).
 */
export function isTutorMonthAttendanceMarked(
  attendance: Record<string, boolean>,
  opts: {
    attendanceKey: string;
    dateIso: string;
    lessonType: "恆常" | "補堂" | "加堂" | "取消" | typeof PENDING_MAKEUP_TYPE_LABEL;
    scheduleRuleId?: string;
  },
): boolean {
  const { attendanceKey, dateIso, lessonType, scheduleRuleId } = opts;
  if (lessonType === "取消" || lessonType === PENDING_MAKEUP_TYPE_LABEL) return false;
  if (lessonType === "補堂" || lessonType === "加堂") {
    return Boolean(attendance[attendanceKey]);
  }
  if (
    isSyntheticExtraOrRescheduleId(scheduleRuleId) ||
    isExtraOrRescheduleAttendanceKey(attendanceKey)
  ) {
    return Boolean(attendance[attendanceKey]);
  }
  const key = String(attendanceKey ?? "").trim();
  if (key && attendance[key]) return true;
  if (scheduleRuleId) {
    return Boolean(attendance[regularLessonAttendanceKey({ id: scheduleRuleId }, dateIso)]);
  }
  return false;
}
