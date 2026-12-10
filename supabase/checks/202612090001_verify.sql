-- Run in the Supabase SQL editor straight AFTER applying migrations/202612090001_ask.sql. Read-only.
-- Every row should say ok, except the purge job, which says CHECK until pg_cron is installed and the job scheduled.
select check_name, case when passed then 'ok' else 'CHECK' end as result, detail from (
 select 'private schema exists' as check_name, exists(select 1 from pg_namespace where nspname='ask_private') as passed, 'ask_private' as detail
 union all select 'the API cannot see the schema',
  not has_schema_privilege('anon','ask_private','usage') and not has_schema_privilege('authenticated','ask_private','usage'), 'anon, authenticated: no usage'
 union all select 'row level security on every table',
  (select bool_and(relrowsecurity) from pg_class where relnamespace='ask_private'::regnamespace and relkind='r'), 'config, turns, events, feedback, answer_cache, spend'
 union all select 'tutor is switched off until you turn it on',
  (select not enabled from ask_private.config where id=1), (select 'enabled = '||enabled::text||', model = '''||model||'''' from ask_private.config where id=1)
 union all select 'edge-function RPCs are service-role only',
  not has_function_privilege('anon','public.ask_log(jsonb)','execute') and not has_function_privilege('authenticated','public.ask_log(jsonb)','execute')
  and not has_function_privilege('anon','public.ask_gate(text,text,text)','execute') and not has_function_privilege('anon','public.ask_config()','execute')
  and not has_function_privilege('anon','public.ask_events(jsonb)','execute') and not has_function_privilege('anon','public.ask_feedback_save(jsonb)','execute')
  and not has_function_privilege('anon','public.ask_pause(text)','execute') and not has_function_privilege('anon','public.ask_health(integer)','execute')
  and not has_function_privilege('anon','public.ask_cache_get(text)','execute') and not has_function_privilege('anon','public.ask_cache_put(text,jsonb)','execute')
  and has_function_privilege('service_role','public.ask_log(jsonb)','execute'), 'ask_config, ask_gate, ask_log, ask_cache_get, ask_cache_put, ask_events, ask_feedback_save'
 union all select 'site flag for the Ask UI exists (off until you switch it on)',
  exists(select 1 from public.site_flags where name='ask'), (select 'ask = '||enabled::text from public.site_flags where name='ask')
 union all select 'daily limits: 10 signed out, 30 signed in',
  (select anon_per_day=10 and signed_per_day=30 from ask_private.config where id=1), (select 'anon '||anon_per_day||', signed '||signed_per_day from ask_private.config where id=1)
 union all select 'purge job scheduled (90-day retention)',
  exists(select 1 from pg_extension where extname='pg_cron') and exists(select 1 from pg_class where relname='job' and relnamespace=(select oid from pg_namespace where nspname='cron')),
  'needs pg_cron, then: select cron.schedule(''ask-purge'',''17 3 * * *'',''select ask_private.purge()'')'
) checks;
