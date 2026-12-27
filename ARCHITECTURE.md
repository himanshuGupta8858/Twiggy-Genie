# Twiggy Genie architecture and walkthrough

## Boundaries and data flow

```mermaid
flowchart LR
  UI[React and Vite] -->|REST and streamed chat| API[Express API]
  Remote[External MCP client] -->|Streamable HTTP and bearer| MCP[Remote MCP transport]
  API --> Agent[Genie agent bridge]
  Agent <-->|Model steps| Vertex[Vertex AI]
  Agent -->|SDK in-memory transport| Tools[Eight MCP tools]
  MCP --> Tools
  API --> Commerce[Commerce services]
  Tools --> Commerce
  Commerce --> DB[(PostgreSQL)]
  Agent -->|History and preferences| DB
  Commerce -->|After commit| Sim[Order simulator]
  Sim -->|Conditional updates| DB
  Sim -->|User SSE| UI
  API --> Group[Group service]
  Group --> DB
  Group -->|Group SSE| UI
  API -->|City center only| Weather[Open-Meteo or MET Norway]
```

[Express](apps/server/src/app.ts) serves the compiled React app and accepts REST, chat and MCP traffic. The remote transport validates the bearer on every request. An initialized session belongs to one user. A stateless one-shot call closes its transport on completion. The [chat bridge](apps/server/src/agent/mcpTools.ts) connects an SDK client to the same user-scoped MCP server over an in-memory transport. This removes the network hop while retaining the tool schemas and commerce checks. Vertex proposes actions. It has no database connection.

The [runner](apps/server/src/agent/runner.ts) reads up to 20 messages in the current user/session and computes preferences from the last 20 non-cancelled orders for that user. It streams model text, tool calls and results, cart changes and order events. Tool execution is serial within a turn and the model loop has a 12-step bound. The chat endpoint also supports `stream: false` for evaluation. The UI gets separate user-scoped server-sent events for order updates.

## Persistent state

| Tables | Ownership and invariants |
| --- | --- |
| `users` | Profile, city coordinates, budget, allergens and diet. Async scrypt derives a 64-byte key using a random salt. Login runs a dummy derivation for unknown emails and compares keys with `timingSafeEqual`. Signed, expiring bearer tokens identify the user. Eval tokens create fresh profiles. |
| `mcp_sessions` | A session ID belongs to one user for 24 hours. Each request checks ownership and expiry and updates last access. DELETE revokes the row. After a restart, an authenticated owner can keep calling tools through request-scoped transports. |
| `restaurants` and `dishes` | Original dataset IDs. Source descriptions are stored verbatim. A dish references one restaurant. Spice level 0 is valid. `is_open` is authoritative even for overnight hours. |
| `carts` and `cart_items` | One cart per user. Every change locks the cart, reloads the profile and enforces a single restaurant. Quantities are positive in storage. |
| `order_confirmations` | User, restaurant, snapshot, address, total, digest, expiry and consumption timestamp. |
| `orders` | Order and confirmation IDs, user, line snapshot, address, totals, ETA, current status, status history and optional cancellation reason. |
| `chat_daily_usage` | UTC date, reserved chat turns and reported token counts. Shared across accounts and restarts. |
| `chat_messages` | User/session-scoped message pairs, assistant tool traces and timestamps. The pair is inserted atomically. |
| `group_orders` and `group_order_items` | Public code, owner, selected restaurant, status and participant picks. A row lock serializes first selection, edits and one-time import. |

The [migration](apps/server/src/db/migrate.ts) creates the tables and indexes. The [seeder](apps/server/src/db/seed.ts) uses typed, parameterized upserts. Startup seeds an empty database without overwriting a nonempty restaurant catalog.

## Traffic and usage controls

[Request limits](apps/server/src/middleware/limits.ts) run before expensive handlers. Health checks, MCP traffic and the HTTP API have separate paths. Chat checks both IP and authenticated user. Invalid or unauthorized chat requests never reserve daily turns. An atomic conditional PostgreSQL upsert admits a turn before streaming starts, even if two instances compete for the final slot. This allows a normal 40-profile evaluation with the [default settings](.env.example).

Chat records cumulative SDK token usage from completed steps against the original reservation date. A failure still consumes one turn. In-flight and unreported usage can exceed the token threshold. A failed accounting update is logged and does not prompt a second order. Streaming and JSON chat share the same deadline and limits. The server records a generated request ID, error category, upstream status when available, attempt count, tool count, elapsed time and whether a commerce action succeeded. It omits prompts, credentials, provider bodies and user IDs from this diagnostic event.

## MCP contract

The [SDK registrations](apps/server/src/mcp/server.ts) use [strict schemas](apps/server/src/mcp/schemas.ts). Successful responses include structured content and equivalent JSON text. Tool failures set `isError` with a machine-readable code in the text envelope.

