# Pragma publications

Generates the publications data used by <https://www.pragma.ooo/research> and
publishes it as a static JavaScript file. The production design needs no VPS:
one Cloudflare Worker serves the static files, runs the daily schedule, and
triggers a Git-connected Workers Build of its next version.

Cross-project production policy lives in the sibling
[`automation-fleet`](../automation-fleet/README.md) repository. The vault's
`AI/Coding/Cloudflare.md` owns fleet topology and decisions; this README owns
Pragma-specific builds, data gates, recovery, and rollback. Workers Builds is
the production deploy path; the fleet auditor independently proves its checked-
out Git source, live Worker bundle, Cron, observability, and Healthchecks state.

The source repository is public, but GitHub Actions is deliberately not the
scheduler. GitHub documents that public-repository schedules can be silently
disabled after 60 days without repository activity; this project may legitimately
go months without a source change.

## Why it is static

The source data changes only occasionally. A scheduled build queries DBLP's
SPARQL endpoint for the three author PIDs and, if that source fails, tries
each backup in order. The first backup is each author's person-page XML,
which dblp.org serves behind an Anubis metarefresh check. The build then
fetches the selected-publications page once, applies a retention gate, and
publishes:

- `dist/getPublications.js` — browser payload used by the Webflow embed
- `dist/publications.json` — last accepted structured data
- `dist/status.json` — generation time, counts, and persistent high-water marks

SPARQL stays first in the source fan. A backup runs only after SPARQL throws
or returns nothing, so a restored endpoint is used again on the next build
without a code change. The person-page backup answers the metarefresh
challenge dblp.org issues and refuses any other Anubis algorithm.

If an upstream fetch fails or the scraper output collapses, the build exits before
`wrangler deploy`, so the previous Worker version and its assets remain live.

## Local use

Requires Node.js 22.

```bash
npm ci
npm run deploy
```

The manual deploy command first refreshes the build toolchain through the fleet's
`automation-fleet/bin/toolchain.mjs` (wrangler only, committed and pushed alone
after the tests pass; never under Workers Builds, and never bump it by hand),
then runs the complete test and generation build before
the committed-source deployment helper; there is no supported stale-`dist`
shortcut. Workers Builds already invokes `npm run build` before its separate
`npm run deploy:production` command, so it does not build twice.

Local deployment uses `wrangler-as yarcoh`, the named Primary OAuth profile,
and the project's locked Wrangler. Refresh it with `wrangler-as yarcoh login`.
Workers Builds invokes `node_modules/.bin/wrangler` with its CI credentials.
Neither path depends on this Mac's default Wrangler login.

Every build, local or in Workers Builds, gates against the same thing: the data
currently published on the live deployment. `BASELINE_URL` and
`BASELINE_FALLBACK_URL` override the baseline hostnames; unset — a local run —
they default to the same two production origins. The baseline is fail-closed:
if it cannot be read, nothing is published.

`ALLOW_SHRINK=1 npm run generate` explicitly accepts a real dataset contraction
that would otherwise be stopped by the publish gate. It also skips the baseline
fetch entirely — the candidate publishes on its own authority and the
high-water marks restart from its values. That is the bootstrap path for a
first deployment, when nothing is published yet.

## Free production architecture

1. A public GitHub repository stores the source.
2. Cloudflare Workers Builds installs from `package-lock.json`, runs
   `npm run build`, then `npm run deploy:production`.
3. The deployed Worker serves `dist/` as free static assets. Its nightly Cron
   Trigger POSTs a secret deploy hook (with bounded retries on transient
   `429`/`5xx`/transport faults), pings the heartbeat check, and writes a
   status-neutral breadcrumb to the freshness check. The hook response's build
   UUID correlates every event for that run.
4. The Workers Builds deploy command sends the freshness success ping (with
   bounded transient retries) only after `wrangler deploy` finishes. A failed
   generation/build/deploy never sends success, so the freshness check pages
   6 h after the missed nightly slot.
