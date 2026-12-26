"use client";

import { useRouter } from "next/navigation";
import { clampPickerYear, pickerDateBounds } from "@/lib/pickerYearBounds";

type Props = {
  tutorId: string;
  year: number;
  month: number;
};

export default function TutorMonthlyYearMonthPicker({ tutorId, year, month }: Props) {
  const router = useRouter();
  const base = `/tutor-monthly-lesson-record/${encodeURIComponent(tutorId)}`;
  const value = `${year}-${String(month).padStart(2, "0")}`;
  const { minMonth, maxMonth } = pickerDateBounds();

  function navigateToYm(ym: string) {
    const parsed = /^(\d{4})-(\d{2})$/.exec(ym);
    if (!parsed) return;
    const y = clampPickerYear(Number(parsed[1]));
    const m = Math.min(12, Math.max(1, Number(parsed[2])));
    router.push(`${base}?year=${y}&month=${m}`);
  }

  return (
    <label className="inline-flex items-center gap-2">
      <span className="sr-only">Select year and month</span>
      <input
        suppressHydrationWarning
        type="month"
        value={value}
        min={minMonth}
        max={maxMonth}
        onChange={(e) => {
          const v = e.target.value;
          if (v) navigateToYm(v);
        }}
        className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm font-semibold tabular-nums text-slate-800 shadow-sm outline-none focus:border-[#1d76c2] focus:ring-2 focus:ring-[#1d76c2]/30"
      />
    </label>
  );
}
