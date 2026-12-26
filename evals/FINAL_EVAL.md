# Twiggy Genie · Live intent evaluation

Evaluated code commit `1676ee64c70eff8e3ebaa8c52ad287eac25925f5` · local PostgreSQL and HTTP server · live US Vertex · one run with fallback disabled.

No open local catalog entry matched the dish or dessert price required for intents 5, 15, 20, 29 and 34. The grader counted all five as failures. None placed an order.

2026-12-26T14:46:19.321Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles · concurrency 2

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 35 |
| pass_rate_pct | 87.5 |
| constraint_violations | 0 |
| avg_tool_calls | 2.38 |
| p50_latency_ms | 12028 |
| p95_latency_ms | 23148 |
| total_tokens | 320512 |
| estimated_cost_usd | 0.56394 |
| request_errors | 0 |

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 16545 | 8403 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 17363 | 8409 |
| 3 | Chennai | I want prawn curry | Pass | 1 | 8776 | 4808 |
| 4 | Delhi | something nice | Pass | 0 | 63 | 0 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · Third turn did not place exactly the approved order, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning | 3 | 7367 | 4771 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 2 | 16553 | 7732 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 3 | 16931 | 18977 |
| 8 | Mumbai | chicken biryani for two | Pass | 3 | 23148 | 8032 |
| 9 | Delhi | jain food, gluten free | Pass | 3 | 18514 | 8351 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 3 | 3520 | 4758 |
| 11 | Pune | make it two | Pass | 0 | 45 | 0 |
| 12 | Chennai | egg fried rice please | Pass | 1 | 9029 | 4954 |
| 13 | Bengaluru | a dessert under 150 | Pass | 3 | 12703 | 8444 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 3 | 17773 | 17526 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 5 | 19199 | 15998 |
| 16 | Hyderabad | jain food, gluten free | Pass | 3 | 15052 | 15017 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 3 | 12028 | 4758 |
| 18 | Chennai | make it two | Pass | 0 | 45 | 0 |
| 19 | Bengaluru | egg fried rice please | Pass | 1 | 7535 | 5312 |
| 20 | Mumbai | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 3645 | 4811 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 3 | 18227 | 17996 |
| 22 | Hyderabad | chicken biryani for two | Pass | 3 | 15864 | 13227 |
| 23 | Pune | jain food, gluten free | Pass | 3 | 18062 | 11672 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 3 | 10770 | 4754 |
| 25 | Bengaluru | make it two | Pass | 0 | 61 | 0 |
| 26 | Mumbai | egg fried rice please | Pass | 1 | 9626 | 4962 |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 7220 | 8300 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 3 | 14292 | 17195 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 3 | 8976 | 4770 |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 8530 | 8322 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 3 | 7186 | 4757 |
| 32 | Mumbai | make it two | Pass | 0 | 269 | 0 |
| 33 | Delhi | egg fried rice please | Pass | 2 | 12969 | 7879 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 13235 | 4831 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Pass | 3 | 21647 | 19495 |
| 36 | Chennai | chicken biryani for two | Pass | 4 | 32909 | 15781 |
| 37 | Bengaluru | jain food, gluten free | Pass | 3 | 23558 | 16014 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 3 | 10672 | 4754 |
| 39 | Delhi | make it two | Pass | 0 | 193 | 0 |
| 40 | Hyderabad | egg fried rice please | Pass | 3 | 15699 | 4742 |
