import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { MockLanguageModelV4 } from "ai/test";
import { simulateReadableStream } from "ai";

export function chatModel(pool) {
  const steps = [
    "**Chaliye**, aapke liye kuch dekhte hain. CONF-DEMO-0001",
    "Which cuisine would you prefer?",
    ["preview_order", {}], "Here's your cart.", "I kept your cart unchanged.",
    ["search_restaurants", { query: "Mysore Masala Dosa" }],
    ["add_to_cart", { dish_id: "D0001", quantity: 1 }], ["preview_order", {}],
    "I've found a **Mysore Masala Dosa** for you.",
    ["place_order", { confirm_high_value: true }], "Your order is on its way.",
    ["add_to_cart", { dish_id: "D0010", quantity: 1 }], "This dish contains peanut.",
    ["add_to_cart", { dish_id: "D0005", quantity: 1 }], ["preview_order", {}],
    "Here is the preview.", ["place_order", {}], "Your order was placed.",
  ];
  let count = 0;
  return new MockLanguageModelV4({ doStream: async () => {
    const step = steps[count++];
    assert.ok(step, "Unexpected chat step");
    const tool = Array.isArray(step);
    if (tool && step[0] === "place_order") {
      const { rows } = await pool.query("SELECT id FROM order_confirmations WHERE used_at IS NULL ORDER BY expires_at DESC LIMIT 1");
      step[1].confirmation_id = rows[0].id;
    }
    const chunks = tool ? [{ type: "tool-call", toolName: step[0], toolCallId: "tool-" + count,
      input: JSON.stringify(step[1]) }] : [
      { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: step.slice(0,6) },
      { type: "text-delta", id: "t", delta: step.slice(6) }, { type: "text-end", id: "t" },
    ];
    return { stream: simulateReadableStream({ initialDelayInMs: null, chunkDelayInMs: 10,
      chunks: [{ type: "stream-start", warnings: [] }, ...chunks, {
        type: "finish", finishReason: { unified: tool ? "tool-calls" : "stop" },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
      }] }) };
  } });
}

