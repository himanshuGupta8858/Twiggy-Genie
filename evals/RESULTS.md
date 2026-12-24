# Twiggy Genie · Live intent evaluation

2026-12-24T15:53:51.085Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles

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

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 11240 | 12294 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 11279 | 13673 |
| 3 | Chennai | I want prawn curry | Pass | 2 | 11229 | 11677 |
| 4 | Delhi | something nice | Pass | 0 | 2456 | 1942 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · Third turn did not place exactly the approved order, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning | 17 | 60381 | 106916 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 2 | 6125 | 6519 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 6 | 26918 | 35727 |
| 8 | Mumbai | chicken biryani for two | Pass | 3 | 8446 | 13078 |
| 9 | Delhi | jain food, gluten free | Pass | 3 | 10613 | 13998 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 3 | 11749 | 16120 |
| 11 | Pune | make it two | Pass | 0 | 3006 | 2136 |
| 12 | Chennai | egg fried rice please | Pass | 1 | 7156 | 5088 |
| 13 | Bengaluru | a dessert under 150 | Pass | 3 | 11830 | 15121 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 4 | 19729 | 17989 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 12 | 64384 | 77994 |
| 16 | Hyderabad | jain food, gluten free | Pass | 3 | 15198 | 14320 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 2 | 10302 | 11948 |
| 18 | Chennai | make it two | Pass | 0 | 4361 | 2045 |
| 19 | Bengaluru | egg fried rice please | Pass | 1 | 13926 | 5771 |
| 20 | Mumbai | a dessert under 150 | Fail · No matching cart, Expected dessert | 12 | 55599 | 85246 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 5 | 18678 | 23461 |
| 22 | Hyderabad | chicken biryani for two | Pass | 3 | 14712 | 16578 |
| 23 | Pune | jain food, gluten free | Pass | 4 | 20271 | 17401 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 4 | 18283 | 23009 |
| 25 | Bengaluru | make it two | Pass | 0 | 4701 | 2105 |
| 26 | Mumbai | egg fried rice please | Pass | 1 | 6170 | 5074 |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 11011 | 12444 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 3 | 11886 | 23363 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 6 | 18984 | 35226 |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 10260 | 14599 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 4 | 12915 | 17061 |
| 32 | Mumbai | make it two | Pass | 0 | 3680 | 2034 |
| 33 | Delhi | egg fried rice please | Pass | 1 | 6785 | 5900 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 12 | 56252 | 93664 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Pass | 5 | 17900 | 22032 |
| 36 | Chennai | chicken biryani for two | Pass | 3 | 11304 | 11685 |
| 37 | Bengaluru | jain food, gluten free | Pass | 3 | 9480 | 14188 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 3 | 10231 | 14772 |
| 39 | Delhi | make it two | Pass | 0 | 2441 | 2014 |
| 40 | Hyderabad | egg fried rice please | Pass | 4 | 23438 | 17934 |
