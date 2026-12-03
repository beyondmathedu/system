/**
 * Pure opening-balance helpers (no Supabase / no browser globals at import time).
 * The Supabase-backed loader lives in studentFeeOpeningBalance.ts.
 */

/** The legacy Excel balance is locked in as of the end of 2026/04. */
export const FEE_OPENING_BALANCE_AS_OF_YEAR = 2026;
export const FEE_OPENING_BALANCE_AS_OF_MONTH = 4;

const LOCAL_STORAGE_KEY = `fee_opening_balance_${FEE_OPENING_BALANCE_AS_OF_YEAR}_${String(FEE_OPENING_BALANCE_AS_OF_MONTH).padStart(2, "0")}`;

export function readFeeOpeningBalancesFromLocal(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!k) continue;
      out[k] = Number(v) || 0;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeFeeOpeningBalanceToLocal(studentId: string, openingBalance: number): void {
  if (typeof window === "undefined") return;
  const all = readFeeOpeningBalancesFromLocal();
  const n = Number(openingBalance) || 0;
  if (Math.abs(n) < 0.005) delete all[studentId];
  else all[studentId] = n;
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore quota / private mode
  }
}
