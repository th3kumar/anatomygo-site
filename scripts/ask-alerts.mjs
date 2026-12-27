// Production alerts for Ask AnatomyGo, run hourly by .github/workflows/ask-alerts.yml (or by hand).
//
// Reads public.ask_health() (service role) and keeps ONE GitHub issue labelled "ask-alert" in step with it:
//   problems and no open issue → open one (GitHub emails the repo owner);
//   problems changed           → comment with the new list;
//   problems unchanged         → nothing (no hourly noise);
//   no problems                → comment "All clear" and close it.
//
// Env: SUPABASE_URL, ASK_ALERTS_SERVICE_KEY (the service-role key; a repository secret), GITHUB_TOKEN and
// GITHUB_REPOSITORY (given by Actions). Missing Supabase settings, or Ask not deployed yet (no ask_health), is not an
// error: the run says so and passes. Local dry run: node scripts/ask-alerts.mjs --dry (prints, writes no issue).
const dry = process.argv.includes('--dry');
const url = process.env.SUPABASE_URL;
const key = process.env.ASK_ALERTS_SERVICE_KEY;
if (!url || !key) {
  console.log('ask alerts: SUPABASE_URL or ASK_ALERTS_SERVICE_KEY not set; nothing checked.');
  process.exit(0);
}

const r = await fetch(`${url}/rest/v1/rpc/ask_health`, {
  method: 'POST',
  headers: {apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json'},
  body: JSON.stringify({p_hours: 1}),
});
if (r.status === 404) {
  console.log('ask alerts: ask_health() not found (migration 202612090001_ask not applied yet); nothing checked.');
  process.exit(0);
}
if (!r.ok) {
  console.error(`ask alerts: ask_health HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  process.exit(1);
}
const h = await r.json();
const alerts = h.alerts ?? [];
const codes = alerts.map((a) => a.code).sort().join(',');
const summary = `Last ${h.hours} h: ${h.turns} questions, ${h.answered} answered, ${h.errors} failed · first word p90 ${h.ttft_p90_ms ?? '-'} ms · today $${Number(h.spend_today_usd).toFixed(2)} of $${h.daily_usd_cap} · ${h.thumbs_down_today}/${h.votes_today} votes 👎 · Ask ${h.enabled ? 'on' : 'off'}`;
const body = (lead) =>
  `${lead}\n\n${alerts.map((a) => `- **${a.level}** \`${a.code}\`: ${a.text}`).join('\n') || '- none'}\n\n${summary}\n\n<!-- ask-alert-codes: ${codes} -->`;
console.log(summary);
for (const a of alerts) console.log(`${a.level.toUpperCase()} ${a.code}: ${a.text}`);
if (dry) process.exit(0);

const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
if (!repo || !token) {
  console.log('ask alerts: no GITHUB_TOKEN/GITHUB_REPOSITORY; printed only.');
  process.exit(0);
}
const gh = async (path, init = {}) => {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', ...(init.headers ?? {})},
  });
  if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
};
const open = (await gh('/issues?state=open&labels=ask-alert&per_page=5')).filter((i) => !i.pull_request)[0];

if (!alerts.length) {
  if (open) {
    await gh(`/issues/${open.number}/comments`, {method: 'POST', body: JSON.stringify({body: `All clear.\n\n${summary}`})});
    await gh(`/issues/${open.number}`, {method: 'PATCH', body: JSON.stringify({state: 'closed'})});
    console.log(`closed #${open.number}`);
  }
  process.exit(0);
}
const worst = alerts.some((a) => a.level === 'critical') ? 'critical' : 'warning';
if (!open) {
  const issue = await gh('/issues', {
    method: 'POST',
    body: JSON.stringify({title: `Ask alert (${worst}): ${alerts.map((a) => a.code).join(', ')}`, labels: ['ask-alert'], body: body('Ask AnatomyGo needs a look.')}),
  });
  console.log(`opened #${issue.number}`);
} else {
  // Only when the set of problems changed since the issue or its last comment.
  const comments = await gh(`/issues/${open.number}/comments?per_page=100`);
  const lastText = comments.at(-1)?.body ?? open.body ?? '';
  const last = lastText.match(/<!-- ask-alert-codes: (.*?) -->/)?.[1] ?? '';
  if (last !== codes) {
    await gh(`/issues/${open.number}/comments`, {method: 'POST', body: JSON.stringify({body: body('The problems changed:')})});
    console.log(`commented on #${open.number}`);
  } else console.log(`#${open.number} already says this`);
}
