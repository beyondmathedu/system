/**
 * Room period link freshness.
 *
 * 房間課表連結（例如由 Daily Timetable 房間標題進入）會把日期寫入網址：
 * `/rooms/b?year=2026&month=12&period=custom&from=2026-12-03&to=2026-12-03`。
 *
 * 如果連結係今日產生，佢就會「過期」：今日已經係 12-04，但網址仍然寫住
 * 12-03，所以睇到嘅係舊嗰日嘅課表 —— 之前導師反映「所有房間都仲係見到 12-3
 * 而唔係 12-4」就係咁回事（每個房間連結都帶同一個過期日期）。
 *
 * 兩個機制配合：
 * 1. 產生連結時：今日嘅連結用 `period=today`（自動跟日），過往日期嘅連結
 *    加 `allowPast=1` 標記，表示係有意睇舊日子。
 * 2. 消費連結時：房間頁見到一個「完全喺今日之前」嘅 custom 區間（而冇
 *    `allowPast` 標記），就重導向去今日，令舊 bookmark 都自我修復。
 */

/** 房間 period 的查詢字串（不含 leading `?`）。 */
export type RoomPeriodQuery = {
  period: "today" | "week" | "month" | "custom";
  year: number;
  month: number;
  fromIso?: string;
  toIso?: string;
  /** 明確要求保留過期／非今日嘅日期範圍（用戶主動揀日期）。 */
  allowPast?: boolean;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 房間連結入面用嚟標示「有意睇非今日範圍」嘅參數名。 */
export const ROOM_ALLOW_PAST_PARAM = "allowPast";

export function isIsoDateString(value: unknown): boolean {
  return ISO_DATE_RE.test(String(value ?? "").trim());
}

/**
 * 目標日期區間是否已經完全早過今日。
 *
 * 只喺「整段都喺今日之前」時先算過期；如果區間包含今日或未來
 * （例如 custom from=12-03 to=12-05），就唔應該自動跳走，因為用戶係有意
 * 睇一段日子。
 */
export function isRoomPeriodRangeExpired(
  range: { fromIso: string; toIso: string },
  todayIso: string,
): boolean {
  const from = range.fromIso.trim();
  const to = range.toIso.trim();
  if (!isIsoDateString(from) || !isIsoDateString(to)) return false;
  if (!isIsoDateString(todayIso)) return false;
  if (from > to) return false;
  // 區間仍然包含今日或未來 → 未過期
  return to < todayIso.trim();
}

/**
 * 過期嘅 custom 區間應該改寫成今日。
 *
 * 回傳 `null` 代表唔需要改寫（keep as-is）。
 */
export function resolveStaleRoomPeriodRedirect(
  range: { fromIso: string; toIso: string },
  todayIso: string,
): { year: number; month: number; fromIso: string; toIso: string } | null {
  if (!isRoomPeriodRangeExpired(range, todayIso)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  return { year, month, fromIso: todayIso.trim(), toIso: todayIso.trim() };
}

/**
 * 過期連結重導向去嘅目標查詢字串。
 *
 * 用 `period=today`（而唔係 custom + 固定日期），咁樣就算用戶 bookmark 咗
 * 呢個重導向後嘅網址，日後都會繼續自動跟日，唔會再變過期。
 */
export function buildStaleRoomRedirectQuery(todayIso: string): string | null {
  const iso = todayIso.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  return buildRoomPeriodQueryString({ period: "today", year, month });
}

/** 組出房間課表頁嘅查詢字串。 */
export function buildRoomPeriodQueryString(query: RoomPeriodQuery): string {
  const parts = [`year=${query.year}`, `month=${query.month}`, `period=${query.period}`];
  if (query.period === "custom" && query.fromIso && query.toIso) {
    parts.push(`from=${encodeURIComponent(query.fromIso)}`);
    parts.push(`to=${encodeURIComponent(query.toIso)}`);
  }
  if (query.allowPast) parts.push(`${ROOM_ALLOW_PAST_PARAM}=1`);
  return parts.join("&");
}

/**
 * 由 Daily Timetable 產生房間連結查詢字串。
 *
 * - 今日 → `period=today`：連結會自動跟日，唔會過期。
 * - 非今日 → `period=custom` + `allowPast=1`：保留用戶主動要求的日期範圍。
 */
export function buildRoomLinkQueryForDate(input: {
  dateIso: string;
  todayIso: string;
}): string | null {
  const dateIso = input.dateIso.trim();
  const todayIso = input.todayIso.trim();
  if (!isIsoDateString(dateIso) || !isIsoDateString(todayIso)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;

  if (dateIso === todayIso) {
    return buildRoomPeriodQueryString({ period: "today", year, month });
  }
  return buildRoomPeriodQueryString({
    period: "custom",
    year,
    month,
    fromIso: dateIso,
    toIso: dateIso,
    allowPast: true,
  });
}