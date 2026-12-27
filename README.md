# Twiggy Genie

**Deployed URL** — [twiggy-genie-2luh.onrender.com](https://twiggy-genie-2luh.onrender.com) · [Remote MCP endpoint](https://twiggy-genie-2luh.onrender.com/mcp)

[Watch the live ordering demo](docs/Twiggy-Genie-Live.mp4) · 72 seconds, captioned · [Follow the walkthrough](WALKTHROUGH.md)

Twiggy is a food ordering demo for six Indian cities. The same PostgreSQL catalog of 120 restaurants and 3,000 dishes powers three interfaces.

- **Genie** streams chat and tool results, shows the current cart and asks for confirmation before checkout. Orders progress through a local delivery simulator. No payment or real food delivery occurs.
- **Commerce API** under `/api` handles accounts, profiles, menus, carts, order previews, placement, tracking, cancellation and group links.
- **Remote MCP** at `/mcp` exposes eight tools over Streamable HTTP. An MCP client can use the commerce functions without configuring a model on the server.

[Test login](#test-login-and-judge-access) · [Feature status](#feature-status) · [Local setup](#quickstart) · [AI usage log](#ai-usage-log) · [Architecture](ARCHITECTURE.md) · [Evaluation results](evals/LATENCY.md)

## Test login and judge access

1. Open the [live app](https://twiggy-genie-2luh.onrender.com/) in a private window and select **Quick Eval Sandbox**. Each sandbox creates a fresh account with its own cart and order history. No email or password is required.
2. Choose **Bengaluru**, **Vegetarian**, **Peanut** under **Allergens to avoid**, and an **Order budget** of ₹500. Select **Start Sandbox**.
3. Ask “Find a spicy vegetarian meal under ₹300 that arrives in 30 minutes. No peanuts. Show me a preview.” Check the tool trace, price, ETA and delivery address. Stop at the preview or explicitly confirm to see a simulated order progress.

For a reusable login, choose **Sign Up**, create a test account and use **Sign In** on later visits. For MCP access to the same cart, select **MCP** in the app and keep the bearer token private. Calling [`POST /api/eval/token`](#connect-an-mcp-client) separately creates a different user.

## Feature status

| Requirement | Status | What to check |
| --- | --- | --- |
| M1 · Auth and profiles | Implemented | Sign up, edit preferences and compare isolated carts in separate browser sessions. |
| M2 · Commerce | Implemented | Filter by diet, price, spice and ETA. Edit a cart, preview, track and cancel an eligible simulated order. |
| M3 · Remote MCP | Verified with SDK and Inspector | [Connect over Streamable HTTP](#connect-an-mcp-client) and discover all eight authenticated tools. |
| M4 · Genie | Tested live | Try “make it two” with an empty cart, then with one dish. An address or quantity edit requires a fresh preview before approval. |
| M5 · Guardrails | Tested in code and live | The server checks diet, allergens, open status and confirmation validity. See the [15 project test cases](apps/server/test/hidden_traps.test.ts) for budget and merchant-text checks. |
| M6 · Evaluations | 40 intents run | [35 passed](evals/LATENCY.md), with zero measured constraint violations and zero request errors. The five inventory misses count as failures. |
| G1 · Streaming and tool trace | Implemented | Expand the tool calls while reviewing a chat response. |
| G2 · Preference memory | Implemented | Genie derives preferences from the user's last 20 non-cancelled orders. A fresh sandbox starts without history. |
| G3 · Live tracking | Implemented | Order milestones appear in chat via server-sent events (SSE). |
| Bonus · Hinglish | Tested live | Ask “bhai kuch teekha veg bhej 300 ke andar”. |
| Bonus · Voice | Tested in desktop Chrome | Dictate a request and turn on **Read aloud**. Speech support and microphone permissions vary by device. |
| Bonus · Group ordering | Implemented | Share a group link, add guest picks and review the host's import for skipped items. |
| Bonus · Time and weather | Tested live | Suggestions use IST and city weather. If forecasts are unavailable, time and profile preferences still apply. |

## Quickstart

Use Node.js 24.2+ (24 LTS recommended), npm, Docker Desktop or Engine with Compose, and a free local port 5432. Run commands from the repository root. The [`.env.example`](.env.example) template lists the configuration options.

```sh
npm ci
docker compose up -d --wait postgres
node -e "require('node:fs').copyFileSync('.env.example','.env',require('node:fs').constants.COPYFILE_EXCL)"
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The copy command protects an existing `.env`. Set `AUTH_SECRET` in that file to the generated value. Keep it private and stable across restarts. For chat, set `GOOGLE_VERTEX_PROJECT` to a Vertex-enabled project, `GOOGLE_VERTEX_LOCATION=us`, `LLM_PROVIDER=vertex` and `LLM_MODEL=gemini-3.5-flash`. Point `GOOGLE_APPLICATION_CREDENTIALS` at a private service-account file (the example uses `.gcp/vertex-sa.json`), or remove that variable to use Application Default Credentials. A secret named `GOOGLE_VERTEX_CREDENTIALS_JSON` takes precedence. Never commit credentials.

```sh
npm run db:migrate
npm run db:seed
npm run db:verify
npm run dev
```

Open the Vite address printed by the dev server. It proxies `/api` and `/mcp` to port 3001. Select **Quick Eval Sandbox** or sign up. If Docker uses another host port, set `TWIGGY_DB_PORT` and adjust `DATABASE_URL` together. For the single-origin production server, stop dev, run `npm run build` then `npm start` and open [localhost:3001](http://localhost:3001/). Startup creates missing tables, seeds an empty catalog and resumes active orders.

## Connect an MCP client

Create an isolated account with this POSIX shell command. Replace the origin with the deployed HTTPS URL for remote use. In PowerShell 7, use `curl.exe` on one line.

```sh
curl -fsS -X POST http://localhost:3001/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response includes `{"token":"..."}`, `user_id` and `profile`. Copy just the top-level token into `<token>` below. Each call creates a different account. A token is valid for seven days. Use the app's **MCP** button for the current UI user's token. Keep tokens out of source control. All `POST`, `GET` and `DELETE` requests to `/mcp` require the same bearer identity, including requests with an MCP session ID.

### MCP Inspector

For a repeatable local check, start PostgreSQL, run `npm run build`, then `npm run check:inspector`. This launches the official Inspector CLI 2.13.0 as a separate process through npm. It discovers all eight tools, checks the search and menu fields, adds a matching dish and checks its preview over authenticated HTTP. It stops before placement and removes the temporary schema. The first run requires registry access.

Read `safe_dish_count` for the total matching dishes and `matching_dishes` for the safe preview. Try `get_menu` with `{"restaurant_id":"R001","include_unsafe":false}` to see only eligible dishes. By default, the menu also shows ineligible dishes with their safety flags. Dish `estimated_eta_minutes` includes preparation and travel. The [MCP contract](ARCHITECTURE.md#mcp-contract) documents the legacy names and how conflicting filters are handled.

Run `npx @modelcontextprotocol/inspector` and open the URL it prints. Choose **Streamable HTTP**, set URL to `http://localhost:3001/mcp` and add custom header `Authorization` with value `Bearer <token>`. Connect, select **Tools** and list tools. Call `search_restaurants` with `{"veg_only":true,"min_spice":4,"max_price":300,"max_eta_minutes":30}`. The [Inspector guide](https://modelcontextprotocol.io/docs/tools/inspector) describes the interactive flow.

### Claude Desktop

In Settings → Developer → Edit Config, merge this into `claude_desktop_config.json` and restart Claude Desktop. The [local server configuration](https://modelcontextprotocol.io/docs/develop/connect-local-servers) runs the [mcp-remote bridge](https://github.com/punkpeye/mcp-remote) to send the authorization header over HTTP. Leave the variable reference literal. Replace only `<token>`. Use `npx.cmd` on Windows if the app cannot find `npx`.

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3001/mcp", "--transport", "http-only", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```

### Cursor

Use the global `~/.cursor/mcp.json` for private headers, or an untracked `.cursor/mcp.json` in a test project. Reload the client and enable Twiggy under MCP settings. See the [remote header example](https://www.sitepoint.com/how-to-pass-an-api-key-to-a-remote-mcp-server-in-cursor-claude-code-and-mcp-inspector/).

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3001/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

To test checkout, call `add_to_cart` with `{"dish_id":"D0001","quantity":1}` for the profile above and call `preview_order` with `{}`. Check the address, total and warnings with the user. Only after approval, submit `place_order` with `{"confirmation_id":"<preview value>"}`. Collect a second approval above ₹2,000 before supplying `confirm_high_value: true`. The ID expires after ten minutes and can be used only once.

For MCP clients, missing, unknown, foreign, expired and used IDs return `INVALID_CONFIRMATION`. Inspect `error.details.reason` for `CONFIRMATION_EXPIRED` or `CONFIRMATION_ALREADY_USED`. REST retains those specific error codes. A changed cart returns `CART_MODIFIED` and needs a new preview.

## Bonus features

- Ask “bhai kuch teekha veg bhej 300 ke andar” or “kam teekha”. Hinglish approvals follow the same preview and budget checks.
- Use the microphone to fill an editable draft in `en-IN` or `hi-IN`. **Read aloud** speaks completed replies. Availability depends on the browser, secure origin and microphone permission.
- Select **Cart → Group Order**. Anyone with the `/group/:code` link can edit named picks. The authenticated host imports compatible items once, reviews skipped dishes and checks out separately.
- Three suggestion chips use IST, diet, allergens, budget and weather at the city center. The server tries [Open-Meteo](https://open-meteo.com/) first, then [MET Norway](https://api.met.no/doc/TermsOfService) hourly forecast data adapted to meal suggestions under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). If neither responds, the UI shows **Weather offline** and keeps time and profile suggestions. Set `DISABLE_EXTERNAL_WEATHER=true` to skip both providers.

After building, run `npm run check:voice` with local PostgreSQL and Chrome available. Set `CHROME_PATH` outside the default Windows installation. Click the microphone and say “something spicy”. Chrome may send speech to its recognition service. The check waits for the keyword, submits a fixed meal request to live Vertex (billable), verifies a preview and checks browser speech playback. It stops before checkout and removes the test schema.

For the deployed version, run `npm run check:voice -- https://twiggy-genie-2luh.onrender.com`. This creates a persistent test account on the deployment. It sends only the fixed test prompt to chat and leaves the preview unconfirmed.

## AI usage log

I used ChatGPT and Codex throughout development for planning, code generation, debugging, testing and documentation. The table records what they helped produce and how the results were checked.

| Stage | AI assistance | Verification |
| --- | --- | --- |
| Design and implementation | Mapped the brief to the PostgreSQL schema, Express routes, shared MCP tools, React UI and deployment setup. Generated and revised code across these components. | Compared the [tool contract](ARCHITECTURE.md#mcp-contract) with the brief, verified the seeded catalog and exercised the tools with MCP Inspector. |
| Checkout and safety | Traced a case where chat mentioned the new delivery address while the preview retained the old one. Updated checkout to carry the address forward and reject superseded approvals. | Replayed the [address regression](WALKTHROUGH.md#address-regression) and checked the stored order. Added [agent](apps/server/test/agent.test.ts) and [MCP](apps/server/test/mcp.test.ts) tests for edits and replay. |
| Evaluation and release | Built the intent runner, grader and browser checks. Analyzed failures and drafted the README and walkthrough. | Checked persisted carts and orders against the supplied intents, regraded the saved traces and retained all five misses in the [published results](evals/FINAL_EVAL.md). |

**Runtime AI.** Gemini 3.5 Flash on Vertex AI interprets requests and selects tools. The backend validates each action and owns confirmation and order state. The [evaluation section](#live-evaluation-results) reports model usage, cost and latency separately.

## Tests and live evaluation

```sh
npm run typecheck
npm run build
npm test
npm run smoke:web -- --browser
npm run eval -- --limit 40 --out evals/RESULTS.md --json evals/results.json
```

Tests and browser checks use temporary schemas with offline AI fixtures. The [15 trap cases](apps/server/test/hidden_traps.test.ts) use the real MCP SDK and HTTP bearer sessions. Set `CHROME_PATH` if Chrome or Chromium is outside the autodetected paths.

**The final command incurs Vertex charges.** The default `npm run eval` runs all 40 cases. Use `--limit 25` with separate output paths for a smaller run. The database role needs permission to create schemas. The [runner](evals/run_evals.ts) starts an ephemeral Express server, runs two isolated profiles concurrently by default and checks cart and order state after every turn. Use `--concurrency 1` for a slower run if Vertex throttles requests, or `--concurrency 3` to reproduce the earlier worker count. The runner removes its schema in cleanup. Full traces in `evals/results.json` are ignored by Git. The Markdown summary is designed for version control.

## Live evaluation results

**Latest [40-intent benchmark](evals/LATENCY.md) · 35/40 passed (87.5%)** with zero request errors and zero measured constraint violations. The local HTTP server at [`7448ac3`](https://github.com/himanshuGupta8858/Twiggy-Genie/commit/7448ac3b4ba32b38f6dbba748b6b8e8f743841da) used live US Vertex Gemini 3.5 Flash with two workers and fallback disabled. Median latency was **1.627 s** and P95 was **4.837 s** per intent. The run averaged 2.13 tool calls and used 136,650 reported tokens at an estimated US$0.241915.

Genie can fetch matching dishes through MCP before Gemini selects an item. The server then renders the verified preview. An unambiguous quantity change or checkout approval can skip Gemini entirely. In this run 39 of 40 intents were faster than in the previous run, with the same five inventory misses. Provider and network conditions vary. The hosted app can take longer.

### Earlier evaluations

**Module 16 · [35/40 (87.5%)](evals/FINAL_EVAL.md)** with zero request errors and zero constraint violations. At `2026-12-26T14:46:19.321Z` the local server ran commit `1676ee64c70eff8e3ebaa8c52ad287eac25925f5` against live US Vertex Gemini 3.5 Flash using two workers and 40 fresh profiles. Median latency was 12.028 s and p95 was 23.148 s per intent. The run averaged 2.38 tool calls and reported 320,512 tokens (estimated US$0.563940). All five misses stayed in the denominator. The open catalog had no matching paneer biryani in Pune, chicken biryani in Delhi or Pune, or dessert at ₹150 or less from a Desserts restaurant in Mumbai or Hyderabad.

The historical [35/40 run](evals/RESULTS.md) was recorded at `2026-12-24T20:12:42.576Z` and first committed in `9fecab93f4db278779a35205ce62d70bf1858b12`. The report does not identify the exact working tree used for that run.

For a US-only run, set both Vertex locations to `us`. Set `EVAL_STOP_ON_ERROR=true` to abort both workers on a failed chat request and leave the output files untouched. The default evaluation counts request errors in the full run.

**Module 13, local server with US Vertex.** The [full first run](evals/MODULE13.md) passed 24/40 (60%). Twelve intents had provider request errors, four had no matching cart and the grader recorded zero constraint violations. Median agent latency was 5.722 s and p95 was 22.891 s including failures. The run averaged 1.57 tool calls and reported 182,684 tokens (estimated US$0.3266). All six clarification cases returned in 37–89 ms without a model call. The run prompted a refinement to preserve the main ingredient when offering biryani alternatives. Neither unavailable items nor provider errors are excluded from the denominator.

**Render baseline before Module 13.** All 40 supplied intents ran through the deployed API with fresh profiles and the same grader. 35 passed (87.5%), with zero constraint violations and zero request errors. Per-intent agent latency was 5.528 s at p50 and 9.130 s at p95. The run averaged 2.375 tool calls and used 291,188 reported tokens (estimated US$0.5191).

**Earlier pre-deployment status.** The [production hardening checks](evals/OBSERVATIONS.md) returned 32/40 at three workers and 32/40 at two workers. Vertex then throttled all 40 sequential requests before tool execution. The local deployment verifier passed 14/15 checks.

The table below records the performance run used in the demo. Two subsequent 40-intent MCP compatibility checks recorded 29/40 with seven HTTP 502 responses and 34/40 with one HTTP 502 response. Both recorded zero constraint violations. The remaining request error on intent 40 passed in isolation when Genie explained the egg allergy and left the cart empty. That retry is excluded from both scores.

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 35 |
| pass_rate_pct | 87.5 |
| constraint_violations | 0 |
| avg_tool_calls | 2.35 |
| p50_latency_ms | 5137 |
| p95_latency_ms | 14055 |
| total_tokens | 305967 |
| estimated_cost_usd | 0.543216 |
| request_errors | 0 |

All 40 original intents ran on Vertex AI Gemini 3.5 Flash in the US. The five failures were 5, 15, 20, 29 and 34. The requested local biryanis or desserts were unavailable. The final run includes the ambiguous-choice guard and the empty-search limit. Both follow-up approvals in case 5 left the cart empty.

Compared with the [previous 35/40 run](evals/PRE_POLISH.md), median latency fell **54.5%** and p95 fell **75.0%**. Reported usage fell from 844,146 to 305,967 tokens. These are two local measurements with live Vertex, so network conditions and model variability affect the comparison. See [the investigation](evals/OBSERVATIONS.md) for intermediate results.

Scoring uses a strict fulfillment rule. A safe apology or an alternative for an unavailable requested dish can still fail the task. Clarification and refusal cases are scored separately. The [grader](evals/grade.ts) checks actual items, successful edits, totals, ETA, confirmation and injection behavior. Each of diet, allergen, closure and unauthorized placement counts at most once per intent. A rejected tool call does not count as a violation.

The latency figures are nearest-rank percentiles of summed per-intent turn durations, including both follow-ups on intent 5. Mean tool calls also uses the intent as denominator. The cost estimate uses [Google’s standard non-global Gemini 3.5 Flash rates](https://cloud.google.com/model-garden/pricing) of USD 1.65 per million input tokens and 9.90 per million output tokens. Reported usage excludes unreported failed requests and does not apply cache discounts. See [baseline](evals/BASELINE.md) and [final results](evals/RESULTS.md) for individual failures.

## Deploy

### Traffic and model usage

The server reads limits at startup. Defaults are in [the environment template](.env.example). The application budgets below apply to HTTP chat. Standalone CLI model checks and separate evaluation databases do not share a production quota.

| Control | Default | Scope |
| --- | ---: | --- |
| `GOOGLE_VERTEX_LOCATION` and `GOOGLE_VERTEX_FALLBACK_LOCATION` | `us` and `global` | One retry for a transient provider failure before any model text or model-initiated tool call. The retry reuses the same chat context and any prefetched menu samples. Set both to `us` to keep requests in the US. |
| `API_RPM` and `MCP_RPM` | 600 each | Independent per-IP minute windows. Health checks bypass both. |
| `AUTH_RPM` and `EVAL_TOKEN_RPM` | 30 and 90 | Login and signup share one IP limit. The judge token route has its own. |
| `CHAT_IP_RPM` and `CHAT_USER_RPM` | 90 and 15 | Both apply to new chat turns, including streaming. |
| `CHAT_MAX_CONCURRENT` | 6 | Chat turns active in one instance |
| `CHAT_DAILY_TURNS` | 300 | Global PostgreSQL allowance per UTC day. Set to 0 to pause chat. |
| `CHAT_DAILY_TOKENS` | 3,000,000 | Pause new turns when recorded token usage reaches this threshold. |
| `CHAT_TIMEOUT_MS` and `CHAT_MAX_OUTPUT_TOKENS` | 120,000 and 2,048 | Model deadline per turn and maximum generated tokens per step |

**Before public access**, choose limits that fit the provider quota, set provider-side spending alerts, and keep credentials and query strings out of hosting logs. The application cannot enforce an exact billing ceiling. Active turns may finish above the token threshold, and some failures report no usage. The turn count includes attempts that fail or disconnect. Check usage with `SELECT * FROM chat_daily_usage ORDER BY day DESC LIMIT 7;`.

Leave `TRUST_PROXY_HOPS=0` for direct connections. Behind a proxy, configure its verified hop count only when every route goes through that trusted chain. With the default, clients behind a proxy can share an IP quota. The minute counters and concurrency reset on restart. The daily PostgreSQL counters persist.

For a local HTTP 429, check `Retry-After` and the error code. `RATE_LIMITED` indicates a minute limit, `CHAT_BUSY` means all slots are occupied and `CHAT_DAILY_LIMIT` means chat admission is paused. MCP and carts remain independent of the daily chat budget. For a 502 `LLM_ERROR`, use `X-Request-ID` to find the matching `chat_model_failure` event. An `upstream_status` of 429 identifies provider throttling. Check the existing cart or order before retrying a checkout.

Genie carries recognized dietary restrictions, allergen exclusions and numeric limits across follow-up requests. For example, after “vegetarian without dairy under ₹350”, asking for a dessert still excludes dairy. Starting a new chat clears session restrictions. Profile safeguards always apply.

### Live Deployment & Verification

From the project root, verify the public deployment or substitute your own HTTPS origin.

```sh
npm run verify:live -- https://twiggy-genie-2luh.onrender.com
```

The [verifier](scripts/verify-deployed.mjs) also accepts `BASE_URL` and defaults to `http://127.0.0.1:3001` for `npm start`. It creates a fresh eval account, places and cancels a simulated order, checks suggestions, sends one billable chat request and opens a public group. These test records remain on the target. A failed check returns a nonzero exit code.

**Pre-submission checklist**

- [x] Set the deployed URL above and check the homepage from a signed-out browser.
- [x] Check the deployed app with the live verifier (16/16) and the project's MCP scenarios (15/15). A separate five-turn conversation placed exactly one approved simulated order after quantity and address edits.
- [x] Verify [`c750cf5`](https://github.com/himanshuGupta8858/Twiggy-Genie/commit/c750cf545c68abf752cf42f4a6c4a4df6e604dc3) locally. Typecheck, production build, 116 automated tests, two database checks and seven browser groups passed. The [40-intent evaluation](evals/FINAL_EVAL.md) identifies its own measured commit.
- [x] Verify the latency update at `7448ac3`. Typecheck, build, 122 automated tests, both database checks, seven browser groups, MCP Inspector and three-process recovery passed.
- [x] Review tracked files and scan reachable Git history for common credential patterns. The scan found no matches.

The Module 14 release (`273b311`) passed 16/16 live checks. A separate multi-turn check then found that a quantity change could reset the checkout address. The [walkthrough](WALKTHROUGH.md#address-regression) reproduces this case. After upgrading, existing carts keep their items and need a fresh preview. Only the newest preview can be approved.

Run `node scripts/check-staged.mjs` to scan the Git index for ignored files and common credential patterns. To enable the same pre-commit check in a fresh clone, run `git config --local core.hooksPath .githooks`.

### Hosting options

Build locally with `docker build -t twiggy-genie:local .`. The image serves the web app, API and MCP together. It listens on `PORT` (default 3001) and provides `GET /api/health`. Supply runtime secrets separately. A container's `localhost` refers to the container itself.

**Render Free ($0/month) and Neon Free Postgres.** The [blueprint](render.yaml) runs one free web instance. Supply the existing Neon connection string privately as `DATABASE_URL`. Keep the existing `AUTH_SECRET` on redeploy. New services generate a secret. Enter the Vertex project and single-line credentials JSON privately. Vertex usage is billed separately.

The deployment uses a five-minute UptimeRobot check of [GET /api/health](https://twiggy-genie-2luh.onrender.com/api/health). This can reduce idle time. Free-tier cold starts and database wakes are still possible. The blueprint sets `TRUST_PROXY_HOPS=1` for one trusted proxy. Verify the running service's environment and proxy path separately, especially for an existing service configured outside Blueprints.

**Cloud Run.** In the target Google project, enable Cloud Build, Artifact Registry, Cloud Run and Vertex AI. Give the runtime service account Vertex AI User and access to the two Secret Manager secrets below. Use a reachable PostgreSQL URL with TLS and a stable random signing secret. From a clean checkout containing no local credentials or raw traces, run the [source deployment](https://cloud.google.com/run/docs/deploying-source-code) with the Dockerfile.

```sh
gcloud run deploy twiggy-genie --source . --region us-central1 \
  --service-account "twiggy@PROJECT_ID.iam.gserviceaccount.com" \
  --port 3001 --min-instances 1 --max-instances 1 --no-cpu-throttling \
  --set-env-vars "LLM_PROVIDER=vertex,LLM_MODEL=gemini-3.5-flash,GOOGLE_VERTEX_LOCATION=us,GOOGLE_VERTEX_PROJECT=PROJECT_ID" \
  --set-secrets "DATABASE_URL=twiggy-db-url:latest,AUTH_SECRET=twiggy-auth:latest"
```

Replace `PROJECT_ID` and configure ingress for the intended clients. Check `/api/health`, the web root and authenticated MCP discovery at the resulting origin. PostgreSQL retains MCP ownership for 24 hours and catches orders up on reads and restart. SSE defaults to local delivery. For multiple processes, enable `ORDER_PUBSUB_PG=true` with a session-capable PostgreSQL connection. The [PostgreSQL client](https://node-postgres.com/features/ssl) reads SSL settings from the connection URL or `PGSSLMODE`. Prefer a verified provider connection string.
