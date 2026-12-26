import { describe, expect, it } from "vitest";
import { classifyZohoDiscount } from "@/lib/zohoReceiptDiscount";
import {
  buildZohoReceiptTuitionSummary,
  zohoReceiptSummariesFromWire,
  zohoReceiptSummariesToWire,
} from "@/lib/zohoReceiptSummary";
import {
  findSupersededReceipts,
  reconcileStudentTuition,
  type ZohoReceiptTuitionSummary,
} from "@/lib/zohoStudentFeeReconcile";

/**
 * These fixtures are real Zoho receipts from the school's 2026 books
 * (captured via the Books API). They pin the exact regression that made
 * student 00196 show a phantom credit in July 2026.
 */
const RECEIPT_01097 = {
  receiptId: "8098153000000814282",
  date: "2026-07-04",
  receipt: {
    receipt_number: "SR-01097",
    date: "2026-07-04",
    notes: "",
    sub_total: 920,
    discount_total: 0,
    total: 920,
    line_items: [
      { name: "F.3 Math Course", description: "Jul Sat", quantity: 4, rate: 230, item_total: 920 },
    ],
  },
  lines: [{ year: 2026, month: 7, amount: 920, lessons: 4 }],
};

const RECEIPT_01252 = {
  receiptId: "8098153000001027280",
  date: "2026-08-01",
  receipt: {
    receipt_number: "SR-01252",
    date: "2026-08-01",
    notes:
      "蔡鴻耀Henry\n\n7月9堂＋8月逢星期六(5堂)＋8月3堂(13，20，27/8)\n＄210×17＝＄3570\n\ntotal\n＄3570－＄920(之前交了)＝＄2650\n\n謝謝",
    sub_total: 3570,
    discount_total: 920,
    total: 2650,
    line_items: [
      {
        name: "F.3 Math Course (2 Lessons per Week)",
        description: "Jul",
        quantity: 9,
        rate: 210,
        item_total: 1890,
      },
      {
        name: "F.3 Math Course (2 Lessons per Week)",
        description: "Aug",
        quantity: 8,
        rate: 210,
        item_total: 1680,
      },
    ],
  },
  lines: [
    { year: 2026, month: 7, amount: 1890, lessons: 9 },
    { year: 2026, month: 8, amount: 1680, lessons: 8 },
  ],
};

function summary(
  fixture: typeof RECEIPT_01097 | typeof RECEIPT_01252,
): ZohoReceiptTuitionSummary {
  return buildZohoReceiptTuitionSummary({
    receiptId: fixture.receiptId,
    date: fixture.date,
    lines: fixture.lines,
    receipt: fixture.receipt,
  });
}

describe("classifyZohoDiscount", () => {
  it("detects 之前交了 discounts", () => {
    expect(classifyZohoDiscount("＄3570－＄920(之前交了)")).toBe("previously_paid");
    expect(classifyZohoDiscount("$2500－$1120(之前交了)")).toBe("previously_paid");
  });

  it("detects sibling-discount concessions", () => {
    expect(classifyZohoDiscount("$1600－$300(新生二人或以上同行首月減)")).toBe("concession");
    expect(classifyZohoDiscount("$1350－$300(新生二人同行)")).toBe("concession");
  });

  it("falls back to unknown", () => {
    expect(classifyZohoDiscount("")).toBe("unknown");
  });

  it("prefers the sibling concession when a receipt mentions both", () => {
    // SR-00885: "$1680－$280(之前已交)－$300(新生二人或以上同行首月減)=$1100"
    // The Zoho discount_total holds the $300 concession, not the $280, so this
    // must not be treated as a "previously paid" supersede.
    expect(classifyZohoDiscount("$1680－$280(之前已交)－$300(新生二人或以上同行首月減)=$1100")).toBe(
      "concession",
    );
  });
});

describe("buildZohoReceiptTuitionSummary", () => {
  it("captures the receipt-level discount and classifies it", () => {
    const s = summary(RECEIPT_01252);
    expect(s.discount).toBe(920);
    expect(s.total).toBe(2650);
    expect(s.discountKind).toBe("previously_paid");
    expect(s.lines).toHaveLength(2);
  });
});

