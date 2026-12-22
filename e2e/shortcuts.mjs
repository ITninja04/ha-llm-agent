// Browser test of the "/" menu: it opens only at the start of a message, works by keyboard
// and by mouse, and holds the person's own requests, which can be added, changed and deleted.
// Usage: node shortcuts.mjs <ha-url> <tokens-json-file> [screenshot-dir]
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { composer } from "./composer.mjs";
import { pageErrors } from "./errors.mjs";

const [ha, tokenFile, shots = "/tmp"] = process.argv.slice(2);
const tokens = JSON.parse(readFileSync(tokenFile, "utf8"));
let page;
const fail = async (msg) => {
  console.error("FAIL (shortcuts):", msg);
  if (page) await page.screenshot({ path: `${shots}/llm-agent-shortcuts-failure.png` }).catch(() => {});
  process.exit(1);
};
process.on("unhandledRejection", (err) => fail(String(err)));
process.on("uncaughtException", (err) => fail(String(err)));

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = pageErrors();
await errors.watch(page);
await page.addInitScript((t) => localStorage.setItem("hassTokens", JSON.stringify(t)), tokens);
await page.goto(`${ha}/llm-agent`);
const panel = page.locator("llm-agent-panel");
const { box, fill } = composer(page, panel);
await box.waitFor({ timeout: 60000 });
await panel.getByRole("button", { name: "New chat" }).first().click();

const menu = panel.locator(".slash");
const option = (name) => menu.getByRole("option", { name });
/** Type as a person does: the menu follows key presses. */
const type = async (text) => {
  await fill("");
  await box.click();
  await page.keyboard.type(text);
};
/** What is drawn follows a key press a moment later, so wait for it instead of looking once. */
const until = async (is, msg) => {
  const end = Date.now() + 5000;
  while (!(await is())) {
    if (Date.now() > end) await fail(msg);
    await page.waitForTimeout(50);
  }
};
const offers = (n) => until(async () => (await menu.getByRole("option").count()) === n, `the menu does not come to ${n} entries`);
const holds = async (want) => {
  const text = (await box.innerText()).trim();
  if (text !== want) await fail(`the box holds ${JSON.stringify(text)} and not ${JSON.stringify(want)}`);
};

await type("/");
await option("Low batteries").waitFor({ timeout: 5000 });
await offers(6); // the five shortcuts and the way to one's own
const drawn = await menu.evaluate((el) => {
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return { background: s.backgroundColor, position: s.position, top: r.top, right: r.right };
});
if (drawn.position !== "absolute" || drawn.background === "rgba(0, 0, 0, 0)" || drawn.top < 0)
  await fail(`the menu is not drawn as a popup: ${JSON.stringify(drawn)}`);
await page.screenshot({ path: `${shots}/llm-agent-16-shortcuts.png` });
await page.keyboard.press("ArrowDown");
await until(
  async () => (await box.getAttribute("aria-activedescendant"))?.endsWith("-option-open"),
  "a screen reader is not told which one is chosen",
);
await page.keyboard.press("Enter");
await menu.waitFor({ state: "detached", timeout: 5000 });
await holds("Which doors, windows and covers are open?"); // in the box, not sent

// narrowed by typing, and picked with the mouse
await type("/unav");
await offers(1);
await option("Unavailable devices").click();
await holds("Which devices are unavailable, and since when?");

// Escape closes it and leaves the text
await type("/");
await option("Low batteries").waitFor({ timeout: 5000 });
await page.keyboard.press("Escape");
await menu.waitFor({ state: "detached", timeout: 5000 });
await holds("/");

// what is not a shortcut types normally
for (const text of ["/config/automations.yaml", "look in /", "url: http://x/", "a/on"]) {
  await type(text);
  await page.waitForTimeout(200); // time to open wrongly
  if (await menu.count()) await fail(`the menu is open for ${JSON.stringify(text)}`);
}
await type("/config");
await page.waitForTimeout(200);
if (await menu.count()) await fail("the menu is open with nothing to offer");
await page.keyboard.press("Enter");
await panel.locator(".msg.user", { hasText: "/config" }).waitFor({ timeout: 10000 });
await panel.locator("button.stop").waitFor({ state: "detached", timeout: 15000 });

// the person's own
await type("/your");
await offers(1);
await page.keyboard.press("Enter");
const view = panel.locator('[data-view="prompts"]');
await view.getByText("You have no prompts of your own yet.").waitFor({ timeout: 5000 });
await view.getByRole("button", { name: "Add" }).click();
await view.getByLabel("Name in the menu").fill("Night check");
await view.getByLabel("The request").fill("Is everything locked?");
await view.getByRole("button", { name: "Save" }).click();
await view.getByRole("button", { name: "Edit" }).click();
await view.getByLabel("The request").fill("Is everything locked and off?");
await view.getByRole("button", { name: "Save" }).click();
await view.locator(".row", { hasText: "locked and off" }).waitFor({ timeout: 5000 });
await page.setViewportSize({ width: 390, height: 844 });
await page.screenshot({ path: `${shots}/llm-agent-16b-prompts-phone.png` });
await page.reload();
await box.waitFor({ timeout: 60000 });
await type("/night");
await option("Night check").waitFor({ timeout: 10000 });
await offers(1);
const edge = await menu.evaluate((el) => el.getBoundingClientRect().right <= innerWidth);
if (!edge) await fail("the menu is wider than the phone's screen");
await page.screenshot({ path: `${shots}/llm-agent-16c-shortcuts-phone.png` });
await page.keyboard.press("Enter");
await holds("Is everything locked and off?");
await type("/your");
await offers(1);
await page.keyboard.press("Enter");
await view.getByRole("button", { name: "Delete" }).click();
await view.getByRole("button", { name: "Delete" }).click();
await view.getByText("You have no prompts of your own yet.").waitFor({ timeout: 5000 });
await view.getByRole("button", { name: "Close" }).click();
await box.waitFor({ timeout: 5000 });

const wrong = await errors.all();
if (wrong.length) await fail(`page errors:\n${wrong.join("\n")}`);
await browser.close();
console.log("E2E SHORTCUTS PASS");
