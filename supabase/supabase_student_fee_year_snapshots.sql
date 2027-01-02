-- Run in Supabase SQL Editor. Idempotent: safe to re-run.
--
-- Annual fee snapshots let 2027/2028/2029 bootstrap read one compact row per
-- student per locked year instead of re-querying every historical month from
-- student_monthly_fee_records. Locking a year is reversible: re-run this file
-- (or call lock_fee_year_snapshot(year)) after correcting old records.

create table if not exists public.student_fee_year_snapshots (
  year integer not null,
  student_id text not null references public.students(id) on delete cascade,
  months jsonb not null default '{}'::jsonb,
  locked_at timestamptz not null default now(),
  primary key (year, student_id)
);

create index if not exists idx_student_fee_year_snapshots_year
  on public.student_fee_year_snapshots (year);

alter table public.student_fee_year_snapshots enable row level security;

drop policy if exists "allow all student_fee_year_snapshots" on public.student_fee_year_snapshots;
create policy "allow all student_fee_year_snapshots"
  on public.student_fee_year_snapshots
  for all
  using (true)
  with check (true);

-- Rebuild the snapshot for one calendar year from student_monthly_fee_records.
-- `months` maps "MM" -> the normalized fee record fields for that month.
create or replace function public.lock_fee_year_snapshot(target_year integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  delete from public.student_fee_year_snapshots where year = target_year;

  insert into public.student_fee_year_snapshots (year, student_id, months, locked_at)
  select
    target_year,
    r.student_id,
    jsonb_object_agg(
      lpad(r.month::text, 2, '0'),
      jsonb_build_object(
        'student_id', r.student_id,
        'year', r.year,
        'month', r.month,
        'submitted_amount', coalesce(r.submitted_amount, 0),
        'submitted_lesson_count', r.submitted_lesson_count,
        'lesson_unit_price', r.lesson_unit_price,
        'fee_pricing_grade', r.fee_pricing_grade,
        'remarks', coalesce(r.remarks, ''),
        'makeup_remarks', coalesce(r.makeup_remarks, ''),
        'balance_due_remarks', coalesce(r.balance_due_remarks, '')
      )
    ),
    now()
  from public.student_monthly_fee_records r
  where r.year = target_year
  group by r.student_id;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- Lock 2026 (fee system start year) as the base for every later sheet.
select public.lock_fee_year_snapshot(2026) as students_locked_for_2026;

-- To lock a completed year later, run e.g.:
-- select public.lock_fee_year_snapshot(2027);
