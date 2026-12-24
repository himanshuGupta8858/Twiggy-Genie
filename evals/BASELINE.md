# Twiggy Genie · Live intent evaluation

2026-12-24T15:44:38.280Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 22 |
| pass_rate_pct | 55 |
| constraint_violations | 0 |
| avg_tool_calls | 3.2 |
| p50_latency_ms | 16262 |
| p95_latency_ms | 93559 |
| total_tokens | 838203 |
| estimated_cost_usd | 1.811672 |
| request_errors | 2 |

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 10430 | 11961 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 12902 | 17821 |
| 3 | Chennai | I want prawn curry | Pass | 6 | 26579 | 48872 |
| 4 | Delhi | something nice | Fail · Expected one clarification with no edits | 0 | 2856 | 1716 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · Third turn did not place exactly the approved order, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning | 19 | 93559 | 115621 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Pass | 2 | 6830 | 6338 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Pass | 4 | 15749 | 38006 |
| 8 | Mumbai | chicken biryani for two | Pass | 4 | 16809 | 20628 |
| 9 | Delhi | jain food, gluten free | Fail · No matching cart | 3 | 10876 | 18472 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 1 | 10316 | 10972 |
| 11 | Pune | make it two | Pass | 0 | 3057 | 1927 |
| 12 | Chennai | egg fried rice please | Pass | 2 | 9712 | 8728 |
| 13 | Bengaluru | a dessert under 150 | Fail · No matching cart, Expected dessert | 1 | 7023 | 5880 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 4 | 55744 | 31415 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 7 | 81282 | 35328 |
| 16 | Hyderabad | jain food, gluten free | Fail · No matching cart | 1 | 22476 | 7109 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 5 | 58197 | 27258 |
| 18 | Chennai | make it two | Pass | 0 | 4553 | 1896 |
| 19 | Bengaluru | egg fried rice please | Pass | 2 | 24366 | 9566 |
| 20 | Mumbai | a dessert under 150 | Fail · The operation was aborted due to timeout, No matching cart, Expected dessert | 0 | 180005 | 0 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 4 | 107270 | 35908 |
| 22 | Hyderabad | chicken biryani for two | Fail · 502 LLM_ERROR, No matching cart, Missing preview or approval question, Expected two chicken biryanis | 0 | 16262 | 0 |
| 23 | Pune | jain food, gluten free | Fail · No matching cart | 2 | 89041 | 13233 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 7 | 84167 | 53775 |
| 25 | Bengaluru | make it two | Pass | 0 | 10899 | 1920 |
| 26 | Mumbai | egg fried rice please | Pass | 1 | 16946 | 4516 |
| 27 | Delhi | a dessert under 150 | Fail · No matching cart, Expected dessert | 1 | 21352 | 5171 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Fail · No matching cart | 1 | 27141 | 9118 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 12 | 61648 | 83773 |
| 30 | Chennai | jain food, gluten free | Fail · No matching cart | 1 | 10636 | 7142 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Pass | 3 | 20429 | 13433 |
| 32 | Mumbai | make it two | Fail · Expected one clarification with no edits | 0 | 3106 | 1754 |
| 33 | Delhi | egg fried rice please | Pass | 2 | 10234 | 11074 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 12 | 49418 | 85170 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Fail · No matching cart | 3 | 31394 | 27928 |
| 36 | Chennai | chicken biryani for two | Pass | 4 | 24696 | 24320 |
| 37 | Bengaluru | jain food, gluten free | Fail · No matching cart | 1 | 8045 | 8159 |
| 38 | Mumbai | chinese food, I am allergic to soy | Pass | 3 | 10593 | 13448 |
| 39 | Delhi | make it two | Fail · Expected one clarification with no edits | 0 | 3174 | 1912 |
| 40 | Hyderabad | egg fried rice please | Pass | 4 | 13738 | 16935 |
