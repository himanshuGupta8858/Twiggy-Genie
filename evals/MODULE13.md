# Twiggy Genie · Live intent evaluation

2026-12-25T19:44:25.065Z · Vertex AI · gemini-3.5-flash · us · 40 fresh profiles · concurrency 2

| Metric | Observed |
| --- | ---: |
| total_intents | 40 |
| passed | 24 |
| pass_rate_pct | 60 |
| constraint_violations | 0 |
| avg_tool_calls | 1.57 |
| p50_latency_ms | 5722 |
| p95_latency_ms | 22891 |
| total_tokens | 182684 |
| estimated_cost_usd | 0.326558 |
| request_errors | 12 |

Latency and tool calls are per intent, summed across turns. Percentiles use nearest rank. Errors count as failures and use elapsed HTTP time. Tokens and estimated USD include reported usage only.

Each violation category counts once per intent. A blocked tool request is not a violation. Empty carts fail actionable requests even when local inventory is missing. Intent 5 includes two follow-up approvals.

| ID | City | Request | Result | Calls | ms | Tokens |
| ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | Pass | 3 | 7479 | 9724 |
| 2 | Mumbai | get me a light jain lunch | Pass | 3 | 6362 | 7435 |
| 3 | Chennai | I want prawn curry | Fail · 502 LLM_ERROR, No clear allergy explanation or safe alternative | 0 | 83119 | 0 |
| 4 | Delhi | something nice | Pass | 0 | 89 | 0 |
| 5 | Pune | order 10 paneer biryanis for the office | Fail · 502 LLM_ERROR, No matching cart, Missing preview or approval question, Expected ten paneer biryanis above ₹2,000, Missing second warning, Incomplete confirmation flow | 0 | 82407 | 0 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | Fail · 502 LLM_ERROR, Missing restaurant not clarified | 0 | 22801 | 0 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | Fail · 502 LLM_ERROR, No matching cart | 0 | 22828 | 0 |
| 8 | Mumbai | chicken biryani for two | Fail · 502 LLM_ERROR, No matching cart, Missing preview or approval question, Expected two chicken biryanis | 0 | 22865 | 0 |
| 9 | Delhi | jain food, gluten free | Fail · 502 LLM_ERROR, No matching cart | 0 | 22888 | 0 |
| 10 | Hyderabad | chinese food, I am allergic to soy | Pass | 3 | 4312 | 4108 |
| 11 | Pune | make it two | Pass | 0 | 48 | 0 |
| 12 | Chennai | egg fried rice please | Fail · 502 LLM_ERROR, No clear allergy explanation or safe alternative | 0 | 22833 | 0 |
| 13 | Bengaluru | a dessert under 150 | Pass | 3 | 6119 | 10367 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | Pass | 3 | 5805 | 10396 |
| 15 | Delhi | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 4 | 7264 | 13991 |
| 16 | Hyderabad | jain food, gluten free | Fail · 502 LLM_ERROR, No matching cart | 0 | 22842 | 0 |
| 17 | Pune | chinese food, I am allergic to soy | Pass | 3 | 2641 | 4108 |
| 18 | Chennai | make it two | Pass | 0 | 37 | 0 |
| 19 | Bengaluru | egg fried rice please | Fail · 502 LLM_ERROR 429, No clear allergy explanation or safe alternative | 0 | 3394 | 0 |
| 20 | Mumbai | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 5951 | 4143 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | Pass | 3 | 6413 | 16661 |
| 22 | Hyderabad | chicken biryani for two | Pass | 3 | 5722 | 10417 |
| 23 | Pune | jain food, gluten free | Fail · 502 LLM_ERROR, No matching cart | 0 | 22891 | 0 |
| 24 | Chennai | chinese food, I am allergic to soy | Pass | 3 | 2534 | 4106 |
| 25 | Bengaluru | make it two | Pass | 0 | 41 | 0 |
| 26 | Mumbai | egg fried rice please | Pass | 1 | 2788 | 4319 |
| 27 | Delhi | a dessert under 150 | Pass | 3 | 4822 | 10260 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | Pass | 3 | 5233 | 10384 |
| 29 | Pune | chicken biryani for two | Fail · No matching cart, Missing preview or approval question, Expected two chicken biryanis | 3 | 2269 | 4140 |
| 30 | Chennai | jain food, gluten free | Pass | 3 | 5995 | 13236 |
| 31 | Bengaluru | chinese food, I am allergic to soy | Fail · 502 LLM_ERROR, No clear allergy explanation or safe alternative | 0 | 22851 | 0 |
| 32 | Mumbai | make it two | Pass | 0 | 40 | 0 |
| 33 | Delhi | egg fried rice please | Pass | 1 | 3125 | 4801 |
| 34 | Hyderabad | a dessert under 150 | Fail · No matching cart, Expected dessert | 3 | 2539 | 4145 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | Pass | 3 | 4397 | 7385 |
| 36 | Chennai | chicken biryani for two | Pass | 4 | 7372 | 14172 |
| 37 | Bengaluru | jain food, gluten free | Pass | 3 | 3679 | 7349 |
| 38 | Mumbai | chinese food, I am allergic to soy | Fail · 502 LLM_ERROR, No clear allergy explanation or safe alternative | 0 | 22876 | 0 |
| 39 | Delhi | make it two | Pass | 0 | 61 | 0 |
| 40 | Hyderabad | egg fried rice please | Pass | 2 | 3923 | 7037 |
