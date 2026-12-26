import { describe, expect, it } from "vitest";
import { getHomeUntickedWindow } from "@/lib/homeUntickedWindow";

describe("getHomeUntickedWindow", () => {
  it("starts at the website lesson-system start in May 2026 and ends yesterday", () => {
    expect(getHomeUntickedWindow("2026-05-10")).toEqual({
      startIso: "2026-05-01",
      endIso: "2026-05-09",
    });
  });

  it("starts at June 1 of the current calendar year in Dec 2026", () => {
    expect(getHomeUntickedWindow("2026-12-26")).toEqual({
      startIso: "2026-06-01",
      endIso: "2026-12-25",
    });
  });

  it("starts at June 1 of the previous calendar year in Jan 2027 (cross-year overdue)", () => {
    expect(getHomeUntickedWindow("2027-01-01")).toEqual({
      startIso: "2026-06-01",
      endIso: "2026-12-31",
    });
    expect(getHomeUntickedWindow("2027-01-15")).toEqual({
      startIso: "2026-06-01",
      endIso: "2027-01-14",
    });
  });

  it("starts at June 1 of 2027 for a 2027-06-01 date", () => {
    expect(getHomeUntickedWindow("2027-06-02")).toEqual({
      startIso: "2027-06-01",
      endIso: "2027-06-01",
    });
  });
});
