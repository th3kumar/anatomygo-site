-- Ask AnatomyGo (docs/ask/README.md): the tutor's settings, its anonymous turn log, the answer cache and the daily
-- spend counter, in a private schema the public API cannot read. The `ask` edge function reaches them only through
-- the service-role RPCs below; visitors can call none of them (feedback and usage events also go through the function).
--
-- NOT APPLIED YET. Apply in the Supabase SQL editor when the POC is ready, then run
-- supabase/checks/202612090001_verify.sql. Undo: supabase/rollback/202612090001_ask.sql.
--
-- Privacy (school users; India's DPDP Act counts everyone under 18 as a child): no account ids; device and IP are
-- stored only as daily-rotating HMAC hashes made in the edge function; a signed-in person as a stable HMAC hash of
-- their account id (user_key: their use can be followed across days, but it can't be turned back into the account
-- without the secret); question text arrives scrubbed of emails and long numbers; self-harm questions are stored as
-- "[not stored]". Turns and usage events are deleted after 90 days, feedback after a year (ask_private.purge).
--
-- First phase (Dec 2026): everything is logged on purpose, to learn what students ask and how the panel is used:
-- each turn in full (question, category, answer, actions, follow-ups, timings, tokens, cost), the panel's usage events
-- (open/close and how long, chips, links, pins, quiz taps, failed actions) and feedback (a vote on each answer, and
-- the form shown at the daily limit). The privacy page must say so before Ask is switched on.

create schema ask_private;
revoke all on schema ask_private from public, anon, authenticated;

-- One row. Edit in the dashboard (Table editor › ask_private.config); the function rereads it every minute.
create table ask_private.config(
 id integer primary key default 1 check(id=1),
 enabled boolean not null default false,
 model text not null default '' check(length(model)<=100),
 fallbacks text[] not null default '{}' check(cardinality(fallbacks)<=3),
 prompt_version text not null default 'v4' check(prompt_version ~ '^v[0-9]{1,4}$'),
 max_out integer not null default 350 check(max_out between 50 and 2000),
 -- Questions a day: 10 without signing in, then "sign in to keep asking"; 30 signed in (decided 11 Dec for launch). An IP may be a whole school.
 anon_per_day integer not null default 10 check(anon_per_day between 0 and 1000),
 signed_per_day integer not null default 30 check(signed_per_day between 0 and 5000),
 ip_per_day integer not null default 600 check(ip_per_day between 0 and 10000),
 daily_usd_cap numeric(8,2) not null default 2 check(daily_usd_cap between 0 and 1000),
 -- Set by the function when it switched Ask off by itself (e.g. 'credits': OpenRouter refused for billing). Switch it
 -- back on with: update ask_private.config set enabled=true, paused_reason=null where id=1;
 paused_reason text check(length(paused_reason)<=200),
 paused_at timestamptz,
 updated_at timestamptz not null default now()
);
insert into ask_private.config(id) values(1);

-- One row per question that reached the function. Column meanings follow the OpenTelemetry GenAI conventions
-- (model, input/cached/output tokens, time to first token) so an export to a tracing tool is a mapping, not a rewrite.
create table ask_private.turns(
 id uuid primary key,
 created_at timestamptz not null default now(),
 device text not null check(device ~ '^[0-9a-f]{32}$'),
 ip text not null check(ip ~ '^[0-9a-f]{32}$'),
 route text not null check(route in ('fast','cache','llm','stop','error','quota')),
 category text check(length(category)<=20),
 prompt_version text check(length(prompt_version)<=10),
 model text check(length(model)<=100),
 question text not null check(char_length(question)<=500),
 structures text[] not null default '{}' check(cardinality(structures)<=10),
 pins text[] not null default '{}' check(cardinality(pins)<=20),
 actions jsonb not null default '[]' check(jsonb_typeof(actions)='array' and pg_column_size(actions)<=8000),
 answer text check(char_length(answer)<=6000),
 flags text[] not null default '{}' check(cardinality(flags)<=40),
 dropped integer not null default 0 check(dropped>=0),
 tokens_in integer check(tokens_in>=0),
 tokens_cached integer check(tokens_cached>=0),
 tokens_out integer check(tokens_out>=0),
 usd numeric(10,6) check(usd>=0),
 ttft_ms integer check(ttft_ms>=0),
 total_ms integer not null check(total_ms>=0),
 error text check(length(error)<=200),
 client text not null default 'unknown' check(length(client)<=40),
 feedback smallint check(feedback in (-1,1)),
 note text check(char_length(note)<=300),
 feedback_at timestamptz,
 user_key text check(user_key ~ '^[0-9a-f]{32}$'),
 signed boolean not null default false,
 session uuid,
 source text check(length(source)<=24),
 -- What else the panel showed: evidence names, how they were found, follow-up chips, linked terms, the quiz target.
 meta jsonb not null default '{}' check(jsonb_typeof(meta)='object' and pg_column_size(meta)<=8000)
);
create index turns_created on ask_private.turns(created_at desc);
create index turns_device on ask_private.turns(device, created_at desc);
create index turns_ip on ask_private.turns(ip, created_at desc);
create index turns_user on ask_private.turns(user_key, created_at desc) where user_key is not null;

-- What happens in the panel besides questions, batched by the browser: open and close (with how long it was open),
-- chips, linked terms, cited pins, quiz taps, actions the viewer couldn't do, sign-in prompts.
create table ask_private.events(
 id bigint generated always as identity primary key,
 created_at timestamptz not null default now(),
 at timestamptz not null,
 device text not null check(device ~ '^[0-9a-f]{32}$'),
 user_key text check(user_key ~ '^[0-9a-f]{32}$'),
 session uuid not null,
 turn uuid,
 kind text not null check(kind in ('open','close','chip','term','cite','quiz','action_failed','retry','signin_prompt','signin_click','limit','new','starter','choose')),
 ms integer check(ms between 0 and 86400000),
 data jsonb not null default '{}' check(jsonb_typeof(data)='object' and pg_column_size(data)<=2000),
 client text not null default 'unknown' check(length(client)<=40)
);
create index events_created on ask_private.events(created_at desc);
create index events_session on ask_private.events(session, at);

-- Written feedback: a vote and note on one answer (kind 'answer', also copied onto the turn), the form at the daily
-- limit ('limit'), or anywhere else in the panel ('general'). rating: -1/1 for an answer, 1–5 for the forms.
create table ask_private.feedback(
 id bigint generated always as identity primary key,
 created_at timestamptz not null default now(),
 device text not null check(device ~ '^[0-9a-f]{32}$'),
 user_key text check(user_key ~ '^[0-9a-f]{32}$'),
 session uuid,
 turn uuid,
 kind text not null check(kind in ('answer','limit','general')),
 rating smallint check(rating between -1 and 5),
 text text check(char_length(text)<=2000),
 client text not null default 'unknown' check(length(client)<=40)
);
create index feedback_created on ask_private.feedback(created_at desc);

-- Answers that passed every check, replayed for the same intent + structure (e.g. 'v3|function|FJ3156').
-- Unapproved entries are served for 7 days; approved ones until you unapprove them.
create table ask_private.answer_cache(
 key text primary key check(length(key) between 3 and 200),
 payload jsonb not null check(jsonb_typeof(payload)='array' and pg_column_size(payload)<=20000),
 approved boolean not null default false,
 hits integer not null default 0 check(hits>=0),
 created_at timestamptz not null default now()
);

-- Today's model spend in US dollars (UTC days), for the daily cap.
create table ask_private.spend(day date primary key, usd numeric(10,4) not null default 0 check(usd>=0));

alter table ask_private.config enable row level security;
alter table ask_private.turns enable row level security;
alter table ask_private.answer_cache enable row level security;
alter table ask_private.spend enable row level security;
alter table ask_private.events enable row level security;
alter table ask_private.feedback enable row level security;
revoke all on all tables in schema ask_private from public, anon, authenticated;

-- ---------------------------------------------------------------- edge function RPCs (service role only)

create function public.ask_config() returns jsonb language sql stable security definer set search_path='' as $$
 select to_jsonb(c)-'id'-'updated_at' from ask_private.config c where c.id=1
$$;

-- Answered questions today (since midnight UTC) for this device hash (signed-out questions only), this signed-in
-- person (p_user, their user_key), and this IP hash; every turn of the device in the last minute; today's spend.
-- Called in parallel with the model.
create function public.ask_gate(p_device text,p_ip text,p_user text default null) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'device',(select count(*) from ask_private.turns t where t.device=p_device and not t.signed and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  'user',case when p_user is null then 0 else (select count(*) from ask_private.turns t where t.user_key=p_user and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')) end,
  'ip',(select count(*) from ask_private.turns t where t.ip=p_ip and t.route in ('llm','cache') and t.created_at>=date_trunc('day',now(),'UTC')),
  -- Every turn in the last minute, answered or not: the burst limit ("One moment") in the handler.
  'minute',(select count(*) from ask_private.turns t where t.device=p_device and t.created_at>now()-interval '1 minute'),
  'usd',coalesce((select s.usd from ask_private.spend s where s.day=(now() at time zone 'utc')::date),0))
$$;

-- One turn, written after the answer has been sent. A repeated id is ignored (a retried log call).
create function public.ask_log(p jsonb) returns void language plpgsql security definer set search_path='' as $$
declare v_usd numeric := coalesce(nullif(p->>'usd','')::numeric,0);
begin
 insert into ask_private.turns(id,device,ip,route,category,prompt_version,model,question,structures,pins,actions,answer,flags,dropped,
  tokens_in,tokens_cached,tokens_out,usd,ttft_ms,total_ms,error,client,user_key,signed,session,source,meta)
 select x.id,x.device,x.ip,x.route,x.category,x.prompt_version,x.model,x.question,coalesce(x.structures,'{}'),coalesce(x.pins,'{}'),
  coalesce(x.actions,'[]'),x.answer,coalesce(x.flags,'{}'),coalesce(x.dropped,0),x.tokens_in,x.tokens_cached,x.tokens_out,x.usd,x.ttft_ms,
  x.total_ms,x.error,coalesce(x.client,'unknown'),x.user_key,coalesce(x.signed,false),x.session,x.source,coalesce(x.meta,'{}')
 from jsonb_populate_record(null::ask_private.turns,p) x
 on conflict (id) do nothing;
 if found and v_usd>0 then
  insert into ask_private.spend(day,usd) values((now() at time zone 'utc')::date,v_usd)
  on conflict (day) do update set usd=ask_private.spend.usd+excluded.usd;
 end if;
end;$$;

create function public.ask_cache_get(p_key text) returns jsonb language sql volatile security definer set search_path='' as $$
 update ask_private.answer_cache c set hits=c.hits+1
 where c.key=p_key and (c.approved or c.created_at>now()-interval '7 days')
 returning c.payload
$$;

create function public.ask_cache_put(p_key text,p_payload jsonb) returns void language sql volatile security definer set search_path='' as $$
 insert into ask_private.answer_cache(key,payload) values(p_key,p_payload)
 on conflict (key) do update set payload=excluded.payload,created_at=now(),hits=0
 where not ask_private.answer_cache.approved and ask_private.answer_cache.created_at<=now()-interval '7 days'
$$;

-- Panel usage events, a batch at a time (at most 50), written as the function received them.
create function public.ask_events(p jsonb) returns void language sql security definer set search_path='' as $$
 insert into ask_private.events(at,device,user_key,session,turn,kind,ms,data,client)
 select x.at,x.device,x.user_key,x.session,x.turn,x.kind,x.ms,coalesce(x.data,'{}'),coalesce(x.client,'unknown')
 from jsonb_populate_recordset(null::ask_private.events,p) x
 limit 50
$$;

-- One piece of feedback. A vote on an answer is also copied onto its turn, once per turn, within a day of it, and only
-- by the device that asked (the turn id is a random UUID only that browser received).
create function public.ask_feedback_save(p jsonb) returns void language plpgsql security definer set search_path='' as $$
declare r ask_private.feedback := jsonb_populate_record(null::ask_private.feedback,p);
begin
 if r.kind='answer' and (r.rating is null or r.rating not in (-1,1)) then raise exception 'An answer is rated 1 or -1'; end if;
 if r.kind in ('limit','general') and r.rating is not null and r.rating not between 1 and 5 then raise exception 'A form is rated 1 to 5'; end if;
 insert into ask_private.feedback(device,user_key,session,turn,kind,rating,text,client)
 values(r.device,r.user_key,r.session,r.turn,r.kind,r.rating,nullif(left(btrim(coalesce(r.text,'')),2000),''),coalesce(r.client,'unknown'));
 if r.kind='answer' and r.turn is not null then
  update ask_private.turns t set feedback=r.rating,note=nullif(left(btrim(coalesce(r.text,'')),300),''),feedback_at=now()
  where t.id=r.turn and t.device=r.device and t.feedback is null and t.created_at>now()-interval '1 day';
 end if;
end;$$;

-- The function switches Ask off by itself when the model provider refuses for account reasons (no credit, bad key):
-- every answer would fail until someone fixes the account, so the UI hides instead. Only an "on" config is changed.
create function public.ask_pause(p_reason text) returns void language sql security definer set search_path='' as $$
 update ask_private.config set enabled=false, paused_reason=left(p_reason,200), paused_at=now(), updated_at=now()
 where id=1 and enabled
$$;

-- Production alerts (scripts/ask-alerts.mjs, hourly from .github/workflows/ask-alerts.yml): the last p_hours of turns
-- and feedback, today's spend, and the problems worth a look. Each alert has a stable code, so the alert issue changes
-- only when the problems do. Read-only.
create function public.ask_health(p_hours integer default 1) returns jsonb language sql stable security definer set search_path='' as $$
 with c as (select * from ask_private.config where id=1),
 t as (select * from ask_private.turns where created_at>now()-make_interval(hours=>greatest(1,least(p_hours,168)))),
 day as (select * from ask_private.turns where created_at>=date_trunc('day',now(),'UTC')),
 s as (
  select
   (select count(*) from t) as turns,
   (select count(*) from t where route in ('llm','cache','fast')) as answered,
   (select count(*) from t where route='error') as errors,
   (select count(*) from t where error like 'provider_down:40%') as account_errors,
   (select count(*) from t where error like 'timeout%') as timeouts,
   (select count(*) from t where 'burst'=any(flags)) as bursts,
   (select count(*) from t where 'limit:ip'=any(flags)) as ip_limits,
   (select percentile_disc(0.9) within group (order by ttft_ms) from t where route='llm' and ttft_ms is not null) as ttft_p90,
   (select count(*) from t where route='llm') as llm,
   (select count(*) filter (where feedback=-1) from day) as down_today,
   (select count(*) filter (where feedback is not null) from day) as votes_today,
   coalesce((select usd from ask_private.spend where day=(now() at time zone 'utc')::date),0) as spend
 )
 select jsonb_build_object(
  'hours',greatest(1,least(p_hours,168)),
  'enabled',c.enabled,'paused_reason',c.paused_reason,'paused_at',c.paused_at,
  'turns',s.turns,'answered',s.answered,'errors',s.errors,'account_errors',s.account_errors,'timeouts',s.timeouts,
  'bursts',s.bursts,'ip_limits',s.ip_limits,'ttft_p90_ms',s.ttft_p90,'spend_today_usd',s.spend,'daily_usd_cap',c.daily_usd_cap,
  'thumbs_down_today',s.down_today,'votes_today',s.votes_today,
  'alerts',coalesce((select jsonb_agg(a) from (
   select jsonb_build_object('level','critical','code','paused','text','Ask switched itself off: '||c.paused_reason||'. Fix the account, then: update ask_private.config set enabled=true, paused_reason=null where id=1;') a where not c.enabled and c.paused_reason is not null
   union all select jsonb_build_object('level','critical','code','account','text',s.account_errors||' answers refused by the model provider for account reasons (credit or key) in the last '||p_hours||' h.') where s.account_errors>0
   union all select jsonb_build_object('level','critical','code','spend_cap','text','Today''s spend $'||round(s.spend,2)||' reached the $'||c.daily_usd_cap||' cap: Ask is off until midnight UTC.') where s.spend>=c.daily_usd_cap
   union all select jsonb_build_object('level','warning','code','spend_high','text','Today''s spend $'||round(s.spend,2)||' is over 80% of the $'||c.daily_usd_cap||' cap.') where s.spend>=c.daily_usd_cap*0.8 and s.spend<c.daily_usd_cap
   union all select jsonb_build_object('level','warning','code','errors','text',s.errors||' of '||s.turns||' questions failed in the last '||p_hours||' h.') where s.turns>=10 and s.errors::numeric/s.turns>0.1
   union all select jsonb_build_object('level','warning','code','timeouts','text',s.timeouts||' answers timed out in the last '||p_hours||' h.') where s.timeouts>=3
   union all select jsonb_build_object('level','warning','code','slow','text','First word p90 is '||s.ttft_p90||' ms (over 4 s).') where s.llm>=10 and s.ttft_p90>4000
   union all select jsonb_build_object('level','warning','code','bursts','text',s.bursts||' "too many at once" refusals in the last '||p_hours||' h: someone may be scripting Ask.') where s.bursts>=20
   union all select jsonb_build_object('level','warning','code','ip_cap','text',s.ip_limits||' questions refused by the per-network cap in the last '||p_hours||' h (a school, or abuse).') where s.ip_limits>=10
   union all select jsonb_build_object('level','warning','code','thumbs_down','text',s.down_today||' of '||s.votes_today||' votes today are 👎.') where s.votes_today>=5 and s.down_today::numeric/s.votes_today>0.4
  ) x),'[]'::jsonb))
 from c, s
$$;

-- ---------------------------------------------------------------- retention

create function ask_private.purge() returns void language sql security definer set search_path='' as $$
 delete from ask_private.turns where created_at<now()-interval '90 days';
 delete from ask_private.events where created_at<now()-interval '90 days';
 delete from ask_private.feedback where created_at<now()-interval '365 days';
 delete from ask_private.answer_cache where not approved and created_at<now()-interval '30 days';
 delete from ask_private.spend where day<(now() at time zone 'utc')::date-400;
$$;
-- Daily at 03:17 UTC when pg_cron is installed. If it isn't, the verify check says so: install pg_cron
-- (Dashboard › Database › Extensions) and run the select inside this block.
do $$begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  perform cron.schedule('ask-purge','17 3 * * *','select ask_private.purge()');
 end if;
end$$;

revoke all on function public.ask_config(),public.ask_gate(text,text,text),public.ask_log(jsonb),public.ask_cache_get(text),
 public.ask_cache_put(text,jsonb),public.ask_events(jsonb),public.ask_feedback_save(jsonb),public.ask_pause(text),public.ask_health(integer),ask_private.purge() from public,anon,authenticated;
grant execute on function public.ask_config(),public.ask_gate(text,text,text),public.ask_log(jsonb),public.ask_cache_get(text),
 public.ask_cache_put(text,jsonb),public.ask_events(jsonb),public.ask_feedback_save(jsonb),public.ask_pause(text),public.ask_health(integer) to service_role;

-- The site's switch for the whole Ask UI (app/flags.ts reads site_flags; off = no Ask anywhere on the page). Both this
-- and ask_private.config.enabled must be on for visitors to see Ask. Testers use ?ask=1 regardless of the flag.
insert into public.site_flags(name,note) values
 ('ask','Ask AnatomyGo (AI tutor): the Ask row in search, the Ask box on cards and the panel. Also needs ask_private.config.enabled.')
on conflict (name) do nothing;
