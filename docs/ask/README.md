# Ask AnatomyGo: the tutor

A chat tutor on anatomygo.in that answers in plain words **and drives the 3D scene while it answers**: it shows,
isolates, ghosts neighbours, peels with the scalpel, opens pins and orbits to a landmark. Answers come from our own
published pins, cited one by one. We rent the language model (through OpenRouter) and own everything around it:
the gateway, the safety checks, the knowledge, the scene tools and the score sheet.

Branch `feature/ask-tutor`. Nothing here is deployed or applied. The full research behind these choices (latency probe,
live prices, standards comparison) is in `~/anatomygo-research/ask-tutor-2026-12-06/architecture.html`.

## Status

| Part | State |
|---|---|
| Wire contract: request, scene actions, stream events (`contract.ts`) | built, tested |
| Line protocol parser and validators (`protocol.ts`) | built, tested |
| Safety pre-check and fixed replies (`safety.ts`) | built, tested |
| Privacy helpers: scrub, daily hashes (`privacy.ts`) | built, tested |
| Knowledge pack: builder, loader (`pack.ts`, `scripts/build-ask-pack.mjs`) | built, tested; 2,087 structures, 4,916 pins, 248 KB gzipped |
| Retriever (`retrieve.ts`) + 41 retrieval cases (`evals/ask/retrieval.json`) | built, tested; 41/41 on the live pins, ~0.2 ms median |
| Prompt v1: fixed prefix + question block (`prompt.ts`) | written, tested for layout and fencing; **not yet tried on a real model** |
| Model client: OpenRouter stream, fallbacks, ZDR, reasoning off (`model.ts`) | built, tested on recorded streams; never called OpenRouter |
| Request handler: the whole turn (`handler.ts`) | built, tested with a scripted model (cache, quota, spend cap, stops, errors, timeout, cancel) |
| Edge entry (`edge.ts`) → bundle (`npm run ask:bundle`) | bundle smoke-tested in Node (`npm run ask:smoke`); not run on Deno yet |
| Database: `ask_private` schema, RPCs, retention (`202612090001_ask.sql`) | written, tested locally with rollback; **not applied** |
| Chat panel, scene bridge (browser: `app/ask/`) | built from the designs of 10 Dec (`~/anatomygo-research/ask-tutor-2026-12-06/ui-handoff-2026-12-10`), behind `?ask=1` or site flag `ask`; checked in headless Chrome against `npm run ask:dev` (screens 1–5, card box, phone, every error state: `ui-shots/`) |
| Scene planner (`plan.ts`): merges comparisons into one view, keeps isolates, drops neighbour glass without focus, un-isolates before a peel, no double peels, pin kinds the mesh has, no pins that break a group | built, tested |
| Server fast paths (`fast.ts`): quiz me, zoom out / start over, put it back, hide the skin/muscles | built, tested; no model, no quota |
| Browser: "peel the next layer" and "Now in view" from the scene's own picking (`probeRef`); pins inside an isolated whole (`SceneState.pinMesh`); Ask's camera look (`SceneState.look`) | built; checked in Chrome |
| Edge-case runner (`scripts/ask-edge.mjs`, `evals/ask/conversations.json`, 18 conversations, 105 turns) | 10 Dec: 41 → 4 turns with problems (remaining: answers of 76–86 words to multi-part questions) |
| 3-question quiz card, labels drawn on the model after a peel | not built |
| Score sheet (`evals/ask`, promptfoo) + model bake-off | next; needs an OpenRouter key |

## How one question is answered

```
browser ──POST /ask──▶ a door ▶ b safety rules ▶ c router ▶ d retrieve ▶ e prompt ▶ f model ▶ g parse+validate ▶ h SSE ──▶ browser
                         │                       │                                                   └▶ i log (after the answer)
                         └─ quota/spend ─────────┴─ answer cache    (database calls run in parallel with the model, never before it)
```

