# Launching Ask AnatomyGo

Every step is safe on its own: Ask stays invisible until both switches in steps 6 and 7 are on. Do them in this order.

## 0. Before you start

- OpenRouter: add credit (Settings › Credits), then create a **new** API key (Settings › Keys) with a credit limit.
  Delete the old key that was pasted in chat.
- Have the Supabase dashboard open for project `ntxarpmsqnokcxmxorjd`.

## 1. Database migration (safe before the site deploy)

Checked against production on 11 Dec 2026 (Postgres 17.11): the migration creates only new things (the
`ask_private` schema and `public.ask_*` functions). Its one write to an existing table adds a switched-off `ask` row to
`site_flags`, which the live site ignores. Nothing the live site uses changes.

1. Dashboard › **SQL Editor** › New query.
2. Paste all of `supabase/migrations/202612090001_ask.sql` and **Run**. It should say "Success. No rows returned".
3. New query: paste `supabase/checks/202612090001_verify.sql` and Run. Every row should say **ok**, except
   "purge job scheduled". That row needs pg_cron:
   - Dashboard › **Database › Extensions** › search `pg_cron` › enable.
   - Then run: `select cron.schedule('ask-purge','17 3 * * *','select ask_private.purge()');`
   - Without this, nothing breaks, but old Ask records are never deleted. The privacy page promises 90 days.

Undo, if ever needed: paste `supabase/rollback/202612090001_ask.sql` and Run.

## 2. Merge the PR (the site deploy)

