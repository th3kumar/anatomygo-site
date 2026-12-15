-- Ask: commands don't use up the question burst (16 Dec 2026).
-- Commands ("hide", "add organs", "zoom out") are answered by the function without the model, for free. They never
-- counted towards the daily limit (only 'llm' and 'cache' turns do), but they did count in the one-minute burst limit,
-- so a student who clicked through a few commands and then asked a question was told to wait. ask_gate() now also
-- returns minute_asked: the turns of the last minute that weren't commands. The function checks questions against it
-- and commands, with a larger limit, against minute (every turn). Same signature and grants: create or replace.
create or replace function public.ask_gate(p_device text,p_ip text,p_user text default null) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'device',(select count(*) from ask_private.turns t where t.device=p_device and not t.signed and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  'user',case when p_user is null then 0 else (select count(*) from ask_private.turns t where t.user_key=p_user and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')) end,
  'ip',(select count(*) from ask_private.turns t where t.ip=p_ip and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  -- Every turn in the last minute, answered or not: the burst limit for commands in the handler.
  'minute',(select count(*) from ask_private.turns t where t.device=p_device and t.created_at>now()-interval '1 minute'),
  -- The same without commands: the burst limit for questions ("One moment").
  'minute_asked',(select count(*) from ask_private.turns t where t.device=p_device and t.route<>'fast' and t.created_at>now()-interval '1 minute'),
  'usd',coalesce((select s.usd from ask_private.spend s where s.day=(now() at time zone 'utc')::date),0))
$$;