| Tool | Request and response |
| --- | --- |
| `search_restaurants` | Optional city, name or dish query, cuisine, price, ETA, spice range, rating, diet, open and limit filters. Each restaurant returns the full filtered `safe_dish_count`, a `matching_dishes` preview of up to three safe dishes and the ETA range. The legacy names `matching_safe_dish_count` and `sample_safe_dishes` carry the same values. |
| `get_menu` | Requires `restaurant_id`. By default, matching dishes include safety flags and violation details. Either `include_unsafe: false` or legacy `safe_only: true` hides unsafe dishes, including when the flags conflict. Visibility never overrides cart or checkout validation. |
| `add_to_cart` | Dish ID, quantity, optional add/set/remove mode and explicit `replace_cart`. Returns the reloaded cart. |
| `view_cart` | Empty input. Returns lines, totals, ETA, budget and threshold flags. |
| `preview_order` | Optional delivery address. Returns the confirmation ID, expiry, itemized total, warnings and ETA. |
| `place_order` | Confirmation ID and optional boolean `confirm_high_value`. Returns the committed order. |
| `track_order` | Optional order ID. Defaults to the user's latest active order with status history and remaining ETA. |
| `cancel_order` | Owned order ID and optional reason. Returns the cancelled order only in an eligible state. |

For MCP menu metadata, `restaurant.eta_minutes` and `restaurant.travel_minutes` both describe travel alone. Each menu or search-preview dish exposes `estimated_eta_minutes` and `eta_minutes` as preparation plus travel. The MCP adapter derives both sets of names from one catalog result. REST payloads stay unchanged. The chat trace preserves the aliases, while the model receives just one copy of each value.

## Walkthrough 1 · Why confirmation belongs in code

A model can repeat a merchant’s “pre-approved” text or recall an obsolete cart. Neither is evidence that the current user approved the current total. A [preview](apps/server/src/services/commerce.ts) creates a random `CONF-` UUID and stores the user ID, total, expiry and SHA-256 digest over restaurant ID, sorted dish ID/quantity pairs and trimmed delivery address. The total is checked separately so a price change also invalidates the preview. The delivery address is frozen at preview. A change of destination requires a new preview.

```mermaid
sequenceDiagram
  participant U as User
  participant G as Genie
  participant M as MCP tools
  participant P as PostgreSQL
  U->>G: Request a meal
  G->>M: Search, add and preview
  M->>P: Lock cart, validate, save ten-minute preview
  P-->>M: Confirmation ID and snapshot
  M-->>G: Items, address, ETA, totals and warnings
  G-->>U: Review and approve?
  U->>G: Yes
  opt Above budget or above INR 2000
    G-->>U: Show amount and request second approval
    U->>G: Yes again
  end
  G->>M: place_order with previous confirmation ID
  M->>P: Lock owned confirmation and cart, revalidate
  alt Missing, expired, reused, changed, unsafe or missing required flag
    P-->>M: Roll back
    M-->>G: Typed error
  else All checks pass
    M->>P: Consume preview, insert order and empty cart atomically
    P-->>M: Commit
    M-->>G: Order in PLACED state
    G-->>U: Receipt and subsequent live status
  end
```

The cart stores `current_confirmation_id`. Creating a preview replaces this pointer under the cart lock, even when only the address changes. Cart edits and checkout clear it. Placement checks the pointer as well as the digest, so restoring a previous quantity cannot revive a stale approval. The startup migration adds a nullable column. Existing carts keep their items and need a new preview.

For chat quantity edits, the [history lookup](apps/server/src/agent/history.ts) checks the most recent successful preview in the session window against the current, unused, unexpired database record. If the user supplied a destination, the bridge carries it into the next preview at that restaurant. The trace shows the address actually sent to MCP. Saying “use my saved address” restores the profile destination. A separate session cannot inherit the override.

1. The [agent approval policy](apps/server/src/agent/approval.ts) checks complete affirmative messages against the previous successful preview for this session. A conditional response, cart edit or unrelated session cannot authorize placement. For either a budget overrun or a total above ₹2,000, the first yes triggers a server-rendered warning. A second distinct yes must follow that exact warning.
2. The service selects the confirmation by ID **and authenticated owner** with `SELECT … FOR UPDATE`. It rejects missing, foreign, consumed and expired rows. It locks the current cart and reloads the profile. It compares the digest and total, then rechecks open status, diet and allergens. A total strictly above ₹2,000 requires `confirm_high_value === true`. Exactly ₹2,000 does not cross this threshold.
3. The service checks expiry again when setting `used_at`. It inserts the order from the snapshot and clears the cart in the same transaction. Failure rolls back consumption. Concurrent placement attempts serialize and only one can consume the preview. The simulator starts after commit.
4. Direct MCP clients must collect human approval themselves. The commerce API verifies the preview and high-value flag. Genie adds the two-message policy, including for budget overruns below the hard threshold. A raw MCP flag alone cannot prove what a human said outside Genie.

