import { describe, expect, it } from "vitest";
import { resolveRoomPeriodYear } from "./roomSchedulePeriod";

describe("resolveRoomPeriodYear", () => {
  it("anchors today/week to today's calendar year even when URL year is a future year", () => {
    const res = resolveRoomPeriodYear({
      period: "today",
      requestedYear: 2027,
      requestedMonth: 12,
      todayIso: "2026-12-03",
    });
    expect(res.year).toBe(2026);
    expect(res.month).toBe(12);
    expect(res.anchoredToToday).toBe(true);
  });

  it("anchors week view to today's year", () => {
    const res = resolveRoomPeriodYear({
      period: "week",
      requestedYear: 2027,
      requestedMonth: 1,
      todayIso: "2026-12-03",
    });
    expect(res.year).toBe(2026);
    expect(res.month).toBe(12);
  });

  it("keeps today's year when URL already matches today", () => {
    const res = resolveRoomPeriodYear({
      period: "today",
      requestedYear: 2026,
      requestedMonth: 12,
      todayIso: "2026-12-03",
    });
    expect(res.year).toBe(2026);
    expect(res.month).toBe(12);
    expect(res.anchoredToToday).toBe(false);
  });

  it("keeps requested year/month for month view", () => {
    const res = resolveRoomPeriodYear({
      period: "month",
      requestedYear: 2027,
      requestedMonth: 3,
      todayIso: "2026-12-03",
    });
    expect(res.year).toBe(2027);
    expect(res.month).toBe(3);
  });

  it("anchors custom view to the range start year", () => {
    const res = resolveRoomPeriodYear({
      period: "custom",
      requestedYear: 2026,
      requestedMonth: 12,
      todayIso: "2026-12-03",
      fromIso: "2027-01-05",
      toIso: "2027-01-09",
    });
    expect(res.year).toBe(2027);
    expect(res.month).toBe(1);
  });

  it("falls back to requested values when todayIso is malformed", () => {
    const res = resolveRoomPeriodYear({
      period: "today",
      requestedYear: 2027,
      requestedMonth: 5,
      todayIso: "not-a-date",
    });
    expect(res.year).toBe(2027);
    expect(res.month).toBe(5);
    expect(res.anchoredToToday).toBe(false);
  });
});
