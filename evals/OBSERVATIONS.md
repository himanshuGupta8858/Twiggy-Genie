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