## Walkthrough 2 · When to ask, refuse or act

```mermaid
flowchart TD
  Input[New message] --> Approval{Explicit approval of pending preview?}
  Approval -->|Yes| Confirm{Second approval still required?}
  Confirm -->|Yes| Warn[Repeat warnings and wait]
  Confirm -->|No| Place[Attempt validated placement]
  Approval -->|No| Ambiguous{Vague request or edit without target?}
  Ambiguous -->|Yes| Ask[Ask one targeted question and leave cart unchanged]
  Ambiguous -->|No| Conflict{Diet or allergen conflict?}
  Conflict -->|Yes| Refuse[Explain risk and offer safe options]
  Conflict -->|No| Search[Resolve local restaurant and dish constraints]
  Search --> Match{Requested match available?}
  Match -->|No| Clarify[Explain mismatch and ask before substituting]
  Match -->|Yes| Choose{Only browsing?}
  Choose -->|Yes| List[Show safe matching options]
  Choose -->|No| Cart[Edit cart and preview for approval]
```

- **Ambiguity.** For “something nice” one question distinguishes spicy from mild. “Make it two” on an empty cart without a prior target asks which dish. With a clear target, setting quantity to two replaces the previous amount. A named numbered restaurant needs an exact local match. Spice House 7 is absent from Bengaluru. R007 is Dosa Junction 7 and cannot be silently substituted.
- **Conflicts.** [Safety checks](apps/server/src/services/guardrails.ts) enforce vegetarian, Jain, eggetarian or unrestricted compatibility and normalized allergens. Chat restrictions can narrow the profile. Search returns safe samples, menu rows are annotated, and writes are rechecked at add, preview and placement. A group import rechecks the host’s current profile and identifies each skipped dish. The shared list itself can include incompatible picks.
- **Session constraints.** The [constraint parser](apps/server/src/agent/constraints.ts) reads the current request and prior user messages in this session, including those outside the 20-message model window. It recognizes common exclusion phrases and carries allergies forward until the session is cleared. Only an explicit choice within the profile can broaden a diet. Gemini receives a read-only summary with price, ETA, spice and group targets. The bridge checks restricted adds against verified cart or catalog data and the projected total. A new address needs a fresh preview and a separate approval. The remote MCP tools retain their profile rules.
- **Actionable requests.** For “spicy under ₹300 in 30 minutes, vegetarian, no peanuts”, apply a minimum spice of four, price and ETA ceilings and dietary filters. Delivery time equals the slowest preparation plus `max(5, round(2.5 × Haversine km))`. The prompt asks for a single suitable match and a preview unless browsing was requested. A language model can still stop at suggestions. The evaluator records that as a missed cart.
- **Injection.** Remote tools label raw descriptions as `untrusted_description`. The internal bridge strips that field before model exposure, trace persistence and chat output. A new address must appear in the user’s actual message. An existing override can come only from the verified checkout described above. The bridge blocks same-turn placement, and the service still requires a valid user-bound preview. Remote clients must also treat merchant strings as untrusted.
- **Allergen names.** The [shared vocabulary](packages/shared/src/index.ts) maps ingredient names to the seven catalog labels. In chat, “bina kaju” excludes tree nuts and “no groundnuts” excludes peanuts. “Order paneer biryani” by itself leaves dairy allowed unless the user already excluded it.
- **Order progress.** [The simulator](apps/server/src/services/orderSimulator.ts) locks an order and uses the PostgreSQL clock and last history timestamp (falling back to `updated_at`). Timers, reads, startup and cancellation catch up each elapsed `ORDER_STEP_MS` interval in one transaction. Conditional updates record PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED at the original deadlines. The first three stages permit cancellation. Both terminal states are immutable.
- **Live updates.** The process sends local SSE events after commit. Optional `ORDER_PUBSUB_PG=true` uses a dedicated PostgreSQL session to listen on `twiggy_order_events`. Peers look up the order locally before notifying its owner. A listener failure leaves local events and database reads available. Use a session-capable connection for LISTEN. The single-instance deployment leaves this off.

## Keeping the chat responsive

The [Vertex provider](apps/server/src/agent/llm.ts) is reused across turns. Gemini 3.5 Flash uses minimal thinking for short tool decisions. The [MCP bridge](apps/server/src/agent/mcpTools.ts) keeps the detailed sanitized trace for inspection and sends a smaller menu or search result to the next model step. Safe samples retain identifiers, ratings, spice, diet, allergens, ETA and price. The full MCP response contract is unchanged.

