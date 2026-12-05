-- 세미나 강사 칸 추가 (신청 화면 일정 선택에 표시, 엑셀에는 넣지 않음)
alter table public.seminars add column instructor text;

-- 제목 끝의 "(강사명)" 을 강사 칸으로 옮긴다
update public.seminars
   set instructor = btrim(substring(title from '\(([^)]*)\)\s*$')),
       title = btrim(regexp_replace(title, '\s*\([^)]*\)\s*$', ''))
 where title ~ '\([^)]*\)\s*$';

-- 관리자 일정 목록에 강사 포함 (반환 열이 바뀌므로 함수를 다시 만든다)
drop function if exists public.admin_seminar_list();
create function public.admin_seminar_list()
returns table (id uuid, kind text, title text, starts_at timestamptz, venue text,
               instructor text, is_open boolean, applicants bigint)
language sql stable
set search_path = public, pg_temp
as $fn$
  select s.id, s.kind, s.title, s.starts_at, s.venue, s.instructor, s.is_open,
         (select count(*) from public.seminar_applications a
           where a.seminar_id = s.id and a.cancelled_at is null)
  from public.seminars s
  order by s.starts_at;
$fn$;
revoke execute on function public.admin_seminar_list() from public, anon, authenticated;
grant execute on function public.admin_seminar_list() to service_role;