5. The committed deploy helper refuses any working-tree change, an off-`main`
   checkout, or an unpushed commit. The three generated `dist/` outputs are
   gitignored, so a fresh build never dirties the tree, while anything else
   appearing under `dist/` is an untracked file and blocks the deploy. The
   helper also enables Wrangler strict mode and stamps the exact 40-char Git
   SHA from `git rev-parse HEAD` into Cloudflare's immutable version metadata
   (even on deploy-hook builds where `WORKERS_CI_COMMIT_SHA` is the branch
   name). The message names the project, not the Git remote URL: Workers Builds
   can put a temporary credential in that URL.

This is one production runtime, one source repository, and two external dead-man
alarms. Static asset requests are free and unlimited; the nightly cron and
roughly 30 monthly builds — well under the 3,000 free monthly build minutes — are
far inside the Workers Free allowances. No KV, R2, Pages project, paid Worker,
VPS, or GitHub Actions minutes are used.

## Bootstrap

1. Generate, test, and deploy the initial snapshot with
   `ALLOW_SHRINK=1 npm run deploy`. The flag publishes without consulting a
   baseline, which is exactly what a first deployment needs: nothing is
   published yet to compare against.
2. Connect the Worker to the public GitHub repository in Workers Builds.
3. Use build command `npm run build`; set deploy command to
   `npm run deploy:production`.
4. Create a deploy hook for `main` and store it as Worker secret
   `DEPLOY_HOOK_URL`.
5. Create two free Healthchecks.io checks, both on `30 2 * * *` UTC. The
   freshness check takes a 6-hour grace; store its ping URL as runtime Worker
   secret `HEALTHCHECKS_PING_URL` *and* as a Workers Builds secret of the same
   name, because the build sends both the success ping and failure `/log` events.
   The heartbeat check takes a 30-minute grace; store its ping URL as runtime
   secret `HEARTBEAT_PING_URL` only. See Operations for why the freshness check
   must never receive `/start`.
6. Set the Workers Builds variable `BASELINE_URL` to the stable `workers.dev`
   origin and `BASELINE_FALLBACK_URL` to the Worker's custom-domain origin.
   Both hostnames serve the same deployment; the second path prevents a transient
   hostname failure from aborting the refresh. Workers Builds supplies
   `WORKERS_CI_BUILD_UUID` automatically.
7. Store separate runtime secrets `RECOVERY_TOKEN` and
   `CLOUDFLARE_SCHEDULE_TOKEN`. The latter needs only permission to update this
   Worker's Cron Trigger. Create a dedicated Healthchecks webhook named
   `pragma-publications-scheduler-recovery`: on DOWN only, POST to
   `https://pragma-publications.pragma-publications.workers.dev/recover` with
   `Authorization: Bearer <RECOVERY_TOKEN>` and a browser `User-Agent`. Assign
   it only to the scheduler heartbeat check. Do not configure an UP request,
   attach it to the freshness check, or reuse another project's recovery hook.

Every build after bootstrap gates against the currently published data and
high-water marks on the live deployment. The remote baseline is fail-closed:
if it cannot be read, the build does not publish.

## Production endpoints

- `https://redesignmypage.com/getPublications.js` is the stable URL loaded by
  Webflow. `redesignmypage.com` is a Cloudflare Worker custom domain, so the
  Webflow embed does not need to change.
- `https://pragma-publications.pragma-publications.workers.dev/getPublications.js`
  is the provider-owned origin and remains enabled for diagnostics and build
  baselines.
- `/publications.json` contains the accepted dataset and `/status.json` contains
  its generation timestamp, counts, and high-water marks.

Both hostnames serve the same immutable deployment assets. A successful daily
build replaces them atomically; a failed build leaves the last good version live.

## Operations

### Schedule and alert policy

The scheduled handler runs once a night at `02:30` UTC (`03:30` Lisbon in WEST,
`02:30` in WET), next to laptop-backup / tg-backup. DBLP is daily-synced, so
daytime extra builds do not make the snapshot fresher. A missed night pages
the same morning (6 h freshness grace, same class as the other always-on daily
Workers).