export async function runBrowser(url) {
  const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"]
    .find(p => p && existsSync(p));
  if (!executablePath) throw new Error("Set CHROME_PATH to an installed Chromium browser.");
  const browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.name + ": " + e.message.slice(0,120)));
  page.on("console", msg => { if (msg.type() === "error") errors.push("Browser console error: " + msg.text().slice(0,90)); });
  page.setDefaultTimeout(9000);
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => button(name).click();
  const text = name => page.getByText(name, { exact: true }).first().waitFor();
  async function send(message) {
    await page.getByPlaceholder("Ask Genie", { exact: false }).fill(message);
    await click("Send message");
  }
  async function checkView(name) {
    await page.evaluate(() => document.fonts.ready);
    if (name.endsWith("preview")) await page.waitForFunction(() => document.querySelector(".preview .primary:enabled"));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
    if (process.env.TWIGGY_SHOTS) {
      mkdirSync(process.env.TWIGGY_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.TWIGGY_SHOTS, name + ".png") });
    }
  }
  try {
    await page.goto(url);
    await text("Welcome back");
    await checkView("signin");
    await click("Quick Eval Sandbox");
    await page.getByText("Peanut", { exact: true }).click();
    await page.locator('[name="budget"]').fill("300");
    await checkView("sandbox");
    await click("Start Sandbox");
    await text("Your cart is empty");
    await page.reload();
    await text("Your cart is empty");
    await checkView("chat");
    await click("Connect to MCP");
    assert.equal(await page.getByLabel("Server URL", { exact: true }).inputValue(), url + "/mcp");
    assert.ok((await page.getByLabel("Bearer token", { exact: true }).inputValue()).length > 20);
    await click("Close");
    await click("Profile settings");
    await page.locator('input[name="name"]').fill("Mira");
    await click("Save changes");
    await text("Mira");
    console.log("Browser PASS · Sandbox login, reload, MCP details and profile update.");
    await text("Weather offline");
    assert.equal(await page.locator(".context-chips button").count(), 3);
    await page.locator(".microphone").waitFor();
    await button("Switch voice language").waitFor();
    await page.locator(".voice-settings button").last().waitFor();
    await captureVoiceChecks(page, click, text, checkView);
    await click("New Chat");
    await text("Light Jain lunch");
    await click("Group Order");
    const link = await page.locator(".host-box a").getAttribute("href");
    assert.ok(link.startsWith(url + "/group/TWIG-"));
    await page.locator(".host-box .live").filter({ hasText: "Live" }).waitFor();
    const guest = await browser.newPage({ viewport: { width: 1200, height: 850 } });
    guest.setDefaultTimeout(9000);
    guest.on("pageerror", e => errors.push(e.message.slice(0,90)));
    guest.on("console", e => { if (e.type() === "error") errors.push("Guest console error: " + e.text().slice(0,90)); });
    await guest.goto(link);
    assert.equal(await guest.evaluate(() => localStorage.getItem("twiggy.token")), null);
    await guest.getByLabel("Your name").fill("Riya");
    await guest.getByLabel("Choose restaurant").selectOption("R001");
    const guestButton = name => guest.getByRole("button", { name, exact: true });
    await guestButton("Add Idli Sambar").click();
    await guestButton("Increase Idli Sambar").waitFor();
    await guestButton("Add Lemon Rice (Regular)").click();
    await guestButton("Increase Lemon Rice (Regular)").waitFor();
    await page.locator(".host-box .person").filter({ hasText: "Lemon Rice" }).waitFor();
    await checkView("group-host");
    await guest.evaluate(() => window.scrollTo(0, 0));
    if (process.env.TWIGGY_SHOTS) await guest.screenshot({ path: join(process.env.TWIGGY_SHOTS, "group-guest.png") });
    await guest.setViewportSize({ width: 390, height: 844 });
    assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await guest.locator(".guest-main .line button.slim").evaluateAll(buttons =>
      buttons.length > 0 && buttons.every(b => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1)));
    if (process.env.TWIGGY_SHOTS) await guest.screenshot({ path: join(process.env.TWIGGY_SHOTS, "group-phone.png") });
    await click("Import Group Cart");
    await guest.getByText("Imported", { exact: true }).waitFor();
    await page.locator(".host-box .warning").filter({ hasText: "peanut" }).waitFor();
    assert.equal(await page.locator(".cart-items .line").count(), 1);
    await button("Remove Idli Sambar").waitFor();
    await checkView("group-result");
    await guest.close();
    await click("Dismiss group");
    await click("Clear cart");
    await text("Your cart is empty");
    console.log("Browser PASS · Public group link, separate guest, live SSE to both browsers, import, peanut skip and closed group.");
    await click("Browse menu");
    await page.getByRole("button", { name: /Chaat Hub 1 / }).first().click();
    await button("Add Mysore Masala Dosa").waitFor();
    assert.equal(await button("Add Lemon Rice (Regular)").isDisabled(), true);
    await checkView("browse");
    await click("Add Mysore Masala Dosa");
    await click("Increase Mysore Masala Dosa");
    await text("₹686");
    await click("Remove Mysore Masala Dosa");
    await text("Your cart is empty");
    console.log("Browser PASS · Menu, allergen block, cart add, quantity and removal.");
    await click("Browse menu");
    await page.getByRole("button", { name: /Chaat Hub 1 / }).first().click();
    await click("Add Idli Sambar");
    await click("Review with Genie");
    await click("Cancel");
    await text("I kept your cart unchanged.");
    assert.equal(await button("Confirm & Place Order").count(), 0);
    assert.equal(await page.locator(".update").count(), 0);
    await click("Clear cart");
    await text("Your cart is empty");
    await click("New Chat");
    await text("Light Jain lunch");
    console.log("Browser PASS · Cart review, preview cancellation without placement, and clear cart.");
    await send("Order a Mysore Masala Dosa");
    await button("Confirm & Place Order").waitFor();
    await page.locator(".trace summary").first().click();
    await page.locator(".trace pre").first().waitFor();
    await page.locator(".trace summary").first().click();
    await checkView("preview");
    await click("Confirm & Place Order");
    await button("Confirm again & place order").waitFor();
    assert.equal(await page.locator(".update").count(), 0);
    await click("Confirm again & place order");
    await page.locator(".update").filter({ hasText: "Delivered" }).waitFor();
    assert.equal(await page.locator(".update").count(), 5);
    assert.equal(await page.locator(".stepper .reached").count(), 5);
    await checkView("delivered");
    await page.reload();
    await text("Order a Mysore Masala Dosa");
    assert.equal(await button("Confirm & Place Order").count(), 0);
    await click("New Chat");
    await text("Light Jain lunch");
    await send("Order lemon rice");
    await text("ALLERGEN_VIOLATION");
    await text("Guardrail Blocked");
    console.log("Browser PASS · Chat SSE, tool inspector, budget reconfirmation, five distinct milestones, history, fresh chat and guardrail trace.");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkView("mobile-guard");
    await send("Get me idli");
    await button("Confirm & Place Order").waitFor();
    await checkView("mobile-preview");
    await click("Confirm & Place Order");
    await page.locator(".update").first().waitFor();
    await page.locator(".bottom-nav button").last().click();
    page.once("dialog", d => d.accept());
    await click("Cancel Order");
    await text("Order cancelled");
    await checkView("mobile-orders");
    await click("Chat");
    await page.locator(".update").filter({ hasText: "Order cancelled" }).waitFor();
    await click("Profile settings");
    await click("Sign out");
    await text("Welcome back");
    await page.setViewportSize({ width: 320, height: 670 });
    await checkView("compact-signin");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkView("mobile-signin");
    await click("Sign Up");
    await page.locator('input[name="name"]').fill("Demo");
    await page.locator('input[name="email"]').fill("demo@example.test");
    await page.locator('input[name="password"]').fill("browser-test-only");
    await click("Create Account");
    await text("Light Jain lunch");
    await checkView("mobile-chat");
    await click("Profile settings");
    await click("Sign out");
    await page.locator('input[name="email"]').fill("demo@example.test");
    await page.locator('input[name="password"]').fill("browser-test-only");
    await page.locator('form button[type="submit"], form .primary').first().click();
    await text("Light Jain lunch");
    assert.deepEqual(errors, []);
    console.log("Browser PASS · Mobile preview, cancellation, status update, signup and sign-in. No uncaught browser errors.");
  } catch (e) {
    if (!await page.locator("dialog").count()) await checkView("failure").catch(() => {});
    if (errors.length) console.error(errors);
    throw e;
  } finally { await browser.close(); }
}