describe("reconcileStudentTuition", () => {
  it("does not count a 之前交了 discount twice (student 00196, Jul/Aug 2026)", () => {
    const receipts = [summary(RECEIPT_01097), summary(RECEIPT_01252)];
    const result = reconcileStudentTuition(receipts);

    // July: the later receipt's 9 lessons already include the 4 lessons paid by
    // SR-01097, so July is $1,890 / 9 lessons — NOT $2,810 / 13 lessons.
    expect(result.paidByYearMonth[2026][7]).toBe(1890);
    expect(result.lessonsByYearMonth[2026][7]).toBe(9);

    // August: $1,680 / 8 lessons (was $0 / none before the fix).
    expect(result.paidByYearMonth[2026][8]).toBe(1680);
    expect(result.lessonsByYearMonth[2026][8]).toBe(8);

    expect(result.supersededReceiptIds).toEqual([RECEIPT_01097.receiptId]);
    expect(result.adjustedYearMonths).toEqual(["2026:7"]);
  });

  it("keeps sibling-discount concessions at gross (school grants the reduction)", () => {
    // SR-01240 (鄭梓柔): Jul 2 lessons $640 + Aug 4 lessons $1,280, receipt
    // discount $300 for 新生二人同行首月減 → the month still counts as paid.
    const receipt = buildZohoReceiptTuitionSummary({
      receiptId: "r-1240",
      date: "2026-07-30",
      lines: [
        { year: 2026, month: 7, amount: 640, lessons: 2 },
        { year: 2026, month: 8, amount: 1280, lessons: 4 },
      ],
      receipt: {
        notes: "$1600－$300(新生二人或以上同行首月減)=$1300",
        discount_total: 300,
        total: 1300,
      },
    });
    expect(receipt.discountKind).toBe("concession");

    const result = reconcileStudentTuition([receipt]);
    expect(result.supersededReceiptIds).toEqual([]);
    expect(result.paidByYearMonth[2026][7]).toBe(640);
    expect(result.paidByYearMonth[2026][8]).toBe(1280);
  });

  it("leaves receipts without discounts untouched", () => {
    const receipt = summary(RECEIPT_01097);
    const result = reconcileStudentTuition([receipt]);
    expect(result.supersededReceiptIds).toEqual([]);
    expect(result.paidByYearMonth[2026][7]).toBe(920);
    expect(result.lessonsByYearMonth[2026][7]).toBe(4);
  });

  it("handles a 之前交了 discount without a matching earlier receipt", () => {
    // SR-01472 / SR-01471 (吳思翰): split cash payment, discount $1,200 then
    // $400 — no single earlier receipt matches, so nothing is superseded.
    const notes =
      "9月逢星期二(5堂)\n＄320×5=＄1600\n\n帶不夠現金，用現金俾$1200 ，餘下$400用轉數快俾";
    const first = buildZohoReceiptTuitionSummary({
      receiptId: "r-1472",
      date: "2026-09-02",
      lines: [{ year: 2026, month: 9, amount: 1600, lessons: 5 }],
      receipt: { notes, discount_total: 1200, total: 400 },
    });
    const second = buildZohoReceiptTuitionSummary({
      receiptId: "r-1471",
      date: "2026-09-02",
      lines: [{ year: 2026, month: 9, amount: 1600, lessons: 5 }],
      receipt: { notes, discount_total: 400, total: 1200 },
    });
    const result = reconcileStudentTuition([first, second]);
    // No earlier receipt matches the $1,200 discount → both stay.
    expect(result.paidByYearMonth[2026][9]).toBe(3200);
    expect(result.lessonsByYearMonth[2026][9]).toBe(10);
  });
});

describe("findSupersededReceipts", () => {
  it("matches an earlier receipt by amount and month", () => {
    const earlier = summary(RECEIPT_01097);
    const later = summary(RECEIPT_01252);
    const found = findSupersededReceipts({ receipt: later, earlierReceipts: [earlier] });
    expect(found.map((r) => r.receiptId)).toEqual([RECEIPT_01097.receiptId]);
  });

  it("returns nothing when there is no earlier receipt", () => {
    const later = summary(RECEIPT_01252);
    expect(findSupersededReceipts({ receipt: later, earlierReceipts: [] })).toEqual([]);
  });
});

describe("zoho receipt summary wire format", () => {
  it("round-trips per-student summaries", () => {
    const summaries = new Map<string, ZohoReceiptTuitionSummary[]>([
      ["00196", [summary(RECEIPT_01097), summary(RECEIPT_01252)]],
    ]);
    const wire = zohoReceiptSummariesToWire(summaries);
    const restored = zohoReceiptSummariesFromWire(wire);
    expect(restored.get("00196")).toHaveLength(2);
  });

  it("ignores malformed input", () => {
    expect(zohoReceiptSummariesFromWire(null).size).toBe(0);
    expect(zohoReceiptSummariesFromWire({ "00196": "nope" }).size).toBe(0);
  });
});
