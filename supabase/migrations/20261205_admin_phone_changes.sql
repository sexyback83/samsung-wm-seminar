-- 관리자 일정 관리 / 신청자 연락처 / 고객 변경·취소 / 동의 기록
-- 관리자 비밀번호 해시는 이 파일에 넣지 않는다(DB에만 저장, app_admin 참고).

-- 1) 신청자 연락처, 동의 시각, 변경 이력
alter table public.seminar_applications
  add column fc_phone text not null default '',
  add column consented_at timestamptz,
  add column updated_at timestamptz not null default now(),
  add column cancelled_at timestamptz,
  add column prev_customer_name text;
alter table public.seminar_applications alter column fc_phone drop default;
alter table public.seminar_applications
  add constraint seminar_applications_phone_chk check (fc_phone ~ '^0[0-9]{8,10}$');

-- 2) 같은 신청자(지점+이름+연락처)가 같은 일정에 같은 고객을 중복 등록하지 못하게(취소 건 제외)
drop index if exists public.seminar_applications_dedup;
create unique index seminar_applications_dedup
  on public.seminar_applications (seminar_id, branch, fc_name, fc_phone, customer_name)
  where cancelled_at is null;
create index seminar_applications_owner_idx
  on public.seminar_applications (seminar_id, branch, fc_name, fc_phone)
  where cancelled_at is null;

-- 3) 신청이 있는 일정이 실수로 지워져 신청 내역이 함께 사라지는 일 방지
alter table public.seminar_applications
  drop constraint seminar_applications_seminar_id_fkey,
  add constraint seminar_applications_seminar_id_fkey
    foreign key (seminar_id) references public.seminars(id) on delete restrict;

-- 4) 관리자 계정(비밀번호는 PBKDF2 해시로만 저장) / 호출 횟수 기록
create table public.app_admin (
  id text primary key,
  pw_hash text not null,
  updated_at timestamptz not null default now()
);
create table public.api_hits (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  kind text not null,
  created_at timestamptz not null default now()
);
create index api_hits_lookup_idx on public.api_hits (kind, ip_hash, created_at);

alter table public.app_admin enable row level security;
alter table public.api_hits enable row level security;
revoke all on public.app_admin from anon, authenticated;
revoke all on public.api_hits from anon, authenticated;

-- 5) 관리자 화면용 일정 목록(신청 인원 포함)
create or replace function public.admin_seminar_list()
returns table (id uuid, kind text, title text, starts_at timestamptz, venue text,
               is_open boolean, applicants bigint)
language sql stable
as $fn$
  select s.id, s.kind, s.title, s.starts_at, s.venue, s.is_open,
         (select count(*) from public.seminar_applications a
           where a.seminar_id = s.id and a.cancelled_at is null)
  from public.seminars s
  order by s.starts_at;
$fn$;

-- 6) 매일 아침 엑셀용 조회: 신규 / 변경 / 취소 / 기존 으로 구분
--    신청이 하나도 없으면 kind 등이 null 인 1행만 나온다(win_start, win_end 확인용).
create or replace function public.daily_export()
returns table (win_start text, win_end text, kind text, starts_kst text, branch text,
               fc_name text, customer_name text, prev_customer_name text, status text)
language sql stable
as $fn$
  with w as (
    select coalesce((select max(cutoff_at) from public.export_log), '-infinity'::timestamptz) as s,
           now() as e
  ),
  t as (select (date_trunc('day', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul' as d)
  select w.s::text, w.e::text, x.kind, x.starts_kst, x.branch, x.fc_name,
         x.customer_name, x.prev_customer_name, x.status
  from w
  left join lateral (
    select s.kind, s.starts_at,
           to_char(s.starts_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') as starts_kst,
           a.branch, a.fc_name, a.customer_name, a.prev_customer_name,
           case
             when a.cancelled_at is not null then 'cancelled'
             when a.created_at > w.s then 'new'
             when a.updated_at > w.s and a.prev_customer_name is not null
                  and a.prev_customer_name <> a.customer_name then 'changed'
             else 'existing'
           end as status
    from public.seminar_applications a
    join public.seminars s on s.id = a.seminar_id
    cross join t
    where a.created_at <= w.e
      and s.starts_at >= t.d
      and (a.cancelled_at is null or (a.cancelled_at > w.s and a.created_at <= w.s))
  ) x on true
  order by x.starts_at,
           array_position(array['new','changed','cancelled','existing'], x.status),
           x.branch, x.fc_name, x.customer_name;
$fn$;

revoke execute on function public.admin_seminar_list() from public, anon, authenticated;
revoke execute on function public.daily_export() from public, anon, authenticated;
grant execute on function public.admin_seminar_list() to service_role;
grant execute on function public.daily_export() to service_role;