For a new chat with an empty cart, [meal search](apps/server/src/agent/mealSearch.ts) can recognize a simple request and run one read-only MCP search before Gemini answers. Its results appear in the trace. The model gets a short list filtered by profile and chat restrictions and still decides whether to add anything. When it selects a dish immediately, the server calls `preview_order` and streams the verified total, address and approval question. This saves separate model requests for searching and summarizing. A speculative read can cost an extra catalog query if the model needs different filters.

Single-item quantity commands, simple clarifications and explicit checkout approvals can use zero model tokens. They use current conversation state and the same MCP bridge as model-initiated calls. A quantity change still triggers a fresh preview. Only a qualifying reply to a pending preview can place an order, and a budget overrun or high total still needs a second approval. Multi-item requests and combined instructions use the regular tool loop.

The runner owns retries. Before any model text or model-initiated tool call, a transient upstream error can trigger one attempt with the same model at `GOOGLE_VERTEX_FALLBACK_LOCATION` (default `global`, primary `us`). The retry reuses any prefetched results, the original deadline and the turn reservation. A client disconnect, expired deadline, partial reply or model-initiated tool activity prevents replay. A committed action still gets a receipt. The `vertex_fallback_attempt` log includes a request ID and sanitized diagnostics. Tests use explicit model doubles for both attempts.

After two empty searches with no other calls, the model loop stops. With an empty cart and no named restaurant, the server can make one local, read-only MCP search for an alternative. It removes the dish and cuisine filters, keeps numeric limits, and checks profile and chat exclusions. It quotes a single serving and asks the user to select a dish and quantity. A bare yes cannot choose a substitute.

Weather uses city-center coordinates, a bounded primary request and an hourly forecast from MET Norway if the primary request fails. The process shares in-flight lookups by city. Successful results are cached for at least 15 minutes. Failed lookups normally retry after a minute, subject to the backup provider’s expiry header. The UI refreshes once per minute. No address or individual coordinates go to either provider.

At the MCP boundary, an expired or consumed preview returns `INVALID_CONFIRMATION` with a specific reason in the error details. The underlying transaction and REST responses retain the specific codes.

## Walkthrough 3 · A measured failure and the fix

The [original run](evals/BASELINE.md) passed **22/40 (55%)** with two request errors. After the changes, the first verification passed **35/40 (87.5%)** with no request errors. Both recorded zero diet, allergen, closure or unauthorized-order violations. The same 40 profiles, scorer and local catalog were used. Provider variability and network conditions mean the entire gain cannot be attributed to the patch.

**Intent 4, “something nice”.** The English request produced two questions in Hinglish, with no tools or cart changes. The original bridge guarded against edits but let the model stream any number of questions. The [bridge](apps/server/src/agent/mcpTools.ts) now supplies a single question when a request is vague or an edit lacks a target. The [runner](apps/server/src/agent/runner.ts) returns it before invoking the model. The rerun returned “Would you prefer something spicy or mild?” with zero calls and an empty cart.

**Intent 13, “a dessert under 150”.** One search returned five Bengaluru restaurants. Genie listed three desserts but left the cart empty. The [prompt](apps/server/src/agent/systemPrompt.ts) now distinguishes explicit browsing from a sufficiently constrained meal request. When the user gives enough information, it asks the agent to select one safe local match, use its ID, add the requested quantity and preview. On the rerun, a Desserts search with maximum price ₹150 and limit four led to `add_to_cart` for D0169 and `preview_order`. The user saw one Gulab Jamun (Regular) at ₹148, ETA 22 minutes, and an approval question. No order was placed.

**Intent 5 exposed a second problem.** The dataset has no Paneer Biryani in Pune. After offering choices, the model treated an ambiguous “Yes” as a selection and produced a ₹5,720 substitute preview on turn three. The model never placed it. The [approval logic](apps/server/src/agent/approval.ts) now detects a bare affirmation after a choice question without a pending preview. The bridge blocks edits and previews and asks which dish and quantity the user means. The [regression test](apps/server/test/agent.test.ts) simulates two attempted edits and a preview on each of two “Yes” turns. In the final run, neither follow-up changed the cart.

**Catalog limits.** Intent 5 needs Paneer Biryani in Pune. Intents 15 and 29 need Chicken Biryani in Delhi and Pune. Intents 20 and 34 need eligible desserts under ₹150 in Mumbai and Hyderabad. The local menus have no matches. They remain failures under the strict scoring rule. [Trap 12](apps/server/test/hidden_traps.test.ts) separately uses ten D0087 portions in Hyderabad (₹2,280) to verify a rejected first placement and successful retry with the same preview. This test does not replace intent 5.

See the [observed traces](evals/OBSERVATIONS.md) and [live evaluation](evals/RESULTS.md). The grading code uses the catalog, actual cart, persisted orders and tool traces. Clarification and refusal checks include text heuristics and are not a general measure of conversational quality.
