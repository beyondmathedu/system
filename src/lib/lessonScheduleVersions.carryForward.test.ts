import { describe, expect, it } from "vitest";
import {
  buildScheduleVersionWithCarryForward,
  getActiveScheduleRulesForDate,
  getActiveScheduleVersionDate,
  repairCollidingScheduleRuleIds,
  scheduleSlotKey,
} from "@/lib/lessonScheduleVersions";

type Rule = {
  id: string;
  effectiveDate: string;
  weekday: string;
  time: string;
  room: string;
  createdAt: number;
};

/** New rule passed to the helper: effectiveDate is set by the helper itself. */
type NewRule = Omit<Rule, "effectiveDate"> & { effectiveDate?: string };

const rule = (over: Partial<Rule> & { id: string }): Rule => ({
  effectiveDate: "2026-05-01",
  weekday: "一",
  time: "04:30 PM",
  room: "B",
  createdAt: 1,
  ...over,
});

describe("buildScheduleVersionWithCarryForward", () => {
  it("carries the previous version's slots into a newly added effective date", () => {
    const existing: Rule[] = [
      rule({ id: "r1", weekday: "一", time: "04:30 PM", room: "B" }),
      rule({ id: "r2", weekday: "三", time: "06:00 PM", room: "Hope" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r3", weekday: "五", time: "06:00 PM", room: "B" }],
      "2026-09-01",
    );

    const active = getActiveScheduleRulesForDate(next, "2026-09-01");
    expect(active).toHaveLength(3);
    expect(active.map((r) => scheduleSlotKey(r)).sort()).toEqual(
      ["五|06:00 PM|B", "三|06:00 PM|Hope", "一|04:30 PM|B"].sort(),
    );
  });

  it("keeps the earlier version intact for dates before the new effective date", () => {
    const existing: Rule[] = [
      rule({ id: "r1", weekday: "一", time: "04:30 PM", room: "B" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r2", weekday: "三", time: "06:00 PM", room: "Hope" }],
      "2026-09-01",
    );

    const before = getActiveScheduleRulesForDate(next, "2026-08-31");
    expect(before.map((r) => r.id)).toEqual(["r1"]);
  });

  it("overrides a carried slot with the newly added rule", () => {
    const existing: Rule[] = [
      rule({ id: "r1", weekday: "一", time: "04:30 PM", room: "B" }),
      rule({ id: "r2", weekday: "三", time: "06:00 PM", room: "Hope" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r3", weekday: "一", time: "04:30 PM", room: "Hope" }],
      "2026-09-01",
    );

    const active = getActiveScheduleRulesForDate(next, "2026-09-01");
    expect(active).toHaveLength(2);
    const mon = active.find((r) => r.weekday === "一");
    expect(mon?.room).toBe("Hope");
  });

  it("gives carried rules a version-scoped id so the repair step cannot drop the old version", () => {
    const existing: Rule[] = [
      rule({ id: "may26-tutor-00040-_|06_00_PM|B-0501", weekday: "二", time: "06:00 PM", room: "B" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "new-1", weekday: "五", time: "06:00 PM", room: "B" }],
      "2026-06-01",
    );

    const carried = next.find((r) => r.effectiveDate === "2026-06-01" && r.weekday === "二");
    expect(carried?.id).toBe("may26-tutor-00040-_|06_00_PM|B-0601");
    expect(carried?.id).not.toBe(existing[0].id);

    // The repair step must keep BOTH versions.
    const { rules, repairedCount } = repairCollidingScheduleRuleIds(next);
    expect(repairedCount).toBe(0);
    expect(rules).toHaveLength(3);
    expect(rules.some((r) => r.effectiveDate === "2026-05-01")).toBe(true);
  });

  it("does not duplicate when the new rule already exists in the same version", () => {
    const existing: Rule[] = [
      rule({ id: "r1", weekday: "一", time: "04:30 PM", room: "B" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r2", weekday: "一", time: "04:30 PM", room: "B" }],
      "2026-05-01",
    );

    const active = getActiveScheduleRulesForDate(next, "2026-05-01");
    expect(active).toHaveLength(1);
  });

  it("replaces the whole version when adding to an existing effective date", () => {
    const existing: Rule[] = [
      rule({ id: "r1", effectiveDate: "2026-05-01", weekday: "一", time: "04:30 PM", room: "B" }),
      rule({ id: "r2", effectiveDate: "2026-05-01", weekday: "三", time: "06:00 PM", room: "Hope" }),
    ];

    // Same effective date → this is editing an existing version, not creating a new one.
    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r3", weekday: "五", time: "06:00 PM", room: "B" }],
      "2026-05-01",
    );

    const active = getActiveScheduleRulesForDate(next, "2026-05-01");
    expect(active.map((r) => r.weekday).sort()).toEqual(["一", "三", "五"]);
  });

  it("uses the latest earlier version as the carry-forward source", () => {
    const existing: Rule[] = [
      rule({ id: "r1", effectiveDate: "2026-05-01", weekday: "一", time: "04:30 PM", room: "B" }),
      rule({ id: "r2", effectiveDate: "2026-07-01", weekday: "三", time: "06:00 PM", room: "Hope" }),
    ];

    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r3", weekday: "五", time: "06:00 PM", room: "B" }],
      "2026-09-01",
    );

    const active = getActiveScheduleRulesForDate(next, "2026-09-01");
    // Carries from the 2026-07-01 version only (r1 is not carried forward).
    expect(active.map((r) => r.weekday).sort()).toEqual(["三", "五"]);
    expect(active.find((r) => r.weekday === "三")?.id).toBe("r2-0901");
  });

  it("returns the original rules when no effective date is given", () => {
    const existing: Rule[] = [rule({ id: "r1" })];
    expect(buildScheduleVersionWithCarryForward(existing, [], "")).toEqual(existing);
  });

  it("keeps the new version date as the active version date", () => {
    const existing: Rule[] = [rule({ id: "r1" })];
    const next = buildScheduleVersionWithCarryForward(
      existing,
      [{ id: "r2", weekday: "三", time: "06:00 PM", room: "Hope" }],
      "2027-01-01",
    );
    expect(getActiveScheduleVersionDate(next, "2027-03-01")).toBe("2027-01-01");
  });
});
