# Twiggy Genie · Live intent evaluation

2026-12-24T20:12:42.576Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles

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

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 8639 | 9585 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 6124 | 7293 |
| 3 | Chennai | I want prawn curry | Pass | 2 | 5137 | 4030 |
| 4 | Delhi | something nice | Pass | 1 | 3163 | 4523 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · Third turn did not place exactly the approved order, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning | 6 | 10032 | 12281 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 2 | 4040 | 6607 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 3 | 5938 | 17505 |
| 8 | Mumbai | chicken biryani for two | Pass | 3 | 5719 | 10289 |
| 9 | Delhi | jain food, gluten free | Pass | 3 | 11331 | 10130 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 2 | 2820 | 4038 |
| 11 | Pune | make it two | Pass | 1 | 2995 | 4033 |
| 12 | Chennai | egg fried rice please | Pass | 1 | 3346 | 4262 |
| 13 | Bengaluru | a dessert under 150 | Pass | 3 | 4181 | 7265 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 3 | 5207 | 11232 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 4 | 7327 | 13797 |
| 16 | Hyderabad | jain food, gluten free | Pass | 3 | 6461 | 10182 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 2 | 2633 | 4038 |
| 18 | Chennai | make it two | Pass | 1 | 3009 | 4035 |
| 19 | Bengaluru | egg fried rice please | Pass | 1 | 3250 | 4571 |
| 20 | Mumbai | a dessert under 150 | Fail · No matching cart, Expected dessert | 2 | 2756 | 4073 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 3 | 5413 | 16548 |
| 22 | Hyderabad | chicken biryani for two | Pass | 3 | 4149 | 7286 |
| 23 | Pune | jain food, gluten free | Pass | 3 | 6350 | 10218 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 2 | 2720 | 4036 |
| 25 | Bengaluru | make it two | Pass | 1 | 2576 | 4031 |
| 26 | Mumbai | egg fried rice please | Pass | 1 | 2694 | 4256 |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 6339 | 10111 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 3 | 6672 | 10260 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 2 | 2797 | 4060 |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 6411 | 10200 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 2 | 2602 | 4040 |
| 32 | Mumbai | make it two | Pass | 1 | 2669 | 4038 |
| 33 | Delhi | egg fried rice please | Pass | 1 | 3306 | 4770 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 2 | 2627 | 4075 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Pass | 3 | 15420 | 18027 |
| 36 | Chennai | chicken biryani for two | Pass | 4 | 16574 | 14003 |
| 37 | Bengaluru | jain food, gluten free | Pass | 3 | 14055 | 7240 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 2 | 6077 | 4036 |
| 39 | Delhi | make it two | Pass | 1 | 10766 | 4031 |
| 40 | Hyderabad | egg fried rice please | Pass | 2 | 8672 | 6932 |
