import { describe, expect, it } from "vitest";
import {
  buildRoomLinkQueryForDate,
  buildRoomPeriodQueryString,
  buildStaleRoomRedirectQuery,
  isIsoDateString,
  isRoomPeriodRangeExpired,
  resolveStaleRoomPeriodRedirect,
} from "@/lib/roomPeriodFreshness";

describe("isIsoDateString", () => {
  it("accepts YYYY-MM-DD only", () => {
    expect(isIsoDateString("2026-12-04")).toBe(true);
    expect(isIsoDateString("2026-12-4")).toBe(false);
    expect(isIsoDateString("not-a-date")).toBe(false);
    expect(isIsoDateString(undefined)).toBe(false);
  });
});

describe("isRoomPeriodRangeExpired", () => {
  const today = "2026-12-04";

  it("is expired when the whole range is before today", () => {
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-03", toIso: "2026-12-03" }, today)).toBe(true);
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-11-30", toIso: "2026-12-01" }, today)).toBe(true);
  });

  it("is not expired when the range includes today", () => {
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-03", toIso: "2026-12-05" }, today)).toBe(false);
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-04", toIso: "2026-12-04" }, today)).toBe(false);
  });

  it("is not expired for future ranges", () => {
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-10", toIso: "2026-12-12" }, today)).toBe(false);
  });

  it("ignores malformed input", () => {
    expect(isRoomPeriodRangeExpired({ fromIso: "", toIso: "" }, today)).toBe(false);
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-03", toIso: "bad" }, today)).toBe(false);
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-03", toIso: "2026-12-03" }, "bad")).toBe(false);
  });

  it("ignores reversed ranges", () => {
    expect(isRoomPeriodRangeExpired({ fromIso: "2026-12-06", toIso: "2026-12-03" }, today)).toBe(false);
  });
});

describe("resolveStaleRoomPeriodRedirect", () => {
  const today = "2026-12-04";

  it("redirects a fully-past single day to today", () => {
    expect(resolveStaleRoomPeriodRedirect({ fromIso: "2026-12-03", toIso: "2026-12-03" }, today)).toEqual({
      year: 2026,
      month: 12,
      fromIso: "2026-12-04",
      toIso: "2026-12-04",
    });
  });

  it("keeps a range that reaches today", () => {
    expect(resolveStaleRoomPeriodRedirect({ fromIso: "2026-12-03", toIso: "2026-12-05" }, today)).toBeNull();
  });

  it("keeps today itself", () => {
    expect(resolveStaleRoomPeriodRedirect({ fromIso: today, toIso: today }, today)).toBeNull();
  });

  it("returns null when today is malformed", () => {
    expect(resolveStaleRoomPeriodRedirect({ fromIso: "2026-12-03", toIso: "2026-12-03" }, "bad")).toBeNull();
  });
});

describe("buildRoomPeriodQueryString", () => {
  it("builds a today query", () => {
    expect(buildRoomPeriodQueryString({ period: "today", year: 2026, month: 12 })).toBe(
      "year=2026&month=12&period=today",
    );
  });

  it("builds a custom query with from/to", () => {
    expect(
      buildRoomPeriodQueryString({
        period: "custom",
        year: 2026,
        month: 12,
        fromIso: "2026-12-03",
        toIso: "2026-12-03",
      }),
    ).toBe("year=2026&month=12&period=custom&from=2026-12-03&to=2026-12-03");
  });

  it("appends allowPast when requested", () => {
    expect(
      buildRoomPeriodQueryString({
        period: "custom",
        year: 2026,
        month: 12,
        fromIso: "2026-12-03",
        toIso: "2026-12-03",
        allowPast: true,
      }),
    ).toBe("year=2026&month=12&period=custom&from=2026-12-03&to=2026-12-03&allowPast=1");
  });
});

describe("buildStaleRoomRedirectQuery", () => {
  it("redirects to period=today so the repaired link keeps rolling forward", () => {
    expect(buildStaleRoomRedirectQuery("2026-12-04")).toBe(
      "year=2026&month=12&period=today",
    );
  });

  it("returns null for a malformed date", () => {
    expect(buildStaleRoomRedirectQuery("bad")).toBeNull();
  });
});

describe("buildRoomLinkQueryForDate", () => {  it("uses period=today for today so the link keeps rolling forward", () => {
    expect(
      buildRoomLinkQueryForDate({ dateIso: "2026-12-04", todayIso: "2026-12-04" }),
    ).toBe("year=2026&month=12&period=today");
  });

  it("pins non-today dates but flags them allowPast=1", () => {
    expect(
      buildRoomLinkQueryForDate({ dateIso: "2026-12-03", todayIso: "2026-12-04" }),
    ).toBe(
      "year=2026&month=12&period=custom&from=2026-12-03&to=2026-12-03&allowPast=1",
    );
  });

  it("returns null for malformed dates", () => {
    expect(buildRoomLinkQueryForDate({ dateIso: "bad", todayIso: "2026-12-04" })).toBeNull();
    expect(buildRoomLinkQueryForDate({ dateIso: "2026-12-04", todayIso: "bad" })).toBeNull();
  });
});
