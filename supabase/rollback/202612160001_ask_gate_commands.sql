-- Undo 202612160001_ask_gate_commands.sql: ask_gate() as 202612090001_ask.sql made it (no minute_asked).
create or replace function public.ask_gate(p_device text,p_ip text,p_user text default null) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'device',(select count(*) from ask_private.turns t where t.device=p_device and not t.signed and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  'user',case when p_user is null then 0 else (select count(*) from ask_private.turns t where t.user_key=p_user and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')) end,
  'ip',(select count(*) from ask_private.turns t where t.ip=p_ip and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  -- Every turn in the last minute, answered or not: the burst limit ("One moment") in the handler.
  'minute',(select count(*) from ask_private.turns t where t.device=p_device and t.created_at>now()-interval '1 minute'),
  'usd',coalesce((select s.usd from ask_private.spend s where s.day=(now() at time zone 'utc')::date),0))
$$;
