"use client";
import { useEffect, useRef, useState } from "react";

type Props = {
  basePath: string;
  year: number;
  month: number;
  todayIso: string;
  hasCustomRange: boolean;
  range: { startIso: string; endIso: string };
};

function isoFromParts(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export default function RoomPeriodCustomPicker({
  basePath,
  year,
  month,
  todayIso,
  hasCustomRange,
  range,
}: Props) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<string>(hasCustomRange ? range.startIso : todayIso);
  const [end, setEnd] = useState<string>(hasCustomRange ? range.endIso : todayIso);
  const [viewYear, setViewYear] = useState(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hasCustomRange ? range.startIso : todayIso);
    return m ? Number(m[1]) : year;
  });
  const [viewMonth, setViewMonth] = useState(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hasCustomRange ? range.startIso : todayIso);
    return m ? Number(m[2]) : month;
  });
  const [yearPage, setYearPage] = useState(() => Math.floor(viewYear / 12));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  function submit(from: string, to: string) {
    const fromYear = from.slice(0, 4);
    const fromMonth = Number(from.slice(5, 7));
    const url = `${basePath}?year=${Number(fromYear)}&month=${fromMonth}&period=custom&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&allowPast=1`;
    window.location.assign(url);
  }

  const firstDay = new Date(viewYear, viewMonth - 1, 1);
  const startWeekday = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const [pending, setPending] = useState<boolean>(false);
  const [pickerMode, setPickerMode] = useState<"none" | "month" | "year">("none");

  function handleDay(iso: string) {
    if (!pending) {
      setStart(iso);
      setEnd(iso);
      setPending(true);
      return;
    }
    const a = start <= iso ? start : iso;
    const b = start <= iso ? iso : start;
    setPending(false);
    submit(a, b);
  }
  const yearGridStart = yearPage * 12;

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => { setPending(false); setStart(hasCustomRange ? range.startIso : todayIso); setEnd(hasCustomRange ? range.endIso : todayIso); setOpen((o) => !o); }}
        className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-xs font-semibold text-white hover:bg-slate-700"
      >
        Custom period
      </button>
      {open ? (
        <div className="absolute left-0 top-full z-[100] mt-2 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                if (viewMonth === 1) {
                  setViewMonth(12);
                  setViewYear(viewYear - 1);
                } else setViewMonth(viewMonth - 1);
              }}
              className="rounded px-2 py-1 text-xs hover:bg-slate-100"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => setPickerMode((m) => (m === "month" ? "none" : "month"))}
              className="rounded px-2 py-1 text-base font-semibold hover:bg-slate-100"
              aria-label="Choose year and month"
            >
              {viewYear} {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][viewMonth - 1]}
            </button>
            <button
              type="button"
              onClick={() => {
                if (viewMonth === 12) {
                  setViewMonth(1);
                  setViewYear(viewYear + 1);
                } else setViewMonth(viewMonth + 1);
              }}
              className="rounded px-2 py-1 text-xs hover:bg-slate-100"
            >
              ›
            </button>
          </div>
          {pickerMode !== "none" ? (
            <div className="mb-2 rounded-md border border-slate-200 bg-slate-50 p-2">
              <div className="mb-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() =>
                    pickerMode === "year"
                      ? setYearPage((p) => p - 1)
                      : setViewYear((y) => y - 1)
                  }
                  className="rounded px-2 py-0.5 text-xs hover:bg-slate-200"
                >
                  ‹
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPickerMode((m) => (m === "year" ? "month" : "year"))
                  }
                  className="rounded px-2 py-0.5 text-sm font-semibold hover:bg-slate-200"
                >
                  {pickerMode === "year"
                    ? `${yearGridStart} – ${yearGridStart + 11}`
                    : viewYear}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pickerMode === "year"
                      ? setYearPage((p) => p + 1)
                      : setViewYear((y) => y + 1)
                  }
                  className="rounded px-2 py-0.5 text-xs hover:bg-slate-200"
                >
                  ›
                </button>
              </div>
              {pickerMode === "year" ? (
                <div className="grid grid-cols-4 gap-1">
                  {Array.from({ length: 12 }, (_, i) => yearGridStart + i).map((y) => (
                    <button
                      key={y}
                      type="button"
                      onClick={() => {
                        setViewYear(y);
                        setPickerMode("month");
                      }}
                      className={`rounded px-1 py-1 text-xs font-medium ${
                        y === viewYear
                          ? "bg-[#1d76c2] text-white"
                          : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                      }`}
                    >
                      {y}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-4 gap-1">
                  {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map(
                    (label, i) => {
                      const m = i + 1;
                      return (
                        <button
                          key={label}
                          type="button"
                          onClick={() => {
                            setViewMonth(m);
                            setPickerMode("none");
                          }}
                          className={`rounded px-1 py-1 text-xs font-medium ${
                            m === viewMonth
                              ? "bg-[#1d76c2] text-white"
                              : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    },
                  )}
                </div>
              )}
            </div>
          ) : null}
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-slate-500">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
              <div key={i}>{d}</div>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-1">
            {cells.map((d, i) => {
              if (d === null) return <div key={i} />;
              const iso = isoFromParts(viewYear, viewMonth, d);
              const inRange = start && end && iso >= start && iso <= end;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => handleDay(iso)}
                  className={`rounded px-1 py-1 text-xs ${
                    inRange ? "bg-[#1d76c2] text-white" : "hover:bg-slate-100"
                  }`}
                >
                  {d}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
