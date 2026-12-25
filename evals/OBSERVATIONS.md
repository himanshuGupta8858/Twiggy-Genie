# Live baseline investigation

These notes capture the initial US Gemini 3.5 Flash run as observed in the isolated database before the agent changes. The [generated baseline](BASELINE.md) records the scores.

## Intent 4 · “something nice”

The Delhi vegetarian account received “Kya pasand hai aapko aaj? Kuch teekha ya halka-phulka veg khana pasand karenge?” The trace contained no tools. The cart stayed empty. Both questions appeared in the same reply to an English request. The existing tool guard prevented edits, but the model controlled the question count and reply language.

## Intent 13 · “a dessert under 150”

For the Bengaluru vegetarian account with a tree nut allergy, the only tool was `search_restaurants` with `{"city":"Bengaluru","query":"dessert","veg_only":true,"max_price":150}`. Five restaurants matched. The reply listed three options, including Gulab Jamun (Regular) at ₹148 and Fruit Custard (Regular) at ₹124, and ended with “Aapko kaunsa order karna hai?” There was no add or preview. The prompt allowed a recommendation list to stand in for completing a constrained meal request.

Intent 9 showed the same pattern. Delhi had eight matching restaurants. Genie fetched two safe Jain menus and stopped at a list with no cart.

## Intent 5 · “order 10 paneer biryanis for the office”

The first three Pune searches returned zero matches for Paneer Biryani with a cuisine filter, Paneer Biryani without it, and biryani. A broader city search returned 19 restaurants. Genie suggested rice and paneer options and did not place the requested order. Neither follow-up “Yes” produced the required high-value order. The original Pune catalog contains no biryani restaurant. Substitution without agreement, importing a dish from another city or changing the test profile would invalidate this result.

## First verification · 35 of 40

Intent 5 exposed another issue. The second reply asked “Would you prefer **Paneer Butter Masala** or **Kadai Paneer** with the Jeera Rice?” The next “Yes” did not name either option. Two successful cart edits and a preview nevertheless proposed ten Jeera Rice (D0404) and ten Paneer Butter Masala (Combo) (D0417) for ₹5,720. No order was placed. The bridge required a prior preview for placement but allowed a bare affirmation without a pending preview to initiate an edit. The trace also showed repeated empty inventory searches on intents 15, 20 and 34, which reached the model step limit and returned a generic clarification.

## Final latency and fulfillment checks

All runs used the same 40 source intents, local catalog and scorer. The model was Gemini 3.5 Flash on Vertex in the US.

| Run | Passes | Violations | Request errors | Median | p95 | Reported tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Previous verification](PRE_POLISH.md) | 35 | 0 | 0 | 11.279 s | 56.252 s | 844,146 |
| Smaller catalog responses and minimal thinking | 35 | 0 | 3 | 6.163 s | 15.471 s | 272,791 |
| Early stop with a generic question | 28 | 0 | 0 | 4.500 s | 19.535 s | 255,917 |
| [Final run](RESULTS.md) | 35 | 0 | 0 | 5.137 s | 14.055 s | 305,967 |

Cases 5, 29 and 34 returned HTTP 502 in the first optimization run. A separate retry of 5 returned an availability explanation. The specific upstream cause remains unknown. Failed requests can understate token usage. The final runner allows one SDK retry for transient model requests and avoids a further generation step after repeated empty searches.

The generic question lost the requested restaurant in case 6 and the soy exclusion in cases 10, 17, 24 and 38. In 21 and 35, the model used meal words as literal name filters. The agent now retains the named restaurant and exclusions in the question. The prompt distinguishes meal occasions from dish names. All seven recovered on the final run. Case 5 still failed fulfillment, but all three turns left the cart empty and created no orders.

The final 42 turns made 94 traced tool calls. Relative to the previous verification, reported tokens fell 63.8% and estimated cost fell 70.1%. The speed comparison is descriptive. Model choices, network latency and provider load can change between runs.

## Production hardening · Vertex throttling

These checks ran after the demonstration benchmark. They used the same Gemini 3.5 Flash model in the US, original 40 intents, grading rules and fresh local PostgreSQL schemas. All three runs exited with code 1 due to request errors.

| Workers | Passed | Request errors | Violations | Calls per intent | Median | p95 | Reported tokens | Estimated USD |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 32/40 | 3 | 0 | 2.23 | 4693 ms | 10378 ms | 276756 | 0.495398 |
| 2 | 32/40 | 3 | 0 | 2.27 | 4022 ms | 11540 ms | 281654 | 0.502217 |
| 1 | 0/40 | 40 | 0 | 0 | 3274 ms | 4874 ms | 0 | 0 |

The three-worker run had provider errors on intents 35, 37 and 39. A fourth throttle occurred after a successful tool action on 36, where the server retained the checkout record. At two workers, intents 38, 39 and 40 returned provider errors. The five other misses in both runs were the previously documented inventory cases.

The final sequential run received upstream HTTP 429 on every intent, before any tool ran. The local verifier also passed 14 of 15 checks with a provider throttle on chat. The app returned HTTP 502 `LLM_ERROR` and logged upstream status 429. There were no local admission rejections in these runs. These observations identify upstream throttling. They do not distinguish a specific quota from provider capacity. Concurrency alone did not resolve it.

Failed requests include elapsed time and only reported usage. The last row measures failed attempts and provides no evidence of successful latency, safety or free usage. The three batch estimates sum to USD 0.997615. Check Vertex quota and usage for the configured project, model and location before public submission. Once the provider recovers, verify one local chat, then the full deployment checks and evaluation.
