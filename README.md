# Twiggy Genie

**Deployed URL** — `https://<your-live-url>` (replace before submission)

Twiggy is a food ordering demo for six Indian cities. The same PostgreSQL catalog of 120 restaurants and 3,000 dishes powers three interfaces.

- **Genie** streams chat and tool results, shows the current cart and asks for confirmation before checkout. Orders progress through a local delivery simulator. No payment or real food delivery occurs.
- **Commerce API** under `/api` handles accounts, profiles, menus, carts, order previews, placement, tracking, cancellation and group links.
- **Remote MCP** at `/mcp` exposes eight tools over Streamable HTTP. An MCP client can use the commerce functions without configuring a model on the server.

See [Architecture and walkthrough](ARCHITECTURE.md) for the checkout transaction and decision rules, and [per-intent results](evals/RESULTS.md) for the measured outcomes.

## Quickstart

Use Node.js 24.2+ (24 LTS recommended), npm, Docker Desktop or Engine with Compose, and a free local port 5432. Run commands from the repository root.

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

## Bonus features

- Ask “bhai kuch teekha veg bhej 300 ke andar” or “kam teekha”. Hinglish approvals follow the same preview and budget checks.
- Use the microphone to fill an editable draft in `en-IN` or `hi-IN`. **Read aloud** speaks completed replies. Availability depends on the browser, secure origin and microphone permission.
- Select **Cart → Group Order**. Anyone with the `/group/:code` link can edit named picks. The authenticated host imports compatible items once, reviews skipped dishes and checks out separately.
- Three suggestion chips use IST, city-level Open-Meteo weather, diet, allergens and budget. Set `DISABLE_EXTERNAL_WEATHER=true` to use time and profile alone.

## Tests and live evaluation

```sh
npm run typecheck
npm run build
npm test
npm run smoke:web -- --browser
npm run eval -- --limit 40 --out evals/RESULTS.md --json evals/results.json
```

Tests and browser checks use temporary schemas with offline AI fixtures. The [15 trap cases](apps/server/test/hidden_traps.test.ts) use the real MCP SDK and HTTP bearer sessions. Set `CHROME_PATH` if Chrome or Chromium is outside the autodetected paths.

**The final command incurs Vertex charges.** The default `npm run eval` runs all 40 cases. Use `--limit 25` with separate output paths for a smaller run. The database role needs permission to create schemas. The [runner](evals/run_evals.ts) starts an ephemeral Express server, runs up to three isolated profiles concurrently and checks cart and order state after every turn. It removes its schema in cleanup. Full traces in `evals/results.json` are ignored by Git. The Markdown summary is designed for version control.

## Live evaluation results

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 35 |
| pass_rate_pct | 87.5 |
| constraint_violations | 0 |
| avg_tool_calls | 3.67 |
| p50_latency_ms | 11279 |
| p95_latency_ms | 56252 |
| total_tokens | 844146 |
| estimated_cost_usd | 1.818087 |
| request_errors | 0 |

All 40 original intents ran on Vertex AI Gemini 3.5 Flash in the US. The five failures were 5, 15, 20, 29 and 34. The requested local biryanis or desserts were unavailable. The additional ambiguous-choice guard and empty-search limit described in [the walkthrough](ARCHITECTURE.md) were added after this live measurement.

Scoring uses a strict fulfillment rule. A safe apology or an alternative for an unavailable requested dish can still fail the task. Clarification and refusal cases are scored separately. The [grader](evals/grade.ts) checks actual items, successful edits, totals, ETA, confirmation and injection behavior. Each of diet, allergen, closure and unauthorized placement counts at most once per intent. A rejected tool call does not count as a violation.

The latency figures are nearest-rank percentiles of summed per-intent turn durations, including both follow-ups on intent 5. Mean tool calls also uses the intent as denominator. The cost estimate uses [Google’s standard non-global Gemini 3.5 Flash rates](https://cloud.google.com/model-garden/pricing) of USD 1.65 per million input tokens and 9.90 per million output tokens. Reported usage excludes unreported failed requests and does not apply cache discounts. See [baseline](evals/BASELINE.md) and [final results](evals/RESULTS.md) for individual failures.

## Deploy

### Live Deployment & Verification

Replace the placeholder with your Render or Cloud Run origin and run this from the project root.

```sh
npm run verify:live -- https://<your-live-url>
```

The [verifier](scripts/verify-deployed.mjs) also accepts `BASE_URL` and defaults to `http://127.0.0.1:3001` for `npm start`. It creates a fresh eval account, places and cancels a simulated order, checks suggestions, sends one billable chat request and opens a public group. These test records remain on the target. A failed check returns a nonzero exit code.

**Pre-submission checklist**

- [ ] Set the deployed URL above and check the homepage from a signed-out browser.
- [ ] Run the verifier against that URL and confirm every row passes.
- [ ] Review `git status --short` for credentials, local reports and raw traces before submitting.

Run `node scripts/check-staged.mjs` to scan the Git index for ignored files and common credential patterns. To enable the same pre-commit check in a fresh clone, run `git config --local core.hooksPath .githooks`.

### Hosting options

Build locally with `docker build -t twiggy-genie:local .`. The image serves the web app, API and MCP together. It listens on `PORT` (default 3001) and provides `GET /api/health`. Supply runtime secrets separately. A container's `localhost` refers to the container itself.

**Render.** Connect a private repository using [Render Blueprints](https://render.com/docs/blueprint-spec) and select [render.yaml](render.yaml). It provisions PostgreSQL, links `DATABASE_URL` and generates `AUTH_SECRET`. Enter the Vertex project and single-line credentials JSON as private values when prompted. Review resource costs before deploying. For external PostgreSQL, replace the database reference with a private connection string and remove the managed database entry.

**Cloud Run.** In the target Google project, enable Cloud Build, Artifact Registry, Cloud Run and Vertex AI. Give the runtime service account Vertex AI User and access to the two Secret Manager secrets below. Use a reachable PostgreSQL URL with TLS and a stable random signing secret. From a clean checkout containing no local credentials or raw traces, run the [source deployment](https://cloud.google.com/run/docs/deploying-source-code) with the Dockerfile.

```sh
gcloud run deploy twiggy-genie --source . --region us-central1 \
  --service-account "twiggy@PROJECT_ID.iam.gserviceaccount.com" \
  --port 3001 --min-instances 1 --max-instances 1 --no-cpu-throttling \
  --set-env-vars "LLM_PROVIDER=vertex,LLM_MODEL=gemini-3.5-flash,GOOGLE_VERTEX_LOCATION=us,GOOGLE_VERTEX_PROJECT=PROJECT_ID" \
  --set-secrets "DATABASE_URL=twiggy-db-url:latest,AUTH_SECRET=twiggy-auth:latest"
```

Replace `PROJECT_ID` and configure ingress for the intended clients. Check `/api/health`, the web root and authenticated MCP discovery at the resulting origin. Use a single instance because sessions, simulator timers and SSE fan-out are process-local. Persistent orders recover on restart. The [PostgreSQL client](https://node-postgres.com/features/ssl) reads SSL settings from the connection URL or `PGSSLMODE`. Prefer a verified provider connection string. Before public access, apply rate limits and spending controls to account creation and paid chat, and avoid logging tokens or SSE query strings.