`/log` is the forensic channel for failed runs: `GET /api/v3/checks/<uuid>/pings/<n>/body`.
A bodiless ping answers `404` with an HTML page — that is the API saying "no body",
not a fault. The Worker's queued-build breadcrumb is a bodiless GET; scheduler
deploy-hook failures (after retries exhaust) and `scripts/notify-failure.mjs`
POST a sanitized diagnostic body.

Two Healthchecks.io checks implement this, with deliberately different jobs.

| | Freshness check | Heartbeat check |
|---|---|---|
| Secret | `HEALTHCHECKS_PING_URL` | `HEARTBEAT_PING_URL` |
| Question | has a refresh succeeded recently? | did cron fire and did the build get queued? |
| Schedule | `30 2 * * *` UTC | `30 2 * * *` UTC |
| Grace | **6 h** | 30 min |
| Success ping | only after `wrangler deploy` completes | immediately after the deploy hook returns a build UUID |
| Failure ping | `/log` only — never status changing | `/fail` when the hook is unreachable |

### Scheduler recovery

`POST /recover` is a concealed DOWN-only recovery hook for the heartbeat check.
It accepts a separate constant-time bearer token, restores exactly the configured
`30 2 * * *` trigger through Cloudflare's schedules API, and queues one
catch-up Workers Build through the existing deploy hook. A recently modified
correct trigger is left untouched for 15 minutes so webhook retries cannot keep
restarting Cloudflare's propagation window. The deploy hook has a 30-second
timeout, and any recovery failure returns non-2xx so Healthchecks can retry.

This webhook must not be enabled on the freshness check. A freshness DOWN means
the nightly build failed; another automatic build may only hammer the same
DBLP or scraper fault. The heartbeat check is the one that diagnoses a missing
Cron delivery and can therefore be repaired by re-arming the trigger.

**Off-schedule deployments prove freshness, not a particular cron run.**
Every push to `main` builds and deploys. A successful off-schedule Workers Build
(push-triggered or manually retried in the dashboard) also sends a freshness
success. The local `npm run deploy` does not run that notifier: it requires the
build secret and `WORKERS_CI_BUILD_UUID`. If a build's success lands just after the
02:30 UTC slot, Healthchecks anchors its next deadline on the following day's
slot plus the six-hour grace: 08:30 UTC the next day, nearly 30 hours later.
Without another success after a missed nightly slot, its deadline is 08:30 UTC
that same morning.

This is a schedule-based freshness contract, not a count of failed attempts.
The old three-attempts-per-day / three-strike arithmetic no longer applies.
Only deploy-hook runs can heartbeat, so an off-schedule freshness success does
not conceal a missing cron delivery from the independent 30-minute-grace
heartbeat check. Do not send synthetic successes or introduce an attempt counter
to make failed builds appear healthy.

### Never send `/start` to the freshness check

Measured against the live Healthchecks API on 2026-08-14: with a 60-second grace, a
`/start` at `T0` and a second `/start` at `T0+50s` produced a down flip at
`T1+60s`, not `T0+60s`. A start ping moves the alert deadline. With a nightly run against a multi-hour grace, a `/start` on each failing run would defer the
alert indefinitely and the page would serve a frozen snapshot with nobody notified.

`/log` was measured the same day to leave the deadline untouched — success at
`08:10:01` with a 60 s timeout and 60 s grace, `/log` at `08:10:47`, down flip at
exactly `08:12:01` — so it is safe as a forensic channel.

Note that the Management API reports `last_start: null` and leaves `last_ping` at
the last status-changing ping even when start pings exist. Only the pings list and
flip history are trustworthy.

### Failure reporting

Failed attempts do not immediately change the freshness check's status; the
six-hour grace after the nightly slot owns escalation. The log trail records
each failed attempt while that deadline is still pending.
`scripts/notify-failure.mjs` runs from the `||` branch of both `npm run build` and
`npm run deploy:production` and POSTs a `/log` event carrying the stage, build UUID,
reason, and full `error.cause` chain.

