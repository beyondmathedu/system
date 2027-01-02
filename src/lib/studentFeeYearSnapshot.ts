import type { FeeRecordBootstrapRow } from "./lessonDataServer";
import { normalizeFeeRecordRow } from "./studentMonthlyFeeRecordsCompat";

export type StudentFeeYearSnapshotRow = {
  year: number;
  student_id: string;
  months: Record<string, Record<string, unknown>> | null;
};

/** Flatten `student_fee_year_snapshots.months` into the same shape as feeRows. */
export function expandFeeYearSnapshots(
  snapshots: readonly StudentFeeYearSnapshotRow[],
): FeeRecordBootstrapRow[] {
  const out: FeeRecordBootstrapRow[] = [];
  for (const snapshot of snapshots) {
    const year = Number(snapshot.year ?? 0);
    const studentId = String(snapshot.student_id ?? "");
    const months = snapshot.months;
    if (!year || !studentId || !months || typeof months !== "object") continue;
    for (const [monthKey, raw] of Object.entries(months)) {
      const month = Number(monthKey);
      if (!Number.isInteger(month) || month < 1 || month > 12 || !raw || typeof raw !== "object") {
        continue;
      }
      out.push(
        normalizeFeeRecordRow({
          ...raw,
          student_id: studentId,
          year,
          month,
        }),
      );
    }
  }
  return out;
}
