import { describe, expect, it } from "vitest";
import {
  mergeZohoBatchTotals,
  monthAmountMapFromKeyMap,
} from "@/lib/zohoSyncAccumulate";

describe("mergeZohoBatchTotals", () => {
  it("keeps earlier months when later batches only bring newer months", () => {
    const prior = {
      "00237": { 5: 1400, 6: 1120 },
    };
    const batch = new Map<string, number>([
      ["00237:2026:7", 1400],
      ["00237:2026:8", 1120],
    ]);
    const merged = mergeZohoBatchTotals(prior, batch, 2026);
    expect(merged.get("00237:2026:5")).toBe(1400);
    expect(merged.get("00237:2026:6")).toBe(1120);
    expect(merged.get("00237:2026:7")).toBe(1400);
    expect(merged.get("00237:2026:8")).toBe(1120);
  });

  it("adds multiple receipts for the same student-month across batches", () => {
    const prior = { "00001": { 9: 500 } };
    const batch = new Map<string, number>([["00001:2026:9", 300]]);
    expect(mergeZohoBatchTotals(prior, batch, 2026).get("00001:2026:9")).toBe(800);
  });

  it("does not collapse Dec 2026 and Dec 2027 into the same month", () => {
    const batch = new Map<string, number>([
      ["00001:2026:12", 1000],
      ["00001:2027:12", 2000],
    ]);
    const merged = mergeZohoBatchTotals(undefined, batch, 2027);
    expect(merged.get("00001:2026:12")).toBe(1000);
    expect(merged.get("00001:2027:12")).toBe(2000);
  });
});

describe("monthAmountMapFromKeyMap", () => {
  it("groups student:year:month keys for the requested sheet year only", () => {
    const map = new Map<string, number>([
      ["00237:2026:5", 1400],
      ["00237:2026:10", 1600],
      ["00237:2027:10", 999],
    ]);
    expect(monthAmountMapFromKeyMap(map, 2026)).toEqual({
      "00237": { 5: 1400, 10: 1600 },
    });
    expect(monthAmountMapFromKeyMap(map, 2027)).toEqual({
      "00237": { 10: 999 },
    });
  });
});
