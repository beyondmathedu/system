import { describe, expect, it } from "vitest";
import { resolveFeeYearFromReceiptDate } from "@/lib/zohoFeeYearResolve";

describe("resolveFeeYearFromReceiptDate", () => {
  it("attributes a Jan 2027 receipt paying Dec tuition to Dec 2026", () => {
    expect(resolveFeeYearFromReceiptDate({ date: "2027-01-05" }, 12, 2027)).toBe(2026);
    expect(resolveFeeYearFromReceiptDate({ date: "2027-02-03" }, 12, 2027)).toBe(2026);
  });

  it("attributes a Dec 2026 receipt paying Jan tuition to Jan 2027", () => {
    expect(resolveFeeYearFromReceiptDate({ date: "2026-12-28" }, 1, 2026)).toBe(2027);
  });

  it("keeps Sep-Dec receipts in the same calendar year for Sep-Dec lines", () => {
    expect(resolveFeeYearFromReceiptDate({ date: "2026-09-01" }, 9, 2026)).toBe(2026);
    expect(resolveFeeYearFromReceiptDate({ date: "2026-12-01" }, 12, 2026)).toBe(2026);
  });

  it("keeps Jan-Aug receipts in the receipt year for same-year lines", () => {
    expect(resolveFeeYearFromReceiptDate({ date: "2027-01-05" }, 1, 2027)).toBe(2027);
    expect(resolveFeeYearFromReceiptDate({ date: "2027-02-01" }, 2, 2027)).toBe(2027);
    expect(resolveFeeYearFromReceiptDate({ date: "2027-07-01" }, 8, 2027)).toBe(2027);
  });

  it("falls back to the sheet year for malformed receipt dates or months", () => {
    expect(resolveFeeYearFromReceiptDate({}, 12, 2027)).toBe(2027);
    expect(resolveFeeYearFromReceiptDate({ date: "bad" }, 12, 2027)).toBe(2027);
    expect(resolveFeeYearFromReceiptDate({ date: "2027-01-05" }, 13, 2027)).toBe(2027);
  });
});
