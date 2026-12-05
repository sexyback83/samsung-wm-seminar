-- 보안 점검(function_search_path_mutable) 조치: 함수의 search_path 고정
alter function public.admin_seminar_list() set search_path = public, pg_temp;
alter function public.daily_export() set search_path = public, pg_temp;