Three paths, cheapest first: **fast path** in the browser for plain commands ("show the deltoid", "peel the muscles"),
no network; **answer cache** for a repeated intent + structure; **one streamed model call** for everything else. There
is never a second model call in a turn: retrieval happens before the call, and scene actions travel in the same stream.

## Layout

```
supabase/functions/
  _shared/ask/          runtime-free TypeScript, imported by the function, the site and the tests
    contract.ts         request, actions, events, limits; encodeEvent/decodeEvents
    protocol.ts         evidence handles; the streaming line-protocol parser
    safety.ts           rule pre-check; fixed replies (112, Tele MANAS 14416)
    privacy.ts          scrub(), dailyHash()
    pack.ts             knowledge pack: buildPack() at deploy, loadPack() per worker
    retrieve.ts         question + scene → evidence (S1…S4, P1…P12), cache intent, names the atlas lacks
    prompt.ts           PROMPT_VERSION, the fixed SYSTEM prefix, the per-question block
    model.ts            OpenRouter streaming client; the ModelStream shape the handler uses
    handler.ts          handle(req, deps): the whole turn, web standards only
    edge.ts             Deno entry: secrets, RPCs, pack and config caches, OpenRouter (bundled for deploy)
    test-fixtures.ts    real atlas + a few real pins, for the tests
    *.test.ts           npm run test:ask (strict tsc + node:test; no network, no model)
  ask/index.ts          GENERATED by npm run ask:bundle (gitignored): the one file that is deployed
supabase/migrations/202612090001_ask.sql   + rollback/, checks/ (verify), tests/ask.sql
evals/ask/retrieval.json                   retrieval cases (npm run check:ask-retrieval)
scripts/  build-ask-pack.mjs (runs in npm run build) · check-ask-retrieval.mjs · build-ask-function.mjs · smoke-ask-bundle.mjs · test-ask.mjs
```

The tutor reuses the search box's own code (`app/search/text.ts`, `match.ts`, `atlas-index.ts`, `app/search-terms.ts`),
so "kneecap", "lungs" or a typo mean the same in the tutor as in search. That code uses extensionless imports, which
Deno won't resolve, so the function is deployed as one esbuild bundle (69 KB). The site will import
`_shared/ask/contract.ts` directly, so browser and function can't drift. The Android app implements the same contract.

## Contracts

**Request** `POST /functions/v1/ask?forceFunctionRegion=<db region>`: `{q, scene: {visible, selected, isolate, peeled, pin}, history ≤4, device, client, session, source}`, with `Authorization: Bearer <access token>` when signed in (checked with Supabase Auth in the function). Also `POST …/ask/events` (usage events, batched) and `POST …/ask/feedback` (votes and forms).
Limits in `LIMITS`. Errors before streaming are JSON `{code, message}` with 400/403/413/415/429/503.

**Stream** `text/event-stream`, events in order: `meta` → `action`* / `text`* / `cite`* → `done`; or `meta` → `stop` → `done`
for a fixed reply; `error` (scene unchanged) if the model fails mid-answer.

**Actions** carry atlas ids the site already uses: `show`/`isolate`/`peel` and `quiz` carry every mesh of the
structure on the chosen side (what a search pick selects), `pins` one mesh (pins show on one mesh at a time), `orbit` the
pin and its mesh.

**Line protocol** (what the model writes). Evidence is given under handles, S1–S4 for structures and P1–P12 for pins, so
the model never types an atlas id and can't reference anything we didn't give it:

```
@cat anatomy                      first line: anatomy|physiology|study|medical|emergency|selfharm|offtopic
@show S1                          also: @isolate S#  @only muscles,bones  @ghost on|off  @peel S#
@pins S1 origin,insertion                @orbit P#  @reset  @quiz S#   (max 6 per answer)
Supraspinatus starts lifting your arm out to the side. [P1][P2]
```

The parser emits actions as soon as their line ends (so the scene moves while words stream), drops unknown handles,
invented citations, links and markdown, and flags uncited paragraphs and doses for the log. A `@cat` of medical,
emergency, self-harm or off-topic replaces the answer with our fixed reply.

## Retrieval