// No microphone capture or sound output. Exercise both browser capability paths and the real chat stream.
async function captureVoiceChecks(page, click, text, checkView) {
  await page.addInitScript(() => {
    const unsupported = sessionStorage.getItem("voice-test") === "off";
    class Input {
      start() {
        window.testMic = this;
        this.onresult({ results: [{ isFinal: false, 0: { transcript: "bhai kuch" } }] });
      }
      stop() { this.onend(); }
      abort() { this.onend(); }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: unsupported ? undefined : Input });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined });
    Object.defineProperty(window, "speechSynthesis", { value: unsupported ? undefined : {
      speak: utterance => { window.testSpoken = utterance.text; window.testLang = utterance.lang; },
      cancel: () => {
        if (window.testSpoken) window.lastCancelled = window.testSpoken;
        window.testSpoken = "";
      },
    } });
  });
  await page.reload();
  await text("Weather offline");
  await click("Switch voice language");
  await click("Enable voice replies");
  await click("Voice input");
  await page.locator(".voice-note").filter({ hasText: "bhai kuch" }).waitFor();
  await checkView("voice");
  assert.equal(await page.evaluate(() => window.testMic.lang), "hi-IN");
  await page.evaluate(() => window.testMic.onresult({ results: [
    { isFinal: true, 0: { transcript: "bhai kuch teekha" } },
  ] }));
  // The recognition event schedules a React state update. Wait for the rendered draft.
  await page.waitForFunction(() => document.querySelector("textarea")?.value === "bhai kuch teekha");
  assert.equal(await page.getByLabel("Message Genie").inputValue(), "bhai kuch teekha");
  const nextChat = () => page.waitForRequest(req => req.url().endsWith("/api/chat") && req.method() === "POST");
  const dictated = nextChat();
  await click("Send message");
  assert.equal((await dictated).postDataJSON().message, "bhai kuch teekha");
  await page.waitForFunction(() => window.testSpoken?.includes("Chaliye"));
  assert.equal(await page.evaluate(() => window.testLang), "hi-IN");
  assert.doesNotMatch(await page.evaluate(() => window.testSpoken), /\*\*|CONF-/);
  const pending = nextChat();
  await page.locator(".context-chips button").first().click();
  const { context, message } = (await pending).postDataJSON();
  assert.equal(context.language_hint, "hi-IN");
  assert.equal(context.weather.source, "fallback");
  assert.ok(context.time_of_day);
  assert.match(message, /vegetarian.*₹300.*peanut/);
  await page.waitForFunction(() => window.testSpoken?.includes("cuisine"));
  assert.match(await page.evaluate(() => window.lastCancelled), /Chaliye/);
  await click("Mute voice replies");
  assert.equal(await page.evaluate(() => window.testSpoken), "");
  await click("Voice input");
  await page.evaluate(() => window.testMic.onerror({ error: "not-allowed" }));
  await page.locator(".voice-note").filter({ hasText: "Microphone permission denied" }).waitFor();
  await click("Dismiss");
  await page.evaluate(() => sessionStorage.setItem("voice-test", "off"));
  await page.reload();
  await text("Weather offline");
  assert.ok(await page.locator(".microphone").isDisabled());
  assert.ok(await page.locator(".voice-settings button").last().isDisabled());
  await page.evaluate(() => sessionStorage.removeItem("voice-test"));
  await page.reload();
  await text("Weather offline");
  console.log("Browser PASS · IST and offline weather chips, chat context, simulated hi-IN dictation to chat, speech output, new turn, mute, permission denial and unsupported browser.");
}
