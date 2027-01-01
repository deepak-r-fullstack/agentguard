import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const port = process.env.LOCAL_BROWSER_PORT || "4181";
const url = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["--import", "tsx", "checks/serve-demo.ts"], {
  env: {
    ...process.env,
    NODE_ENV: "test",
    DEMO_MODE: "true",
    JWT_SECRET: "browser-test-secret-only",
    // A local MongoDB (for example mongodb://127.0.0.1:27017) when the in-memory one cannot be downloaded. Each run uses its own database and drops it.
    TEST_MONGO_URI: process.env.TEST_MONGO_URI || "",
    AGENTREPLAY_API_KEY: "",
    GITHUB_SANDBOX_TOKEN: "",
    LOCAL_BROWSER_PORT: port
  },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverOutput = "";
child.stdout.on("data", (data) => (serverOutput += data));
child.stderr.on("data", (data) => (serverOutput += data));
let browser;
try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      ready = (await fetch(url + "/api/health")).ok;
    } catch {}
    if (ready) break;
    if (child.exitCode !== null) throw new Error(serverOutput);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, "Local server must start");
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  for (const [name, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      // The browser also logs a refused request (403), and a paused agent is refused on purpose below.
      if (message.type() === "error" && !message.text().includes("status of 403")) errors.push(message.text());
    });
    const dir = "checks/screenshots/" + name;
    await mkdir(dir, { recursive: true });
    await page.goto(url + "/walkthrough");
    // The landing page (shown while signed out): the promise, the demo accounts and no sideways scrolling.
    await page.getByRole("heading", { level: 1, name: /Let AI agents work/ }).waitFor();
    await page.getByRole("button", { name: /Karan Shah, Manager/ }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Landing page: no sideways overflow");
    // On a computer the demo accounts sit beside the story, in the first screen; on a phone they fit the width.
    const demoBox = await page.getByRole("button", { name: /Karan Shah, Manager/ }).boundingBox();
    if (name === "desktop") assert.ok(demoBox.x > viewport.width / 2 && demoBox.y + demoBox.height <= viewport.height, "Landing page: demo accounts in view");
    else assert.ok(demoBox.x >= 0 && demoBox.x + demoBox.width <= viewport.width, "Landing page: demo accounts fit a phone");
    await page.screenshot({ path: dir + "/landing.png" });
    await page.screenshot({ path: dir + "/landing-full.png", fullPage: true });
    await page.getByRole("button", { name: /Karan Shah, Manager/ }).click();
    await page.getByRole("heading", { name: "Approve it. Inspect it. Undo it." }).waitFor();
    await page.getByRole("button", { name: "Prepare my booking" }).click();
    await page.getByTestId("booking-code").waitFor();
    const code = await page.getByTestId("booking-code").textContent();
    assert.ok(code.startsWith("DEMO-"));
    await page.getByTestId("booking-status").filter({ hasText: "confirmed" }).waitFor();
    await page.screenshot({ path: dir + "/prepared.png", fullPage: true });
    await page.getByRole("button", { name: "Request cancellation" }).click();
    await page.getByRole("button", { name: "Approve cancellation" }).waitFor();
    assert.equal(await page.getByTestId("booking-status").textContent(), "confirmed");
    await page.screenshot({ path: dir + "/waiting.png", fullPage: true });
    await page.getByRole("button", { name: "Approve cancellation" }).click();
    await page.getByRole("button", { name: "Undo cancellation" }).waitFor();
    await page.getByTestId("booking-status").filter({ hasText: "cancelled" }).waitFor();
    await page.getByTestId("booking-refund").filter({ hasText: "₹7,500" }).waitFor();
    await page.screenshot({ path: dir + "/cancelled.png", fullPage: true });
    await page.getByRole("button", { name: "Undo cancellation" }).click();
    await page.getByRole("status").filter({ hasText: "Restored." }).waitFor();
    assert.equal(await page.getByTestId("booking-status").textContent(), "confirmed");
    assert.equal(await page.getByTestId("booking-refund").textContent(), "₹0");
    await page.screenshot({ path: dir + "/restored.png", fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "No sideways overflow");
    await page.getByRole("link", { name: /Inspect full action history/ }).click();
    await page.getByRole("dialog", { name: "Action details" }).waitFor();
    await page.getByText("Undid:", { exact: false }).waitFor();
    await page.screenshot({ path: dir + "/history.png", fullPage: true });
    await page.reload();
    await page.getByRole("dialog", { name: "Action details" }).waitFor();
    const noOverflow = async (where) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), where + ": no sideways overflow");

    // A plan: three steps, one approval. Then a plan that fails halfway and is put back by itself.
    await page.goto(url + "/playground");
    await page.getByRole("button", { name: "Run: Send a plan: three steps, one approval" }).click();
    await page.getByText("Nothing has run yet.").waitFor();
    await page.getByRole("button", { name: "Run: Send a plan that goes wrong halfway" }).click();
    await page.getByText("Stopped and put back").waitFor();
    await page.getByText(/Step 3 did not work: Booking BK-1007 is already cancelled/).waitFor();
    await noOverflow("Try an agent");
    await page.getByText("Stopped and put back").scrollIntoViewIfNeeded();
    await page.screenshot({ path: dir + "/plan-put-back.png" });
    await page.goto(url + "/approvals");
    await page.getByRole("button", { name: "Approve all 3 steps" }).waitFor();
    await noOverflow("Approvals");
    await page.screenshot({ path: dir + "/plan-waiting.png", fullPage: true });
    await page.getByRole("button", { name: "Approve all 3 steps" }).click();
    await page.getByText("Nothing is waiting for you.").waitFor();
    await page.goto(url + "/activity");
    await page.getByRole("button", { name: /Open details: Move booking BK-1003/ }).click();
    await page.getByRole("button", { name: "Undo the whole plan" }).waitFor();
    await page.screenshot({ path: dir + "/plan-done.png" });
    await page.getByRole("button", { name: "Undo the whole plan" }).click();
    await page.getByRole("button", { name: "Yes, undo the plan" }).click();
    await page.getByRole("dialog", { name: "Action details" }).getByText("Undone", { exact: true }).first().waitFor();

    // The safety stop: five refused requests in a row, and the agent is paused. An admin can see why.
    await page.goto(url + "/playground");
    for (let i = 1; i <= 5; i++) {
      await page.getByRole("button", { name: "Run: Give a 40% discount" }).click();
      await page.getByText("Blocked by a rule").nth(i - 1).waitFor();
    }
    await page.getByRole("button", { name: "Run: Cancel a small booking" }).click();
    await page.getByText(/was paused by the safety stop/).waitFor();
    if (name === "phone") await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("button", { name: /Sign out/ }).first().click();
    await page.getByRole("button", { name: /Meera Nair, Admin/ }).click();
    await page.getByRole("button", { name: /Meera Nair, Admin/ }).waitFor({ state: "detached" });
    await page.goto(url + "/agents");
    await page.getByText(/Paused by Safety stop/).waitFor();
    await noOverflow("Agents");
    await page.screenshot({ path: dir + "/safety-stop.png" });
    await page.getByRole("button", { name: "Resume Playground Agent" }).click();
    await page.getByRole("button", { name: "Pause Playground Agent" }).waitFor();
    await page.goto(url + "/rules");
    await page.getByRole("checkbox", { name: "Use the safety stop" }).waitFor();
    await noOverflow("Rules");
    await page.screenshot({ path: dir + "/safety-stop-setting.png" });

    assert.deepEqual(errors, [], "No browser errors");
    console.log(name + ": booking, approval, cancellation, undo, history, deep-link refresh, plans and the safety stop passed");
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve();
    else {
      child.once("exit", resolve);
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5000).unref();
    }
  });
}
