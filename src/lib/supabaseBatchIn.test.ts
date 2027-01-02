import { describe, expect, it } from "vitest";
import {
  chunkSizeForRowMultiplicity,
  fetchRowsInChunks,
  SUPABASE_IN_CHUNK_SIZE,
  SUPABASE_MAX_ROWS_PER_RESPONSE,
} from "./supabaseBatchIn";

describe("chunkSizeForRowMultiplicity", () => {
  it("keeps single-row queries at the fast default chunk size", () => {
    expect(chunkSizeForRowMultiplicity(1)).toBe(SUPABASE_IN_CHUNK_SIZE);
    expect(chunkSizeForRowMultiplicity(0)).toBe(SUPABASE_IN_CHUNK_SIZE);
  });

  it("shrinks chunks for multi-month / multi-year fee history through 2029", () => {
    // 2027: 8 months of 2026 + 1 month of 2027 = 9 rows/student.
    const rows2027 = 8 + 1;
    expect(chunkSizeForRowMultiplicity(rows2027) * rows2027).toBeLessThan(
      SUPABASE_MAX_ROWS_PER_RESPONSE,
    );
    // 2029: 8 + 12 + 12 + 12 = 44 rows/student.
    const rows2029 = 8 + 12 + 12 + 12;
    const chunk2029 = chunkSizeForRowMultiplicity(rows2029);
    expect(chunk2029).toBeGreaterThanOrEqual(1);
    expect(chunk2029 * rows2029).toBeLessThan(SUPABASE_MAX_ROWS_PER_RESPONSE);
  });

  it("never produces a chunk size below 1", () => {
    expect(chunkSizeForRowMultiplicity(10_000)).toBe(1);
  });
});

describe("fetchRowsInChunks", () => {
  it("uses the row-multiplicity chunk size when estimatedRowsPerId is provided", async () => {
    const seenSizes: number[] = [];
    const ids = Array.from({ length: 1000 }, (_, i) => String(i).padStart(5, "0"));
    const result = await fetchRowsInChunks({
      ids,
      estimatedRowsPerId: 20,
      query: (chunk) => {
        seenSizes.push(chunk.length);
        return Promise.resolve({
          data: chunk.map((id) => ({ id })),
          error: null,
        });
      },
    });
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(1000);
    expect(seenSizes.every((size) => size * 20 < SUPABASE_MAX_ROWS_PER_RESPONSE)).toBe(true);
  });

  it("fails loudly instead of silently truncating on a 1000-row response", async () => {
    const result = await fetchRowsInChunks({
      ids: ["00001", "00002"],
      query: (chunk) =>
        Promise.resolve({
          data: Array.from({ length: SUPABASE_MAX_ROWS_PER_RESPONSE }, (_, i) => ({ i, chunk })),
          error: null,
        }),
    });
    expect(result.data).toEqual([]);
    expect(result.error).toContain("truncated");
  });
});