Merge `feature/ask-tutor`. The deploy builds `ask-pack.json` (the tutor's knowledge) from the published pins and
publishes the privacy section. Ask stays hidden: the `ask` flag is off and the server is off.

Check after the deploy: https://anatomygo.in/ask-pack.json loads (about 1.5 MB), and the privacy page shows the Ask section.

## 3. Function secrets

Dashboard › **Edge Functions › Secrets** › Add new secret, three times:

| Name | Value |
|---|---|
| `OPENROUTER_API_KEY` | the new OpenRouter key from step 0 |
| `ASK_HASH_SECRET` | 64 random characters. In Terminal: `openssl rand -hex 32` |
| `ASK_EVAL_TOKEN` | another random value: `openssl rand -hex 16` (keep it, for running test suites) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically. Never change
`ASK_HASH_SECRET` afterwards: signed-in people's daily counts are keyed on it.

## 4. Deploy the function

The function is one generated file: `npm run ask:bundle` writes `supabase/functions/ask/index.ts`.

- **Easiest:** ask Claude to deploy it (Supabase connection, function name `ask`, **JWT verification off**).
- **Or with the CLI:** `brew install supabase/tap/supabase`, `supabase login`, `supabase link --project-ref ntxarpmsqnokcxmxorjd`,
  then `npm run ask:bundle && supabase functions deploy ask --no-verify-jwt`.

JWT verification must be off: the site sends the publishable key, and the function checks the origin, the limits and
the user's sign-in itself.

Check: open `https://ntxarpmsqnokcxmxorjd.supabase.co/functions/v1/ask/ping` in a browser. It should answer `{"on":false,...}`.

## 5. Turn the server on

SQL Editor:

```sql
update ask_private.config
set model = 'anthropic/claude-haiku-5.5', enabled = true, paused_reason = null
where id = 1;
```

The function rereads this within a minute. Limits are already set: 10 a day signed out, 30 signed in, 600 per network,
$2 a day spend cap.

Since 14 Dec (migration 202612140001, prompt v5) the model is Claude Sonnet 5.5 and thinks before it answers:

```sql
update ask_private.config
set model = 'anthropic/claude-sonnet-5.5', effort = 'high', max_out = 4000, prompt_version = 'v5',
    signed_per_day = 200, daily_usd_cap = 10
where id = 1;
```

`effort` is 'none' | 'low' | 'medium' | 'high'. Sonnet 5.5 on OpenRouter refuses 'none' (its thinking is mandatory
there), and at 'medium' it mostly skips thinking, so 'high' is the setting; adaptive thinking still decides how much.
Measured 14 Dec: 2–9 s per answer, $0.002–0.012 each. max_out covers the thinking too, so keep it at 4000 or more.

Since 16 Dec (migration 202612160001, prompt v6): answers sized to the question (one or two sentences for a plain
fact, 60–90 words usually, up to 180 when asked to explain), a "Go deeper" follow-up after each answer (the model's
`@next` line), greetings and app help answered, a second look for parts named in another language or abbreviated
(lookup.ts, Haiku, about a second, only when the search finds nothing), and commands ("hide", "add organs", "show only
the bones", "hide the others") answered without the model, outside the daily limit. Limits 30 a day signed out, 60
signed in:

```sql
update ask_private.config set prompt_version = 'v6', anon_per_day = 30, signed_per_day = 60 where id = 1;
```

Since 20 Dec 15:45 UTC the model is Claude Haiku 5.5 with low thinking, to make the OpenRouter credit last (about
$0.0005 an answer against $0.012, first words in about 5 s either way). Keep effort at 'low': with 'none' it answered
Croatian and Italian questions in English and described the selected part instead of the one named; 'high' was slower
with no clear gain (44 logged questions replayed at each setting):

```sql
update ask_private.config set model = 'anthropic/claude-haiku-5.5', effort = 'low', updated_at = now() where id = 1;
-- back to Sonnet: set model = 'anthropic/claude-sonnet-5.5', effort = 'high'
```

## 6. Try it yourself on the live site

Open https://anatomygo.in/?ask=1 (only your tab sees Ask). Ask two or three questions, try a card's Ask box, peel,
and vote 👍/👎. Then check the log in the SQL Editor:

```sql
select created_at, route, category, question, left(answer, 80) as answer, error, ttft_ms, usd
from ask_private.turns order by created_at desc limit 10;
```

## 7. Switch it on for everyone

Dashboard › Table editor › `site_flags` › row `ask` › tick `enabled`. Visitors see Ask on their next page load.

## 8. Alerts

GitHub › repository › Settings › Secrets and variables › Actions › New repository secret:
`ASK_ALERTS_SERVICE_KEY` = the **service_role** key (Dashboard › Project Settings › API keys). Then Actions ›
"Ask alerts" › Run workflow once, to see it pass. Problems open an "ask-alert" issue, and GitHub emails you.

## Switching off

- **Hide Ask from everyone:** untick `site_flags.ask`.
- **Stop all AI calls:** `update ask_private.config set enabled=false where id=1;`
- **After a self-pause** (OpenRouter out of credit or a bad key; the alert issue says so): fix the account, then
  `update ask_private.config set enabled=true, paused_reason=null where id=1;`

## Reading the data

```sql
-- questions per day, and what share failed
select date_trunc('day',created_at) d, count(*) asked, count(*) filter (where route='error') failed, round(sum(usd),4) usd
from ask_private.turns group by 1 order by 1 desc;
-- feedback
select created_at, kind, rating, text from ask_private.feedback order by created_at desc;
```

## Model providers: Amazon Bedrock first, OpenRouter as backup (12 Dec 2026)

The same model (Claude Haiku 5.5) through two providers, tried in order. If one fails before the first word, for any reason (no credit, no access, outage), the same question goes to the next. Ask pauses itself only when **every** provider refuses the account. Code: `supabase/functions/_shared/ask/model.ts` (`bedrock`, `inOrder`); wiring in `edge.ts`.

| Secret | What |
|---|---|
| `AWS_BEARER_TOKEN_BEDROCK` | Amazon Bedrock API key (long-term), generated in **ap-south-1 (Mumbai)**; a key works only in the region it was made in |
| `BEDROCK_REGION` | optional, default `ap-south-1` |
| `BEDROCK_MODEL` | optional, default from the config model: `anthropic/claude-haiku-5.5` → `anthropic.claude-haiku-5-5` |
| `OPENROUTER_API_KEY` | the backup |
| `ASK_PROVIDERS` | optional order, default `bedrock,openrouter`. Unset secrets are skipped |

Switch order without a deploy: `supabase secrets set ASK_PROVIDERS=openrouter,bedrock`. Turn logs show which one answered (`model` = `bedrock/anthropic.claude-haiku-5-5`, or OpenRouter's name). Bedrock returns no cost, so `usd` is worked out from tokens at $0.10/$0.50 per million (model.ts › PRICE): check it against the AWS bill.

AWS setup: Bedrock console (Mumbai) › model access for Claude Haiku 5.5 › API keys › long-term key. The key's IAM user needs `bedrock-mantle:CreateInference` and `bedrock-mantle:CallWithBearerToken`. Set an AWS Budgets alert ($10/month).

**TeamoRouter (stopgap, 12 Dec 2026):** `TEAMOROUTER_API_KEY` + `ASK_PROVIDERS=teamorouter,openrouter,bedrock` (set in production). Same model under its bare ID (`claude-haiku-5-5`); first word ~3–4 s in production vs ~1.5–2.5 s on OpenRouter. No zero-retention setting there, so move back to OpenRouter or Bedrock once either is paid: `supabase secrets set ASK_PROVIDERS=openrouter,bedrock,teamorouter`.
