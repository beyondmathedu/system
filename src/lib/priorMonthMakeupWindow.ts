import { readYmdParts } from "@/lib/intlFormatParts";
import {
  clampDateRangeToLessonSystemStart,
  getLessonSystemStartIso,
} from "@/lib/lessonSystemStart";

function toHkIsoDateFromMs(ms: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));

  const { y, m, d } = readYmdParts(parts);
  return `${y}-${m}-${d}`;
}

/**
 * Window for "prior calendar month" makeup / unticked stats.
 *
 * Sheet-year anchor takes priority when supplied (e.g. a 2027-01 fee sheet
 * shows Dec 2026 unticked lessons even if viewed in February 2027). Otherwise
 * the HK "now" date supplies the anchor.
 */
export function getPriorMonthMakeupWindow(
  nowMs = Date.now(),
  calendarYear?: number,
  sheetMonth?: number,
): {
  startIso: string;
  endIso: string;
  labelZh: string;
} {
  const todayIso = toHkIsoDateFromMs(nowMs);
  let y = calendarYear ?? Number(todayIso.slice(0, 4));
  let m = sheetMonth ?? Number(todayIso.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m)) {
    y = Number(todayIso.slice(0, 4));
    m = Number(todayIso.slice(5, 7));
  }
  m -= 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  const clampedCalendarYear = calendarYear ?? Number(todayIso.slice(0, 4));
  const mm = String(m).padStart(2, "0");
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const rawStart = `${y}-${mm}-01`;
  const rawEnd = `${y}-${mm}-${String(lastDay).padStart(2, "0")}`;
  const clamped = clampDateRangeToLessonSystemStart(rawStart, rawEnd, clampedCalendarYear);
  if (!clamped) {
    const emptyAt = getLessonSystemStartIso(clampedCalendarYear);
    return {
      startIso: emptyAt,
      endIso: emptyAt,
      labelZh: `${y} 年 ${m} 月（網站前）`,
    };
  }
  return {
    startIso: clamped.startIso,
    endIso: clamped.endIso,
    labelZh: `${Number(clamped.startIso.slice(0, 4))} 年 ${Number(clamped.startIso.slice(5, 7))} 月`,
  };
}
