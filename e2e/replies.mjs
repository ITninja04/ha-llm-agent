// Browser test of what is offered under a reply: Retry, with this chat's model or another one
// for that retry only, a warning when the reply changed something, and links to the pages it
// read.
// Usage: node replies.mjs <ha-url> <tokens-json-file> [screenshot-dir]
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { composer } from "./composer.mjs";
import { pageErrors } from "./errors.mjs";

const [ha, tokenFile, shots = "/tmp"] = process.argv.slice(2);
const tokens = JSON.parse(readFileSync(tokenFile, "utf8"));
let page;
const fail = async (msg) => {
  console.error("FAIL (replies):", msg);
  if (page) await page.screenshot({ path: `${shots}/llm-agent-replies-failure.png` }).catch(() => {});
  process.exit(1);
};
process.on("unhandledRejection", (err) => fail(String(err)));
process.on("uncaughtException", (err) => fail(String(err)));

async function api(method, path, body) {
  const r = await fetch(`${ha}${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
}

/** Go through the integration's options: the menu's choice, then one form after another. */
async function options(choice, ...forms) {
  const entry = (await api("GET", "/api/config/config_entries/entry")).find((e) => e.domain === "llm_agent");
  const path = "/api/config/config_entries/options/flow";
  let flow = await api("POST", path, { handler: entry.entry_id });
  for (const form of [{ next_step_id: choice }, ...forms]) flow = await api("POST", `${path}/${flow.flow_id}`, form);
  if (flow.type !== "create_entry") throw new Error(`options ${choice}: ${JSON.stringify(flow)}`);
}

// The pages to read are on the stub, which has a private address.
await options("settings", { web: { web_allow_lan: true } });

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

const retry = panel.getByRole("button", { name: "Retry" });
const menu = panel.locator(".retry");
const same = menu.getByRole("button", { name: "This chat's model" });
const search = menu.getByRole("combobox", { name: "Model" });
const say = async (text, answer) => {
  await fill(text);
  await box.press("Enter");
  await panel.locator(".row.reply", { hasText: answer }).waitFor({ timeout: 15000 });
  await retry.waitFor({ timeout: 15000 });
};
const answered = async (text) => {
  await panel.locator(".row.reply", { hasText: text }).waitFor({ timeout: 15000 });
  await panel.locator("button.stop").waitFor({ state: "detached", timeout: 15000 });
};

await say("which model", "I am stub-model.");
if ((await retry.count()) !== 1) await fail("Retry is not in exactly one place");
if (!(await panel.locator(".row.reply").last().getByRole("button", { name: "Retry" }).count())) await fail("Retry is not under the reply");

// by keyboard: opens on the first choice, Escape closes it and gives the focus back
await retry.focus();
await page.keyboard.press("Enter");
await same.waitFor({ timeout: 5000 });
if (await menu.locator(".changed").count()) await fail("warned about a reply that changed nothing");
const focused = () => panel.evaluate((el) => el.shadowRoot.activeElement?.textContent || el.shadowRoot.activeElement?.ariaLabel);
await page.waitForTimeout(300);
if (!(await focused())?.includes("This chat's model")) await fail(`the focus is not in the menu but on ${await focused()}`);
const drawn = await menu.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { background: getComputedStyle(el).backgroundColor, top: r.top, bottom: r.bottom, height: innerHeight };
});
if (drawn.background === "rgba(0, 0, 0, 0)" || drawn.top < 0 || drawn.bottom > drawn.height)
  await fail(`the menu is not drawn on the screen: ${JSON.stringify(drawn)}`);
await page.screenshot({ path: `${shots}/llm-agent-17-retry-menu.png` });
await page.keyboard.press("Escape");
await menu.waitFor({ state: "detached", timeout: 5000 });
if ((await focused()) !== "Retry") await fail(`Escape left the focus on ${await focused()}`);

// another model, for this retry only
await retry.click();
await search.fill("other-model");
await search.press("Enter");
await answered("I am other-model.");
if (await panel.locator(".row.reply", { hasText: "I am stub-model." }).count()) await fail("the retry kept the old reply");
if ((await panel.locator("input.model").inputValue()) !== "stub-model") await fail("the retry changed the chat's model");
await say("which model now", "I am stub-model.");

// one from the list, with the mouse
await retry.click();
await search.click();
await menu.getByRole("option", { name: "stub-model" }).click();
await menu.waitFor({ state: "detached", timeout: 5000 });
await answered("I am stub-model.");

// a reply that changed something says so, also after a reload
await panel.getByRole("button", { name: "New chat" }).first().click();
await fill("switch on");
await box.press("Enter");
const allow = panel.getByRole("button", { name: "Approve" });
await Promise.race([allow.waitFor({ timeout: 15000 }), retry.waitFor({ timeout: 15000 })]);
if (await allow.count()) await allow.click();
await answered("Done, the test switch is on.");
await page.reload();
await box.waitFor({ timeout: 60000 });
await panel.locator(".row.reply", { hasText: "Done, the test switch is on." }).waitFor({ timeout: 15000 });
await page.setViewportSize({ width: 390, height: 844 });
await retry.click();
await menu.locator(".changed").waitFor({ timeout: 5000 });
const wide = await menu.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight;
});
if (wide) await fail("the menu does not fit on a phone");
await page.waitForTimeout(300);
await page.screenshot({ path: `${shots}/llm-agent-17b-retry-changed-phone.png` });
await page.keyboard.press("Escape");

// the pages it read are links under the answer, each once, with the site always named
await page.setViewportSize({ width: 1280, height: 800 });
await panel.getByRole("button", { name: "New chat" }).first().click();
await say("read pages", "I read the pages.");
const links = panel.locator(".sources a");
const more = panel.locator(".sources").getByRole("button", { name: "2 more" });
const checkLinks = async () => {
  await more.waitFor({ timeout: 15000 });
  if ((await links.count()) !== 4) await fail(`${await links.count()} links before opening the rest`);
  const got = await links.evaluateAll((all) =>
    all.slice(0, 3).map((a) => ({ path: new URL(a.href).pathname, host: a.lastChild.textContent, text: a.textContent, rel: a.rel, target: a.target, inside: a.querySelectorAll("b").length })),
  );
  for (const [i, a] of got.entries())
    if (a.path !== `/page/${i}` || !a.host.startsWith("stub:") || a.rel !== "noopener noreferrer" || a.target !== "_blank" || a.inside)
      await fail(`link ${i} is wrong: ${JSON.stringify(a)}`);
  if (!got[0].text.includes("Lamp manual <b>x</b>")) await fail(`the title is not shown as it is: ${got[0].text}`);
};
await checkLinks();
await page.screenshot({ path: `${shots}/llm-agent-18-pages-read.png` });
await page.reload();
await box.waitFor({ timeout: 60000 });
await checkLinks();
await more.click();
if ((await links.count()) !== 6) await fail(`${await links.count()} links for six pages, one of them read twice`);
await page.setViewportSize({ width: 390, height: 844 });
if (await links.evaluateAll((all) => all.some((a) => a.getBoundingClientRect().right > innerWidth))) await fail("a link is wider than the phone");
await page.screenshot({ path: `${shots}/llm-agent-18b-pages-read-phone.png` });

const wrong = await errors.all();
if (wrong.length) await fail(`page errors:\n${wrong.join("\n")}`);
await browser.close();
console.log("E2E REPLIES PASS");
