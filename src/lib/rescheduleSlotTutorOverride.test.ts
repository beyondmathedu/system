import { describe, expect, it } from "vitest";
import { rescheduleInvalidatesOriginalSlotTutorOverride } from "@/lib/rescheduleSlotTutorOverride";

describe("rescheduleInvalidatesOriginalSlotTutorOverride", () => {
  it("strips tutor from the exact slot override while preserving other fields", () => {
    const next = rescheduleInvalidatesOriginalSlotTutorOverride(
      {
        "slot:1794621415126-1:2026-12-12": { tutor: "Pammi", room: "Hope" },
      },
      {
        fromDate: "2026-12-12",
        fromScheduleRuleId: "1794621415126-1",
      },
    );
    expect(next["slot:1794621415126-1:2026-12-12"]).toEqual({ room: "Hope" });
  });

  it("deletes a slot override whose only field was tutor", () => {
    const next = rescheduleInvalidatesOriginalSlotTutorOverride(
      { "slot:rule-1:2026-12-12": { tutor: "Pammi" } },
      { fromDate: "2026-12-12", fromScheduleRuleId: "rule-1" },
    );
    expect(next["slot:rule-1:2026-12-12"]).toBeUndefined();
  });

  it("strips tutor from a legacy date override when only one regular slot exists", () => {
    const next = rescheduleInvalidatesOriginalSlotTutorOverride(
      { "2026-12-12": { tutor: "Pammi", time: "02:30 PM" } },
      { fromDate: "2026-12-12", regularSlotCountOnFromDate: 1 },
    );
    expect(next["2026-12-12"]).toEqual({ time: "02:30 PM" });
  });

  it("does not touch a shared legacy date override when multiple slots exist", () => {
    const overrides = { "2026-12-12": { tutor: "Pammi" } };
    const next = rescheduleInvalidatesOriginalSlotTutorOverride(overrides, {
      fromDate: "2026-12-12",
      fromScheduleRuleId: "rule-1",
      regularSlotCountOnFromDate: 2,
    });
    expect(next).toBe(overrides);
  });

  it("leaves overrides on other dates untouched", () => {
    const overrides = { "slot:rule-1:2026-12-19": { tutor: "Pammi" } };
    const next = rescheduleInvalidatesOriginalSlotTutorOverride(overrides, {
      fromDate: "2026-12-12",
      fromScheduleRuleId: "rule-1",
    });
    expect(next).toBe(overrides);
  });
});
