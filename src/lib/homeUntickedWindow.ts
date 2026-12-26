import {
  getLessonSystemStartIso,
  LESSON_SYSTEM_START_YEAR,
} from "@/lib/lessonSystemStart";

function ymdYesterdayOf(ymdToday: string): string {
  const y = Number(String(ymdToday ?? "").slice(0, 4));
  const m = Number(String(ymdToday ?? "").slice(5, 7));
  const d = Number(String(ymdToday ?? "").slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Overdue unticked lessons on the Home dashboard run from June 1 of the current
 * academic year through yesterday (HK). In Jan–May of calendar year Y that is
 * June 1 of Y-1, not June 1 of Y (which would be in the future and return no rows).
 *
 * Never reaches before the website lesson-system start (2026-05-01).
 */
export function getHomeUntickedWindow(ymdToday: string): {
  startIso: string;
  endIso: string;
} {
  const year = Number(String(ymdToday ?? "").slice(0, 4));
  const month = Number(String(ymdToday ?? "").slice(5, 7));
  const academicStartYear = month >= 6 ? year : year - 1;
  const startIso = `${academicStartYear}-06-01`;
  const minStartIso = getLessonSystemStartIso(LESSON_SYSTEM_START_YEAR);
  const effectiveStartIso = startIso < minStartIso ? minStartIso : startIso;
  return { startIso: effectiveStartIso, endIso: ymdYesterdayOf(ymdToday) };
}
