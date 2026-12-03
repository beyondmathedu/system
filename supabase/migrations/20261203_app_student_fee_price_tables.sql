-- Per-academic-year tuition price tables.
--
-- Rationale: the previous model had a single "legacy + current" pair with one
-- global switch date, so raising the price for a future year (e.g. 2028) also
-- changed every month from the switch date onward — including already-billed
-- 2026/2027 arrears.
--
-- This table stores one price table per academic year (Sept 1 → Aug 31),
-- keyed by the calendar year the academic year starts in (2026 = AY 2026-27).
-- `effective_from` is the first calendar month that uses the table, which
-- allows a mid-year price change (e.g. 2028-01-01) without touching 2027.
--
-- Each row keeps the legacy/current split so the existing rules still apply
-- *within* that academic year:
--   - month-end >= global_price_switch_date → everyone uses `current_*`
--   - else students listed in current_price_student_ids use `current_*`
--   - else everyone uses `legacy_*`
--
-- The legacy single-row table (app_student_fee_tier_settings) is kept as a
-- fallback: if this table has no rows the app behaves exactly as before.

create table if not exists public.app_student_fee_price_tables (
  id serial primary key,
  academic_start_year integer not null,
  effective_from date not null,
  global_price_switch_date date not null default '2026-09-01',
  legacy_f_low_tier_1_8 numeric(10, 2) not null default 230,
  legacy_f_low_tier_9_plus numeric(10, 2) not null default 210,
  legacy_f_high_tier_1_8 numeric(10, 2) not null default 280,
  legacy_f_high_tier_9_plus numeric(10, 2) not null default 250,
  current_f_low_tier_1_8 numeric(10, 2) not null default 270,
  current_f_low_tier_9_plus numeric(10, 2) not null default 250,
  current_f_high_tier_1_8 numeric(10, 2) not null default 320,
  current_f_high_tier_9_plus numeric(10, 2) not null default 300,
  current_price_student_ids text not null default '',
  lesson_tier_break_after smallint not null default 8
    check (lesson_tier_break_after >= 1 and lesson_tier_break_after <= 24),
  note text not null default '',
  updated_at timestamptz not null default now(),
  constraint app_student_fee_price_tables_year_unique unique (academic_start_year)
);

comment on table public.app_student_fee_price_tables is
  'Per-academic-year tuition price tables. academic_start_year = calendar year the AY starts (2026 = AY 2026-27). effective_from = first calendar month using this table.';

comment on column public.app_student_fee_price_tables.effective_from is
  'First calendar month (inclusive) that uses this price table. Usually Sept 1 of academic_start_year.';

comment on column public.app_student_fee_price_tables.global_price_switch_date is
  'Within this academic year: from this date onward everyone uses the current_* prices.';

create index if not exists idx_app_student_fee_price_tables_year
  on public.app_student_fee_price_tables (academic_start_year);

alter table public.app_student_fee_price_tables enable row level security;

drop policy if exists "allow all app_student_fee_price_tables" on public.app_student_fee_price_tables;
create policy "allow all app_student_fee_price_tables"
  on public.app_student_fee_price_tables for all using (true) with check (true);

-- Seed from the existing single-row settings so behaviour is unchanged after
-- the code switch. Two rows so the pre-September 2026 months (AY 2025-26,
-- fee system starts 2026-05) keep resolving to the legacy prices exactly as
-- they do today.
insert into public.app_student_fee_price_tables (
  academic_start_year,
  effective_from,
  global_price_switch_date,
  legacy_f_low_tier_1_8,
  legacy_f_low_tier_9_plus,
  legacy_f_high_tier_1_8,
  legacy_f_high_tier_9_plus,
  current_f_low_tier_1_8,
  current_f_low_tier_9_plus,
  current_f_high_tier_1_8,
  current_f_high_tier_9_plus,
  current_price_student_ids,
  lesson_tier_break_after,
  note
)
select
  2025,
  '2026-05-01'::date,
  coalesce(global_price_switch_date, '2026-09-01'::date),
  coalesce(nullif(f_low_tier_1_8, 0), 230),
  coalesce(nullif(f_low_tier_9_plus, 0), 210),
  coalesce(nullif(f_high_tier_1_8, 0), 280),
  coalesce(nullif(f_high_tier_9_plus, 0), 250),
  coalesce(nullif(current_f_low_tier_1_8, 0), 270),
  coalesce(nullif(current_f_low_tier_9_plus, 0), 250),
  coalesce(nullif(current_f_high_tier_1_8, 0), 320),
  coalesce(nullif(current_f_high_tier_9_plus, 0), 300),
  current_price_student_ids,
  lesson_tier_break_after,
  'seeded from app_student_fee_tier_settings'
from public.app_student_fee_tier_settings
where id = 1
on conflict (academic_start_year) do nothing;

insert into public.app_student_fee_price_tables (
  academic_start_year,
  effective_from,
  global_price_switch_date,
  legacy_f_low_tier_1_8,
  legacy_f_low_tier_9_plus,
  legacy_f_high_tier_1_8,
  legacy_f_high_tier_9_plus,
  current_f_low_tier_1_8,
  current_f_low_tier_9_plus,
  current_f_high_tier_1_8,
  current_f_high_tier_9_plus,
  current_price_student_ids,
  lesson_tier_break_after,
  note
)
select
  2026,
  '2026-09-01'::date,
  coalesce(global_price_switch_date, '2026-09-01'::date),
  coalesce(nullif(f_low_tier_1_8, 0), 230),
  coalesce(nullif(f_low_tier_9_plus, 0), 210),
  coalesce(nullif(f_high_tier_1_8, 0), 280),
  coalesce(nullif(f_high_tier_9_plus, 0), 250),
  coalesce(nullif(current_f_low_tier_1_8, 0), 270),
  coalesce(nullif(current_f_low_tier_9_plus, 0), 250),
  coalesce(nullif(current_f_high_tier_1_8, 0), 320),
  coalesce(nullif(current_f_high_tier_9_plus, 0), 300),
  current_price_student_ids,
  lesson_tier_break_after,
  'seeded from app_student_fee_tier_settings'
from public.app_student_fee_tier_settings
where id = 1
on conflict (academic_start_year) do nothing;
