-- Ask tutor permissions and RPC behaviour (202612090001_ask.sql). Run by supabase/tests/run.sh on a disposable database.
\set ON_ERROR_STOP on
begin;
create function pg_temp.assert_true(ok boolean,label text) returns void language plpgsql as $$begin if ok is distinct from true then raise exception 'FAILED: %',label;end if;end;$$;
create function pg_temp.assert_denied(statement text,pattern text) returns void language plpgsql as $$
begin
 begin execute statement; exception when others then
 if sqlerrm not ilike '%'||pattern||'%' then raise exception 'Unexpected error: %',sqlerrm;end if;return;
 end;
 raise exception 'FAILED: action allowed: %',statement;
end;$$;

-- Visitors: nothing private is reachable; feedback is the only door.
set local role anon;
select pg_temp.assert_denied($q$select * from ask_private.turns$q$,'permission denied');
select pg_temp.assert_denied($q$select * from ask_private.config$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_config()$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_gate('a','b')$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_events('[]')$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_feedback_save('{}')$q$,'permission denied');
select pg_temp.assert_denied($q$select * from ask_private.feedback$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_log('{}')$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_cache_get('k')$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_cache_put('kkk','[]')$q$,'permission denied');
select pg_temp.assert_denied($q$select ask_private.purge()$q$,'permission denied');
reset role;
set local role authenticated;
select pg_temp.assert_denied($q$select * from ask_private.turns$q$,'permission denied');
select pg_temp.assert_denied($q$select public.ask_log('{}')$q$,'permission denied');
reset role;

-- The edge function (service role).
set local role service_role;
select pg_temp.assert_true((public.ask_config()->>'enabled')::boolean=false,'tutor starts switched off');
select pg_temp.assert_true(public.ask_config()->>'prompt_version'='v4','default prompt version');
select pg_temp.assert_true((public.ask_config()->>'anon_per_day')::int=10 and (public.ask_config()->>'signed_per_day')::int=30,'10 a day signed out, 30 signed in (production: 200 since 14 Dec)');
select pg_temp.assert_true(public.ask_config()->>'effort'='none','thinking starts off (202612140001)');
reset role;
select pg_temp.assert_denied($q$update ask_private.config set effort='max' where id=1$q$,'check constraint');
select pg_temp.assert_denied($q$update ask_private.config set max_out=9000 where id=1$q$,'check constraint');
update ask_private.config set effort='high',max_out=4000 where id=1;
update ask_private.config set effort='none',max_out=350 where id=1;
set local role service_role;
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000a1','device',repeat('a',32),'ip',repeat('b',32),'route','llm',
 'question','What does the deltoid do?','structures',jsonb_build_array('FJ1001'),'actions',jsonb_build_array(jsonb_build_object('type','show')),
 'flags',jsonb_build_array('uncited'),'usd',0.0003,'total_ms',2400,'client','web/test'));
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000a1','device',repeat('a',32),'ip',repeat('b',32),'route','llm',
 'question','duplicate','usd',0.0003,'total_ms',1));
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000a2','device',repeat('a',32),'ip',repeat('b',32),'route','stop',
 'category','medical','question','my knee hurts','total_ms',3));
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000a3','device',repeat('a',32),'ip',repeat('b',32),'route','llm',
 'question','signed in','user_key',repeat('e',32),'signed',true,'session','00000000-0000-0000-0000-00000000005e','source','search',
 'meta',jsonb_build_object('chips',jsonb_build_array('Quiz me')),'total_ms',5));
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'device')::int=1,'gate counts answered signed-out questions only');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32),repeat('e',32))->>'user')::int=1,'a signed-in person is counted by user_key');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'user')::int=0,'no user, no user count');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'minute')::int=3,'the minute count includes every turn');
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000a4','device',repeat('a',32),'ip',repeat('b',32),'route','fast',
 'category','anatomy','question','hide','total_ms',1));
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'minute')::int=4,'commands count in the minute for the command burst');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'minute_asked')::int=3,'but not in the question burst');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'device')::int=1,'nor in the daily limit');
select pg_temp.assert_true((public.ask_gate(repeat('a',32),repeat('b',32))->>'usd')::numeric=0.0003,'a retried log is not charged twice');
select pg_temp.assert_true((public.ask_gate(repeat('c',32),repeat('d',32))->>'device')::int=0,'other devices start at zero');
select pg_temp.assert_denied($q$select public.ask_log(jsonb_build_object('id',gen_random_uuid(),'device','not-a-hash','ip',repeat('b',32),'route','llm','question','x','total_ms',1))$q$,'check constraint');
select public.ask_cache_put('v0|function|FJ1001','[{"event":"text"}]');
select pg_temp.assert_true(public.ask_cache_get('v0|function|FJ1001') is not null,'cache hit');
select pg_temp.assert_true(public.ask_cache_get('v0|function|nothing') is null,'cache miss');
reset role;
select pg_temp.assert_true((select hits from ask_private.answer_cache where key='v0|function|FJ1001')=1,'hits counted');
select pg_temp.assert_true((select structures from ask_private.turns where id='00000000-0000-0000-0000-0000000000a1')=array['FJ1001'],'arrays stored');
select pg_temp.assert_true((select meta->'chips'->>0 from ask_private.turns where id='00000000-0000-0000-0000-0000000000a3')='Quiz me','meta stored');

