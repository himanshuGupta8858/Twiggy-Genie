# Twiggy Genie · Chat latency evaluation

Evaluated [`7448ac3b4ba32b38f6dbba748b6b8e8f743841da`](https://github.com/himanshuGupta8858/Twiggy-Genie/commit/7448ac3b4ba32b38f6dbba748b6b8e8f743841da) on local HTTP and PostgreSQL using live US Vertex Gemini 3.5 Flash. Fallback was disabled. The [previous run](FINAL_EVAL.md) used the same 40 intents, grader, catalog, endpoint and worker count.

2026-12-27T06:37:29.172Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles · concurrency 2

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 35 |
| pass_rate_pct | 87.5 |
| constraint_violations | 0 |
| avg_tool_calls | 2.13 |
| p50_latency_ms | 1627 |
| p95_latency_ms | 4837 |
| total_tokens | 136650 |
| estimated_cost_usd | 0.241915 |
| request_errors | 0 |

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

## Comparison

| Measure | Previous run | This run | Reduction |
| --- | ---: | ---: | ---: |
| Median latency | 12.028 s | 1.627 s | 86.5% |
| P95 latency | 23.148 s | 4.837 s | 79.1% |
| Reported tokens | 320,512 | 136,650 | 57.4% |
| Estimated cost | US$0.563940 | US$0.241915 | 57.1% |

39 of 40 intents finished faster. Both runs had the same 35 successes, zero request errors and zero measured constraint violations. Intents 5, 15, 20, 29 and 34 had no matching open local inventory and remain failures. None placed an order.

The client also measured elapsed HTTP time. The new median was 1.635 s and P95 was 4.846 s per intent. Both runs had 34 model-backed chat turns and eight turns with no reported token usage. Considering just those 34 model-backed turns, the new median HTTP time was 1.714 s and P95 was 5.464 s.

Genie can now run a read-only menu search before the first model step. For a simple meal the model can select a dish directly, then the server previews it through MCP. Single-item quantity edits and explicit approvals can run without another model decision. Model response times and network conditions vary across runs. The timings here describe the local benchmark, and a hosted service may have additional network and cold-start delays.

To repeat the measurement, follow the [setup instructions](../README.md#quickstart), set both Vertex locations to `us` and use the following command. It makes billable model requests and keeps the previous reports intact.

```sh
npm run eval -- --limit 40 --concurrency 2 --out evals/recheck.md --json evals/recheck.raw.json
```

## Per-intent results

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 4543 | 2983 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 4452 | 3420 |
| 3 | Chennai | I want prawn curry | Pass | 1 | 1905 | 2524 |
| 4 | Delhi | something nice | Pass | 0 | 73 | 0 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · Third turn did not place exactly the approved order, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning | 3 | 5528 | 10569 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 2 | 4837 | 7798 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 3 | 1898 | 3406 |
| 8 | Mumbai | chicken biryani for two | Pass | 3 | 1819 | 3433 |
| 9 | Delhi | jain food, gluten free | Pass | 3 | 1527 | 3388 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 1 | 1627 | 2525 |
| 11 | Pune | make it two | Pass | 0 | 42 | 0 |
| 12 | Chennai | egg fried rice please | Pass | 2 | 3248 | 5211 |
| 13 | Bengaluru | a dessert under 150 | Pass | 3 | 1392 | 3427 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 3 | 1565 | 3428 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 5 | 7607 | 14065 |
| 16 | Hyderabad | jain food, gluten free | Pass | 3 | 1459 | 3396 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 1 | 1663 | 2511 |
| 18 | Chennai | make it two | Pass | 0 | 39 | 0 |
| 19 | Bengaluru | egg fried rice please | Pass | 2 | 3196 | 5535 |
| 20 | Mumbai | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 1459 | 2515 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 3 | 1516 | 3405 |
| 22 | Hyderabad | chicken biryani for two | Pass | 3 | 1384 | 3447 |
| 23 | Pune | jain food, gluten free | Pass | 3 | 1420 | 3412 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 1 | 1756 | 2521 |
| 25 | Bengaluru | make it two | Pass | 0 | 34 | 0 |
| 26 | Mumbai | egg fried rice please | Pass | 2 | 2704 | 5207 |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 1785 | 3143 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 3 | 1642 | 3429 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 3 | 1706 | 2490 |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 1463 | 3394 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 1 | 2016 | 2506 |
| 32 | Mumbai | make it two | Pass | 0 | 34 | 0 |
| 33 | Delhi | egg fried rice please | Pass | 2 | 3528 | 5768 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 1347 | 2517 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Pass | 3 | 1476 | 3419 |
| 36 | Chennai | chicken biryani for two | Pass | 3 | 1625 | 3446 |
| 37 | Bengaluru | jain food, gluten free | Pass | 3 | 4498 | 3392 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 1 | 1877 | 2519 |
| 39 | Delhi | make it two | Pass | 0 | 33 | 0 |
| 40 | Hyderabad | egg fried rice please | Pass | 1 | 1447 | 2501 |
