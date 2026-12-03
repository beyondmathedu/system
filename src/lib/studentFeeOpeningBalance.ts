import { fetchRowsInChunks } from "@/lib/supabaseBatchIn";
import { supabase } from "@/lib/supabase";
import {
  FEE_OPENING_BALANCE_AS_OF_MONTH,
  FEE_OPENING_BALANCE_AS_OF_YEAR,
  readFeeOpeningBalancesFromLocal,
  writeFeeOpeningBalanceToLocal,
} from "@/lib/studentFeeOpeningBalanceCore";

export {
  FEE_OPENING_BALANCE_AS_OF_MONTH,
  FEE_OPENING_BALANCE_AS_OF_YEAR,
  readFeeOpeningBalancesFromLocal,
  writeFeeOpeningBalanceToLocal,
};

function isMissingTableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("does not exist") ||
    m.includes("schema cache") ||
    (m.includes("student_fee_opening_balances") &&
      (m.includes("could not find") || m.includes("not found")))
  );
}

export async function loadStudentFeeOpeningBalances(studentIds: string[]): Promise<{
  balances: Record<string, number>;
  error?: string;
  tableMissing?: boolean;
}> {
  if (studentIds.length === 0) return { balances: {} };

  const { data, error } = await fetchRowsInChunks({
    ids: studentIds,
    query: (chunk) =>
      supabase
        .from("student_fee_opening_balances")
        .select("student_id, opening_balance")
        .eq("as_of_year", FEE_OPENING_BALANCE_AS_OF_YEAR)
        .eq("as_of_month", FEE_OPENING_BALANCE_AS_OF_MONTH)
        .in("student_id", chunk),
  });

  const local = readFeeOpeningBalancesFromLocal();

  if (error) {
    return {
      balances: local,
      error,
      tableMissing: isMissingTableError(error),
    };
  }

  const fromDb: Record<string, number> = {};
  for (const row of data ?? []) {
    const sid = String((row as { student_id?: string }).student_id ?? "");
    if (!sid) continue;
    fromDb[sid] = Number((row as { opening_balance?: number | null }).opening_balance ?? 0) || 0;
  }

  const merged = { ...fromDb, ...local };
  return { balances: merged };
}

export async function upsertStudentFeeOpeningBalance(
  studentId: string,
  openingBalance: number,
): Promise<{ ok: boolean; error?: string; tableMissing?: boolean }> {
  const value = Number(openingBalance) || 0;
  try {
    const res = await fetch("/api/students-lesson-fee-record/opening-balance", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studentId, openingBalance: value }),
    });
    const body = (await res.json()) as {
      ok?: boolean;
      error?: string;
      tableMissing?: boolean;
    };
    if (body.ok) return { ok: true };
    return {
      ok: false,
      error: body.error ?? `HTTP ${res.status}`,
      tableMissing: Boolean(body.tableMissing),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Network error";
    return { ok: false, error: message, tableMissing: isMissingTableError(message) };
  }
}
