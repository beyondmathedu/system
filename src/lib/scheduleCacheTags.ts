/** Tags for `unstable_cache` — invalidate via `/api/revalidate-schedule-cache` or after saves. */
export const SCHEDULE_CACHE_TAG_AGGREGATES = "bm-schedule-aggregates-v3";
export const SCHEDULE_CACHE_TAG_DAY_TIMETABLE = "bm-day-timetable-v3";
export const SCHEDULE_CACHE_TAG_HOME = "bm-home-dashboard-v3";
export const SCHEDULE_CACHE_TAG_STUDENT_PROGRESS = "bm-student-progress-v1";
export const SCHEDULE_CACHE_TAG_CLASSROOMS = "bm-classrooms-v1";
/** Bump when fee paid rows are corrected out-of-band so SSR bootstrap cannot keep stale Tuition Paid. */
export const SCHEDULE_CACHE_TAG_FEE_RECORD = "bm-fee-record-v15";

/**
 * Immediate-expiry profile for Route Handlers calling `revalidateTag`.
 *
 * Next.js 16's `"max"` profile is stale-while-revalidate: the next page load
 * still receives the OLD cached HTML while fresh data is fetched in the
 * background. With nested `unstable_cache` layers that stale value can even be
 * re-cached, so a lesson summary saved in Supabase stays invisible after
 * refresh. `{ expire: 0 }` forces a blocking cache miss on the next read.
 */
export const SCHEDULE_CACHE_EXPIRE_PROFILE = { expire: 0 } as const;

/**
 * Soft TTL (seconds) for Data Cache. Writes still purge matching tags immediately,
 * so longer TTLs only help repeat reads between saves — results stay the same.
 */
export const SCHEDULE_CACHE_REVALIDATE_SEC = {
  /** Rooms / Tutor Monthly aggregates */
  aggregates: 900,
  /** Daily + Regular timetable bundles */
  dayTimetable: 900,
  classrooms: 900,
  /** Fee Record Sheet bootstrap (Zoho / opening-balance writes still tag-bust) */
  feeRecord: 600,
  home: 600,
  /** Unticked reminder on Home (still tag-busted on schedule saves) */
  homeHot: 180,
  /** Shared year lesson records + states */
  yearSchedule: 600,
  /** Grade / held-back maps shared by timetable paths */
  gradeContext: 900,
  /** Parsed progress workbook */
  progress: 3600,
} as const;

/**
 * Scoped invalidation so a lesson save does not also drop fee / progress / classroom caches.
 * Reading paths stay identical; only which tags are purged after a write changes.
 */
export type ScheduleCacheScope =
  | "schedule"
  | "fee"
  | "classrooms"
  | "progress"
  | "all";

export const SCHEDULE_CACHE_SCOPE_TAGS: Record<ScheduleCacheScope, readonly string[]> = {
  schedule: [
    SCHEDULE_CACHE_TAG_AGGREGATES,
    SCHEDULE_CACHE_TAG_DAY_TIMETABLE,
    SCHEDULE_CACHE_TAG_HOME,
  ],
  fee: [SCHEDULE_CACHE_TAG_FEE_RECORD, SCHEDULE_CACHE_TAG_DAY_TIMETABLE],
  classrooms: [
    SCHEDULE_CACHE_TAG_CLASSROOMS,
    SCHEDULE_CACHE_TAG_AGGREGATES,
    SCHEDULE_CACHE_TAG_DAY_TIMETABLE,
    SCHEDULE_CACHE_TAG_HOME,
  ],
  progress: [SCHEDULE_CACHE_TAG_STUDENT_PROGRESS],
  all: [
    SCHEDULE_CACHE_TAG_AGGREGATES,
    SCHEDULE_CACHE_TAG_DAY_TIMETABLE,
    SCHEDULE_CACHE_TAG_HOME,
    SCHEDULE_CACHE_TAG_STUDENT_PROGRESS,
    SCHEDULE_CACHE_TAG_CLASSROOMS,
    SCHEDULE_CACHE_TAG_FEE_RECORD,
  ],
};

export function resolveScheduleCacheTags(scope?: ScheduleCacheScope | null): readonly string[] {
  if (!scope) return SCHEDULE_CACHE_SCOPE_TAGS.all;
  return SCHEDULE_CACHE_SCOPE_TAGS[scope] ?? SCHEDULE_CACHE_SCOPE_TAGS.all;
}
