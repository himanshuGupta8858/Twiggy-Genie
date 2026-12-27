# Twiggy Genie · Judge walkthrough

[Watch the 72-second Render demo](docs/Twiggy-Genie-Live.mp4) · [Architecture](ARCHITECTURE.md) · [Module 13 evaluation](evals/MODULE13.md)

The silent, captioned recording uses two Chrome sessions on the public Render site, real Vertex chat and simulated delivery. Waits are shortened. It was captured just before the Module 13 rollout, so the weather indicator and closing evaluation card show the previous deployment. The [earlier local demo](docs/Twiggy-Genie-Demo.mp4) remains available.

| Time | What to watch |
| --- | --- |
| 0:00 | Mira wants a spicy vegetarian meal in Bengaluru within 30 minutes for under ₹300, without peanuts. |
| 0:14 | MCP checks the catalog. The cart and preview show a ₹272 Mysore Masala Dosa, 18 minutes away. |
| 0:26 | Mira explicitly approves. Follow the five simulated order milestones in the chat and Orders panel. |
| 0:42 | A new group link opens in a separate guest browser. Riya adds idli sambar and lemon rice. |
| 0:53 | The host sees both selections. The import excludes the lemon rice for peanut and keeps the idli. |
| 1:04 | The results card summarizes the 40-intent Render baseline. |

## Three-minute live demo

Open [Twiggy Genie on Render](https://twiggy-genie-2luh.onrender.com). Use a fresh Quick Eval Sandbox and keep the token dialog off screen. The shared service is already running, so local build and startup steps below are optional for a deployed demonstration.

1. **Start outside the chat.** With PostgreSQL running, run `npm run build` followed by `npm run check:inspector`. Inspector 2.13.0 connects over Streamable HTTP with a temporary bearer. In our local run it listed eight tools, found five restaurants, added one Mysore Masala Dosa (Regular) and verified the ₹272 preview with an 18-minute ETA. It stopped before checkout. For a public origin, follow the [manual Inspector steps](README.md#mcp-inspector).
2. **Show the checkout boundary.** Run `npm start`. Open the sandbox, choose Bengaluru, vegetarian, peanut exclusion and ₹300. Ask “Order something spicy under ₹300 in 30 minutes, no peanuts.” Expand a search trace to show the actual arguments and results. Check the price, ETA and address. Confirm once and open Orders. The model may choose a different matching dish.
3. **Try a vague edit.** Use a fresh sandbox with an empty cart and ask “Make it two.” Expect a question. A new chat alone keeps the cart. Then try “bhai kuch teekha veg bhej 300 ke andar” and review the response before confirming.
4. **Show a hard constraint.** In a fresh group order, open the link in another browser, enter a guest name and choose Chaat Hub 1. Add Idli Sambar and Lemon Rice (Regular). Import on the host with the peanut exclusion. Show the skipped line and the host cart.
5. **Demonstrate voice separately.** Run `npm run check:voice` in Chrome with a microphone. The tester says “something spicy”. The check detects the keyword in the composer and replaces the draft with a fixed request before sending. It checks a real preview and browser playback start and completion. It never places an order. This tests desktop Chrome. Device audio quality and mobile speech support need separate listening tests.

Chat uses billable Vertex calls. Keep the bearer dialog closed while projecting or recording. Use test profiles for the live demo.

## Address regression

Use a fresh Bengaluru sandbox with a ₹800 budget, vegetarian diet and peanut exclusion. Keep the cart and the latest tool result visible.

1. Ask “Make it two” before adding anything. Expect one question and no edit.
2. Ask “Order one Mysore Masala Dosa from Chaat Hub 1. Keep it vegetarian, no peanuts, under ₹800 total.” Check the ₹343 preview, then say “Make it two” and check ₹686.
3. Say “Yes, but change delivery address to Indiranagar, Bengaluru first.” Verify a new preview and zero orders.
4. Say “Actually keep only one.” Read the address in the latest `preview_order` result. Confirm only if both the address and the ₹343 total are correct. Review the order receipt, then cancel the simulated order.

On the Module 14 deployment, step 4 produced a reply mentioning Indiranagar while the tool returned MG Road. The test stopped before checkout. The fix carries the validated destination into the next preview and requires the cart's newest confirmation ID under lock. A hash alone cannot tell which of two otherwise identical previews is current. See the [agent regression tests](apps/server/test/agent.test.ts) and [MCP checks](apps/server/test/mcp.test.ts).

## Questions to expect

### A short technical walkthrough

“I can ask Genie for a meal in chat, or use the same eight tools through an external MCP client. Watch what happens when I change one dosa to two. The price changes, and the old approval stops working. PostgreSQL binds the preview to this user, cart, total and delivery address. When I confirm, the transaction rechecks safety and consumes the preview exactly once. The delivery simulator then pushes each update into chat.

“In a fresh account, ‘make it two’ has no target. The server asks one question without spending model tokens. For a clear request, the model can search and edit through MCP. Merchant descriptions are excluded from model inputs.

“An early evaluation exposed a real bug. In Pune, two vague approvals led to a ₹5,720 substitute preview when the requested biryani was unavailable. Now a bare yes cannot choose an alternative. We keep that request in the failure count because the requested dish is still unavailable. To see the high-value rule independently, switch to Hyderabad, set a ₹400 budget and request ten D0087 portions from Royal Corner 4. The ₹2,280 preview needs two approvals.”

### Follow-up questions

**What prevents a model from ordering without approval?** The agent can only confirm a valid preview from the prior turn. A ten-minute, single-use record binds the user, restaurant, quantities, delivery address and total. Checkout locks the rows and rechecks the cart and safety rules. A changed or replayed preview fails. Above the budget or ₹2,000, the chat asks again. External MCP clients must collect approval before submitting the confirmation ID and any required high-value flag.

**When does Genie act?** A specific set of constraints can be enough to build a cart. A missing target, unavailable named restaurant or choice between alternatives needs clarification. Merchant descriptions are excluded from the model’s tool results. Successful cart changes trigger a verified preview.

**What failed in testing?** In an earlier Pune run, two ambiguous “Yes” replies led to a ₹5,720 substitute preview after the requested biryani was unavailable. The agent now blocks edits after an unresolved choice. In the Render baseline both replies left the cart empty. That case still fails fulfillment, as do four other requests with no qualifying local item. The catalog and grader stayed unchanged. The [Module 13 US run](evals/MODULE13.md) separately recorded 12 provider errors. Include them when reporting the results.

**What changed the response time?** For simple meals Genie can fetch eligible dishes through MCP before Gemini decides what to add. The server renders the preview and handles clear quantity changes and approvals through the same guarded tools. In the [latest 40-intent comparison](evals/LATENCY.md), median latency fell from 12.028 to 1.627 seconds and P95 from 23.148 to 4.837 seconds. Both runs used a local server and live US Vertex, passed the same 35 cases and recorded zero constraint violations. Model and network conditions varied. See the [earlier performance work](evals/OBSERVATIONS.md).