The knowledge pack (`dist/ask-pack.json`, built after every site build from the same rows as `llms-full.txt`) holds
the search index and every published pin. The function loads it from anatomygo.in once per worker (refreshed every
10 minutes) and retrieves in memory:

1. names in the question, longest run first: a structure name, an everyday name ("kneecap"), a muscle group ("rotator
   cuff"), or a pin label ("greater trochanter" → the femur, the bone it is on);
2. leftover single words through the search box itself: a typo fix ("supraspinatous"), or a word that starts at most
   two names ("biceps" → biceps brachii). Never half of an unknown two-word name ("internal oblique" isn't in the atlas,
   so it must not become the oblique arytenoid);
3. nothing named, or "it"/"this": the open pin, the selected structure, then the last question;
4. an attachment question about a bone or bone feature adds the muscles whose origin/insertion pins name it;
5. up to 4 structures, each on one side (typed, else on screen, else right); up to 12 pins: named ones, then the kind
   asked about, then shared words; one pin per label (the deltoid's three parts share "Insertion: deltoid tuberosity");
6. a cache intent (`function|supraspinatus (right)`) only when the question is one structure plus intent words;
7. words that matched nothing are returned as `missing` ("brachial plexus"), logged as `missing:` flags, and shown to
   the model as NOT IN ATLAS when nothing else was found.

What the 41 cases taught (10 Dec, live pins): BodyParts3D has no coccyx, frontal sinus, internal oblique, quadratus
lumborum, hand lumbricals, latissimus dorsi, menisci, cruciate ligaments, brachial plexus or limb nerves, though all
are in students' real searches. Lungs have no pins yet.

## Scene bridge (browser, to build)

| Action | State it sets (all exists on main) |
|---|---|
| `show ids` | `SceneState.selected=[id]`, `isolate=false`, `frame=id` |
| `isolate ids` | `selected=[id]`, `isolate=true` |
| `only systems` | `SceneState.visible` |
| `ghost on` | `SceneState.neighbours=true` (20% grey glass) |
| `peel ids` | append to `peeled: string[]` |
| `pins id kinds` | `selected=[id]`, `isolate=true`, structure card on the Pins tab, filtered |
| `orbit pin mesh` | `selected=[mesh]`, `isolate=true`, `selectedPin=pin` + constant-radius orbit (port from the Oct prototype) |
| `reset` | `SceneState.reset+=1`, clear `selected` and `peeled` |
| `quiz ids` | next `onSelect` tap compared with `ids` |

One action at a time from a queue; a drag on the model cancels the queue; reduced motion jumps without animating.

## Data and privacy

`ask_private` is not exposed to the API. Tables: `config` (one row: on/off, model, fallbacks, prompt version, quotas,
daily $ cap), `turns` (one row per question), `answer_cache`, `spend`. The function calls `ask_config`, `ask_gate`,
`ask_log`, `ask_cache_get`, `ask_cache_put` as service role; visitors can only call `ask_feedback(turn, ±1, note)`.

School classes use the site, and India's DPDP Act counts everyone under 18 as a child, so the log holds no account
ids. Device and IP are stored as HMAC hashes that change every UTC day, question text is scrubbed of emails and long
numbers, self-harm questions are stored as `[not stored]`, and turns are deleted after 90 days. The privacy page needs
an AI section before go-live.

## Infra checklist (none done yet)

- [ ] Install the Supabase CLI and Deno locally (`brew install supabase/tap/supabase deno`); Docker for `supabase functions serve`
- [ ] OpenRouter account: zero-data-retention on, prepaid credits as the monthly ceiling, one key for the function
- [ ] Secrets: `ASK_HASH_SECRET` (64 random chars), `ASK_EVAL_TOKEN`, `OPENROUTER_API_KEY`, optional `ASK_ORIGINS`
- [ ] Apply the migration in the SQL editor, run the verify check, install pg_cron and schedule `ask-purge`
- [ ] `npm run ask:bundle && supabase functions deploy ask --no-verify-jwt`; measure pinned (`forceFunctionRegion`) vs unpinned from India
- [ ] Set `ask_private.config`: `model`, `fallbacks` (bake-off winners), `prompt_version='v1'`, then `enabled=true` only for the `?ask=1` test
- [ ] Site flag `ask` in `site_flags` plus a `?ask=1` override for testing

## Decisions

| # | Question | Recommendation | Status |
|---|---|---|---|
| D1 | Edge function host | Supabase Edge Function, pinned to the database region (measure first) | pending |
| D2 | Router | OpenRouter, coded to the OpenAI-style chat format so going direct is a config change | pending |
| D3 | Model output format | Line protocol; switch to strict JSON if format errors pass 2% in the bake-off | pending |
| D4 | Frontend stream | Own 7 SSE events (Android reads the same), shaped like AI SDK parts | pending |
| D5 | Store question text | **Decided 10 Dec: first phase logs everything** — turns in full (question, category, answer, actions, chips, links, timings, cost), panel usage events (open/close with duration, chips, links, pins, quiz, failed actions, sign-in prompts), feedback (vote + note per answer, 1–5 + words at the daily limit). Scrubbed of contact details; device/IP as daily hashes, a signed-in person as a stable hash of the account id; turns and events 90 days, feedback a year. Privacy page must say so before launch | decided |
| D6 | Quotas and caps | **Decided 10 Dec, raised 11 Dec for launch: 10 a day signed out, then "Sign in to keep asking" (no number shown); 30 a day signed in, then the limit card with a feedback form.** 14 Dec: signed in raised to 200 a day (nobody had reached 10 or 30). 16 Dec: 30 a day signed out, 60 signed in; commands don't count and still work past the limit. 300 per IP (a school shares one), $2/day spend cap. No paid tier for now | decided |
| D7 | Entry point | Chat button beside search, and search misses hand over to the tutor | pending |

## Build order

1. [x] Contract, protocol, safety, privacy, handler skeleton, migration
2. [x] Knowledge pack builder + retriever + 41 retrieval cases (10 Dec)
3. [x] Gate and answer cache in the handler (10 Dec) · [ ] deploy disabled; latency probe pinned vs unpinned (needs the infra checklist)
4. [x] Model client + prompt v1; recorded-stream tests including broken streams (10 Dec) · [ ] first real answers
5. [ ] Chat panel from the designs, scene bridge, fast path, warm-line ping, GA events
6. [ ] Score sheet v1 (60 cases) and the bake-off across ~6 models
5b. [x] (10 Dec) Server for the designs: `ref`/`left` in meta, `busy` vs `quota` 429, ping says on/off, `choose`, `terms`, `suggest`, cite carries its mesh, unasked `@reset` dropped; retrieval: "pec major", "glute med", clavicular/sternal head → part, a part of what's selected
7. [ ] A week of real use behind `?ask=1`; fix the top misses

## Testing

```sh
node scripts/ask-edge.mjs [--only name]   # whole conversations through the real model, checked against atlas and pins (~$0.02)
npm run ask:dev [-- --fake]          # local Ask server (real handler, in-memory DB); then VITE_ASK_URL=/ask-dev/ask npm run dev, open /?ask=1 (&ask_fail=server|busy|quota|offline|midway|low|off|slow)
npm run test:ask                     # strict type check + unit tests, no network
npm run ask:pack -- --out /tmp/ask-pack.json            # pack from the live pins (or --rows saved.json)
npm run check:ask-retrieval -- --pack /tmp/ask-pack.json  # the retrieval cases, with every miss printed
ASK_PACK=/tmp/ask-pack.json npm run ask:smoke             # the deployable bundle, end to end with fakes
npm run ask:try -- "what does the supraspinatus do?" --pack /tmp/ask-pack.json   # what the model reads (no key)
OPENROUTER_API_KEY=… npm run ask:try -- "…" --model <id> --raw                  # a real answer, streamed, with cost
PGHOST=127.0.0.1 bash supabase/tests/run.sh   # all migrations, ask.sql, rollback; local Postgres only
```
