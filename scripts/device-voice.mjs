import { chromium } from "playwright-core";
import { openChat, withDemo } from "./demo-session.mjs";

async function withVoiceSession(work) {
  const target = process.argv[2];
  if (!target) return withDemo(work);
  const url = new URL(target);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Provide an HTTPS deployment origin");
  }
  const response = await fetch(url.origin + "/api/eval/token", {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 300 }),
  });
  if (!response.ok) throw new Error("Sandbox setup failed with HTTP " + response.status);
  const { token } = await response.json();
  if (!token) throw new Error("No sandbox token returned");
  await work({ origin: url.origin, token });
}

// An interactive check. Only the user can start the microphone. No recording or transcript logging.
await withVoiceSession(async session => {
  const browser = await chromium.launch({ headless: false,
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
  try {
    const page = await openChat(browser, session, null);
    await page.bringToFront();
    if (await page.locator(".microphone").isDisabled()) throw Error("Speech recognition unavailable");
    const info = message => page.evaluate(message => {
      let el = document.getElementById("voice-check");
      if (!el) {
        el = document.createElement("div");
        el.id = "voice-check";
        el.style.cssText = "position:fixed;z-index:100;top:0;left:0;right:0;background:#162f29;color:white;font:600 16px/24px system-ui;text-align:center;padding:13px 24px";
        document.body.append(el);
      }
      el.textContent = message;
    }, message);
    // Never forward free-form microphone input. Only the designated test query can reach the test server.
    const query = "Order something spicy under ₹300 in 30 minutes. No peanuts.";
    await page.route("**/api/chat", route => route.request().url() === session.origin + "/api/chat" &&
      route.request().postDataJSON().message === query
      ? route.continue() : route.abort());
    await info("Voice check · Click the microphone and allow access. Say “something spicy”. No need to press Send.");
    console.log("Ready for native speech input.");
    const matched = await page.waitForFunction(() => {
      const draft = document.querySelector("textarea");
      if (/\bspicy\b/i.test(draft?.value || "")) return true;
      if (draft?.value && !document.querySelector(".microphone.listening")) {
        document.getElementById("voice-check").textContent = "Try again · Click the microphone and say “something spicy”.";
      }
      return false;
    }, undefined, { timeout: 180000 }).then(() => true, () => false);
    if (!matched) {
      const issue = await page.evaluate(() => {
        const note = document.querySelector(".voice-note")?.textContent || "";
        return note.includes("denied") ? "Permission denied" : note.includes("hear") ? "Recognition error" : "No matching final transcript";
      }).catch(() => "Window closed");
      throw Error(issue);
    }
    console.log("PASS · Chrome recognition filled the composer with the target word.");
    await page.getByLabel("Message Genie").fill(query);
    await info("Speech recognized · Checking a fixed spicy meal request. Listen for the reply. Checkout will stop at preview.");
    await page.getByRole("button", { name: "Enable voice replies" }).click();
    await page.getByRole("button", { name: "Send message" }).click();
    await page.locator(".preview").first().waitFor({ timeout: 90000 });
    console.log("PASS · Real chat returned an order preview.");
    await page.waitForFunction(() => speechSynthesis.speaking, undefined, { timeout: 12000 });
    await page.waitForFunction(() => !speechSynthesis.speaking, undefined, { timeout: 60000 });
    console.log("PASS · Browser reported speech playback started and finished.");
    await info("Device check complete · No order was submitted. This test window will close automatically.");
    await page.waitForTimeout(4500);
  } finally { await browser.close(); }
});
