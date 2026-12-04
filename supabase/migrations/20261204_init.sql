-- 삼성생명 WM지역단 세미나 신청: 초기 스키마
-- 모든 테이블은 RLS 활성화 + anon/authenticated 권한 회수.
-- 신청 저장은 Edge Function(seminar-api)이 service role로만 수행한다.

create table public.seminars (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('VIP','JOB')),
  title text not null,
  starts_at timestamptz not null,
  venue text,
  is_open boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.seminar_applications (
  id bigint generated always as identity primary key,
  submission_id uuid not null,
  seminar_id uuid not null references public.seminars(id) on delete cascade,
  branch text not null check (branch in (
    '헤리티지 강남센터','헤리티지 삼성센터','헤리티지 서울센터',
    '타워펠리스FP','타워펠리스 강남FP','타워펠리스 반트FP')),
  fc_name text not null check (char_length(fc_name) between 1 and 30),
  customer_name text not null check (char_length(customer_name) between 1 and 30),
  ip_hash text,
  created_at timestamptz not null default now()
);

create unique index seminar_applications_dedup
  on public.seminar_applications (seminar_id, branch, fc_name, customer_name);
create index seminar_applications_created_idx
  on public.seminar_applications (created_at);
create index seminar_applications_ip_idx
  on public.seminar_applications (ip_hash, created_at);

-- 매일 아침 엑셀 발송 기록(직전 발송 이후 신규분만 보내기 위한 기준 시각)
create table public.export_log (
  id bigint generated always as identity primary key,
  cutoff_at timestamptz not null,
  row_count int not null,
  recipient text,
  sent_at timestamptz not null default now()
);

alter table public.seminars enable row level security;
alter table public.seminar_applications enable row level security;
alter table public.export_log enable row level security;
revoke all on public.seminars from anon, authenticated;
revoke all on public.seminar_applications from anon, authenticated;
revoke all on public.export_log from anon, authenticated;

-- 임시 샘플 일정(실제 일정으로 교체할 것)
insert into public.seminars (kind, title, starts_at, venue) values
  ('VIP','VIP 세미나 [샘플]','2026-12-16 19:00+09','장소 미정(샘플)'),
  ('VIP','VIP 세미나 [샘플]','2027-01-13 19:00+09','장소 미정(샘플)'),
  ('JOB','잡 세미나 [샘플]','2026-12-12 14:00+09','장소 미정(샘플)'),
  ('JOB','잡 세미나 [샘플]','2027-01-09 14:00+09','장소 미정(샘플)');
