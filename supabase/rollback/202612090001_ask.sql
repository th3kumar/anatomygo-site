-- Undo supabase/migrations/202612090001_ask.sql: removes the tutor's RPCs, its purge job and the ask_private schema
-- with all its data (settings, turn log, usage events, feedback, answer cache, spend). The site itself never depends on these.
do $$begin
 -- Nested on purpose: cron.job only exists when pg_cron is installed, and PL/pgSQL plans a statement when it runs.
 if exists(select 1 from pg_extension where extname='pg_cron') then
  if exists(select 1 from cron.job where jobname='ask-purge') then perform cron.unschedule('ask-purge'); end if;
 end if;
end$$;
drop function if exists public.ask_health(integer);
drop function if exists public.ask_pause(text);
drop function if exists public.ask_feedback_save(jsonb);
delete from public.site_flags where name='ask';
drop function if exists public.ask_events(jsonb);
drop function if exists public.ask_cache_put(text,jsonb);
drop function if exists public.ask_cache_get(text);
drop function if exists public.ask_log(jsonb);
drop function if exists public.ask_gate(text,text,text);
drop function if exists public.ask_config();
drop schema if exists ask_private cascade;