The cause chain matters: on 2026-08-14 the build log said only
`[generate] failed: fetch failed`, which cannot distinguish a DNS failure from a
connection reset. `lib/failure-report.mjs` now unwraps the chain to the real errno.

A publish-gate rejection is deterministic and will not repair itself on retry.
It shares the nightly freshness deadline with transient faults; the last-good
site stays live either way. Use the `/log` reason to distinguish "DBLP blipped"
from "the scraper is broken" rather than repeatedly retrying a deterministic
rejection.

One failure class produces no `/log` body at all: a build killed at Cloudflare's
platform layer before any repository command runs (`running_on: null`, outcome
`terminated` during initialization). Both `||` reporting branches live inside
the build container, and Workers Builds event subscriptions do not necessarily
emit `build.started`/`build.failed` when initialization dies before the build
runs. That shape — heartbeat UP, bodiless `/log` carrying `rid`, no new
deployment — means inspect the Workers Builds record directly: the build UUID
is the pings' `rid`, and `GET /accounts/<account>/builds/builds/<rid>` (plus
its `/logs` endpoint) carries the platform's own failure line. To recover a
healthy commit after a platform-terminated build, trigger a fresh Workers Build
(a push to `main`, the `daily-refresh` deploy hook, or a dashboard retry) so
`npm run deploy:production` deploys and sends the genuine freshness success
ping; local `npm run deploy` does not send freshness success.

Useful checks:

```bash
npm test
curl -fsS https://redesignmypage.com/status.json
curl -fsSI https://redesignmypage.com/getPublications.js
npx wrangler deployments status
```

Runtime secrets are `DEPLOY_HOOK_URL`, `HEALTHCHECKS_PING_URL`,
`HEARTBEAT_PING_URL`, `RECOVERY_TOKEN`, and `CLOUDFLARE_SCHEDULE_TOKEN`.
Workers Builds has the secret `HEALTHCHECKS_PING_URL` and the plaintext variables `BASELINE_URL`
and `BASELINE_FALLBACK_URL`. Never commit secret values. See `wrangler.jsonc` for
the schedule, static-assets binding, and custom domain; the Cloudflare dashboard
remains the source of truth for encrypted values and the deploy hook.

### Unknown paths must return 404, not throw

Static Assets serves `dist/`; everything else falls through to the `fetch`
handler. Without one, each of those requests is an uncaught exception —
scanner traffic alone produced ~1,100 a day against ~12 real requests. The
handler answers `404`, so `scriptThrewException` is a real signal here and any
non-zero count is worth reading:

```bash
CF=$(security find-generic-password -s cloudflare -a 'yarcoh@gmail.com:operator-api-token' -w)
curl -sS https://api.cloudflare.com/client/v4/graphql -H "Authorization: Bearer $CF" \
  -H "Content-Type: application/json" -d '{"query":"query{viewer{accounts(filter:{accountTag:\"b43256ec662caecc5ffa2e8315b465ef\"}){workersInvocationsAdaptive(limit:100, filter:{datetime_geq:\"<iso8601>\", datetime_lt:\"<iso8601>\", scriptName:\"pragma-publications\"}){dimensions{status}sum{requests errors}}}}}"}'
```

## Rollback

For a bad generated dataset or Worker release, roll back to the preceding Worker
deployment with `npx wrangler rollback`, then verify both production endpoints.
The publish gate and high-water marks should normally prevent this case.

The former VPS origin is no longer a rollback target. Do not detach the custom
domain or restore its old A record: `dblp-rpc.service` and
`/home/ubuntu/dblp-rpc` were removed on 2026-08-09. Recover by rolling back or
redeploying the Worker while leaving `redesignmypage.com` attached.

The old Let's Encrypt certificate and renewal configuration were deliberately
retained because a separate Redbelly workflow depends on them. They are not used
by the publications Worker and are not required for a Worker rollback. A Certbot
dry-run succeeded after cutover using the existing `dns-cloudflare` authenticator;
the credential file is owner-only (`0600`).
