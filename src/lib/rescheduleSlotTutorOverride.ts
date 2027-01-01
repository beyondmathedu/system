import type { LessonDayOverride } from "@/lib/lessonDayOverrides";

/**
 * When a regular lesson is rescheduled away, the original date's tutor override
 * can stay behind (e.g. an admin set `{ tutor: "Pammi" }` for 12/12, then moved
 * the lesson to a makeup date). The cancelled original row would still resolve
 * to that stale tutor and generate a 0·Single "No students attended" guarantee
 * on the tutor's monthly payroll even though that tutor never taught the slot.
 *
 * Strip the `tutor` field from overrides belonging to the original slot:
 *   - `slot:{ruleId}:{fromDate}` — the exact regular slot
 *   - legacy `{fromDate}` — date-wide override (only when there is a single
 *     regular slot on that date, so other lessons' overrides stay untouched)
 */
export function rescheduleInvalidatesOriginalSlotTutorOverride<
  T extends Record<string, LessonDayOverride>,
>(
  overrides: T | undefined,
  opts: {
    fromDate: string;
    fromScheduleRuleId?: string | null;
    /** Number of distinct regular lesson slots on `fromDate` (for legacy date key). */
    regularSlotCountOnFromDate?: number;
  },
): T {
  const source = overrides;
  if (!source) return {} as T;
  const fromDate = String(opts.fromDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) return source;

  const ruleId = String(opts.fromScheduleRuleId ?? "").trim();
  const next: Record<string, LessonDayOverride> = { ...source };
  let changed = false;

  const stripTutor = (key: string) => {
    const raw = next[key];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    if (raw.tutor === undefined) return;
    const rest: LessonDayOverride = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k !== "tutor") {
        (rest as Record<string, unknown>)[k] = v;
      }
    }
    if (Object.keys(rest).length) next[key] = rest;
    else delete next[key];
    changed = true;
  };

  if (ruleId) {
    stripTutor(`slot:${ruleId}:${fromDate}`);
  }

  // Legacy date-wide override: only safe when one regular slot exists on that date.
  if ((opts.regularSlotCountOnFromDate ?? 1) <= 1) {
    stripTutor(fromDate);
  }

  return changed ? (next as T) : source;
}
