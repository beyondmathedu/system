/**
 * PostgREST `.in()` lists are URL-length limited. Student ids are short (e.g. 00001),
 * so larger chunks cut round-trips on fee/day/room batch loads without changing results.
 */
export const SUPABASE_IN_CHUNK_SIZE = 160;

/** PostgREST silently caps a single select response at 1000 rows. */
export const SUPABASE_MAX_ROWS_PER_RESPONSE = 1000;

/** Leave headroom below the 1000-row PostgREST cap for row-multiple queries. */
const SAFE_ROWS_PER_RESPONSE = 950;

/**
 * Pick a `.in()` chunk size for queries where one id can return multiple rows
 * (e.g. monthly fee records across many months, or year state across years).
 * `estimatedRowsPerId` must include every row-multiplying filter (months × years).
 */
export function chunkSizeForRowMultiplicity(estimatedRowsPerId: number): number {
  const rowsPerId = Math.max(1, Math.ceil(estimatedRowsPerId));
  return Math.max(1, Math.min(SUPABASE_IN_CHUNK_SIZE, Math.floor(SAFE_ROWS_PER_RESPONSE / rowsPerId)));
}

export function chunkIds<T>(ids: readonly T[], chunkSize = SUPABASE_IN_CHUNK_SIZE): T[][] {
  if (!ids.length) return [];
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    out.push(ids.slice(i, i + chunkSize) as T[]);
  }
  return out;
}

/** Run the same select with `.in(column, chunk)` and merge row arrays. */
export async function fetchRowsInChunks<TRow>(params: {
  ids: string[];
  chunkSize?: number;
  /** Number of chunks to run concurrently (default 4). */
  concurrency?: number;
  /** Expected number of rows per id, used to fail loudly on a 1000-row truncation. */
  estimatedRowsPerId?: number;
  query: (chunkIds: string[]) => PromiseLike<{ data: TRow[] | null; error: { message: string } | null }>;
}): Promise<{ data: TRow[]; error: string | null }> {
  const { ids, query, estimatedRowsPerId } = params;
  const chunkSize =
    params.chunkSize ??
    (estimatedRowsPerId !== undefined ? chunkSizeForRowMultiplicity(estimatedRowsPerId) : SUPABASE_IN_CHUNK_SIZE);
  const concurrency = Math.min(16, Math.max(1, Math.floor(params.concurrency ?? 4)));
  if (!ids.length) return { data: [], error: null };

  const chunks = chunkIds(ids, chunkSize);
  const merged: TRow[] = [];
  let idx = 0;

  async function worker(): Promise<{ ok: true } | { ok: false; error: string }> {
    while (idx < chunks.length) {
      const my = idx;
      idx += 1;
      const { data, error } = await query(chunks[my]);
      if (error) return { ok: false, error: error.message };
      if (data?.length === SUPABASE_MAX_ROWS_PER_RESPONSE) {
        return {
          ok: false,
          error: `Supabase returned the maximum ${SUPABASE_MAX_ROWS_PER_RESPONSE} rows for a single chunk (${chunks[my].length} ids); results may be truncated.`,
        };
      }
      if (data?.length) merged.push(...data);
    }
    return { ok: true };
  }

  const workers = Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker());
  const results = await Promise.all(workers);
  const failed = results.find((r): r is { ok: false; error: string } => !r.ok);
  if (failed) return { data: [], error: failed.error };
  return { data: merged, error: null };
}
