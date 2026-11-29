import { describe, expect, it } from "vitest";
import {
  isTopUpTuitionLineItem,
  isTuitionLineItem,
  parseMonthLessonPairs,
  resolveTopUpLessonCount,
} from "@/lib/zohoTuitionLine";

describe("isTuitionLineItem", () => {
  it("matches F.1–F.6 course lines", () => {
    expect(isTuitionLineItem({ name: "F.5 Math Course", description: "Jul Sat" })).toBe(true);
    expect(isTuitionLineItem({ name: "F.3", description: "Jun Tue" })).toBe(true);
    expect(isTuitionLineItem({ name: "F6 Math", description: "Aug Sat" })).toBe(true);
    expect(isTuitionLineItem({ name: "P.2", description: "Sep" })).toBe(true);
  });

  it("matches 補交學費 top-up lines", () => {
    expect(isTuitionLineItem({ name: "補交學費", description: "Jun" })).toBe(true);
    expect(isTuitionLineItem({ name: "補交學費" })).toBe(true);
    expect(isTuitionLineItem({ name: "Tuition", description: "May" })).toBe(true);
  });

  it("skips stationery", () => {
    expect(isTuitionLineItem({ name: "Notebook Set", description: "Stationery" })).toBe(false);
    expect(isTuitionLineItem({ name: "文具", description: "練習簿" })).toBe(false);
  });

  it("keeps course lines even when the description mentions textbooks", () => {
    // 課程行嘅 Description 可能寫教材／課本 — 年級碼／Math Course 應優先。
    expect(isTuitionLineItem({ name: "F.5 Math Course", description: "Jun Textbook" })).toBe(true);
    expect(isTuitionLineItem({ name: "F.3 Math Course", description: "Jul 課本" })).toBe(true);
    expect(isTuitionLineItem({ name: "F.6", description: "Aug 教材" })).toBe(true);
  });
});

describe("isTopUpTuitionLineItem", () => {
  it("flags 補交學費 lines (no F./P. grade code)", () => {
    expect(isTopUpTuitionLineItem({ name: "補交學費", description: "Jun" })).toBe(true);
  });

  it("does not flag course lines", () => {
    expect(isTopUpTuitionLineItem({ name: "F.5 Math Course", description: "Jul Sat" })).toBe(false);
    expect(isTopUpTuitionLineItem({ name: "F6 Math" })).toBe(false);
  });

  it("does not flag stationery", () => {
    expect(isTopUpTuitionLineItem({ name: "文具 學費" })).toBe(false);
  });

  it("does not flag course lines whose description mentions textbooks", () => {
    expect(isTopUpTuitionLineItem({ name: "F.5 Math Course", description: "Jun Textbook" })).toBe(
      false,
    );
  });
});

describe("parseMonthLessonPairs", () => {
  it("reads N月M堂 pairs from receipt notes", () => {
    expect(parseMonthLessonPairs("5月4堂＋6月4堂")).toEqual([
      { month: 5, lessons: 4 },
      { month: 6, lessons: 4 },
    ]);
  });

  it("returns empty when no pairs", () => {
    expect(parseMonthLessonPairs("total $240")).toEqual([]);
  });
});

describe("resolveTopUpLessonCount", () => {
  it("uses the lesson count for the line's own month", () => {
    expect(
      resolveTopUpLessonCount({
        receiptNotes: "5月4堂＋6月4堂\n＄280×8=＄2240",
        month: 6,
        fallbackQty: 1,
      }),
    ).toBe(4);
  });

  it("uses the only pair when the top-up has no month of its own", () => {
    expect(
      resolveTopUpLessonCount({ receiptNotes: "4月3堂", month: 4, fallbackQty: 1 }),
    ).toBe(3);
  });

  it("falls back to qty when it is greater than one", () => {
    expect(resolveTopUpLessonCount({ receiptNotes: "", month: 4, fallbackQty: 3 })).toBe(3);
  });

  it("returns null when nothing can be resolved", () => {
    expect(resolveTopUpLessonCount({ receiptNotes: "", month: 4, fallbackQty: 1 })).toBeNull();
  });
});