-- Feedback (through the function): every piece kept; a vote reaches its turn once, from the device that asked.
set local role service_role;
select public.ask_feedback_save(jsonb_build_object('device',repeat('a',32),'turn','00000000-0000-0000-0000-0000000000a1','kind','answer','rating',-1,'text','  wrong nerve  '));
select public.ask_feedback_save(jsonb_build_object('device',repeat('a',32),'turn','00000000-0000-0000-0000-0000000000a1','kind','answer','rating',1,'text','changed my mind'));
select public.ask_feedback_save(jsonb_build_object('device',repeat('c',32),'turn','00000000-0000-0000-0000-0000000000a3','kind','answer','rating',1));
select public.ask_feedback_save(jsonb_build_object('device',repeat('a',32),'user_key',repeat('e',32),'kind','limit','rating',4,'text','More questions please'));
select pg_temp.assert_denied($q$select public.ask_feedback_save(jsonb_build_object('device',repeat('a',32),'kind','answer','rating',5))$q$,'rated 1 or -1');
select pg_temp.assert_denied($q$select public.ask_feedback_save(jsonb_build_object('device',repeat('a',32),'kind','limit','rating',9))$q$,'rated 1 to 5');
select public.ask_events(jsonb_build_array(
 jsonb_build_object('at',now(),'device',repeat('a',32),'session','00000000-0000-0000-0000-00000000005e','kind','open','data',jsonb_build_object('source','search')),
 jsonb_build_object('at',now(),'device',repeat('a',32),'session','00000000-0000-0000-0000-00000000005e','kind','close','ms',64000)));
select pg_temp.assert_denied($q$select public.ask_events(jsonb_build_array(jsonb_build_object('at',now(),'device',repeat('a',32),'session',gen_random_uuid(),'kind','hack')))$q$,'check constraint');
reset role;
select pg_temp.assert_true((select feedback=-1 and note='wrong nerve' from ask_private.turns where id='00000000-0000-0000-0000-0000000000a1'),'first vote kept on the turn, note trimmed');
select pg_temp.assert_true((select feedback is null from ask_private.turns where id='00000000-0000-0000-0000-0000000000a3'),'another device cannot vote on a turn');
select pg_temp.assert_true((select count(*) from ask_private.feedback)=4,'every piece of feedback kept');
select pg_temp.assert_true((select ms from ask_private.events where kind='close')=64000,'events stored with durations');

-- Self-pause: only an "on" tutor is switched off, with a reason.
update ask_private.config set enabled=true where id=1;
set local role service_role;
select public.ask_pause('credits: OpenRouter 402');
reset role;
select pg_temp.assert_true((select not enabled and paused_reason like 'credits%' and paused_at is not null from ask_private.config where id=1),'self-pause switches Ask off with a reason');
select pg_temp.assert_true(exists(select 1 from public.site_flags where name='ask' and not enabled),'the site flag for the Ask UI exists, off');
select public.ask_log(jsonb_build_object('id','00000000-0000-0000-0000-0000000000b1','device',repeat('a',32),'ip',repeat('b',32),'route','error',
 'question','x','error','provider_down:402','total_ms',300));
set local role service_role;
select pg_temp.assert_true(public.ask_health(1)->'alerts' @> '[{"code":"paused"},{"code":"account"}]','health reports the self-pause and the credit failure');
reset role;
set local role anon;
select pg_temp.assert_denied($q$select public.ask_health(1)$q$,'permission denied');
reset role;

-- Retention.
update ask_private.turns set created_at=now()-interval '91 days' where id='00000000-0000-0000-0000-0000000000a2';
update ask_private.events set created_at=now()-interval '91 days' where kind='open';
select ask_private.purge();
select pg_temp.assert_true(not exists(select 1 from ask_private.turns where id='00000000-0000-0000-0000-0000000000a2'),'old turns purged');
select pg_temp.assert_true(exists(select 1 from ask_private.turns where id='00000000-0000-0000-0000-0000000000a1'),'recent turns kept');
select pg_temp.assert_true(not exists(select 1 from ask_private.events where kind='open') and exists(select 1 from ask_private.events where kind='close'),'old events purged');
select pg_temp.assert_true((select count(*) from ask_private.feedback)=4,'feedback kept for a year');
rollback;
\echo 'PASS: ask tutor permissions and RPCs'
