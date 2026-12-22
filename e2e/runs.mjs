// Browser test of how a long run of tool calls folds, in a chat like a real one: the Manager
// leaves a note every few calls and steps in once, some calls fail, and some go to an MCP
// server. Usage: node runs.mjs <ha-url> <tokens-json-file> <stub-url> [screenshot-dir]
//
// 0.14.0 was tested only on plain calls. In a real chat each Manager note ended the run, so
// 47 calls became about ten rows. What is counted here is therefore rows, not calls.
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { composer } from "./composer.mjs";
import { pageErrors } from "./errors.mjs";

const [ha, tokenFile, stub, shots = "/tmp"] = process.argv.slice(2);
const tokens = JSON.parse(readFileSync(tokenFile, "utf8"));
let page;
const fail = async (msg) => {
  console.error("FAIL (runs):", msg);
  if (page) await page.screenshot({ path: `${shots}/llm-agent-runs-failure.png` }).catch(() => {});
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

// The Manager goes through an OpenRouter provider; this one is the stub under that type.
await options(
  "add_provider",
  { type: "openrouter" },
  { name: "Router", api_key: "sk-stub", base_url: stub, default_model: "stub-model" },
);
await options("settings", { manager: { manager: true, manager_every: 2 } });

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
await fill("managed run please");
await box.press("Enter");
await panel.getByText("The managed run is done.").waitFor({ timeout: 60000 });
await panel.locator("button.stop").waitFor({ state: "detached", timeout: 15000 });

/** Everything between the question and the end of the reply, one word per row, and what is
 * inside each run: t for a call, n for a note. */
const drawn = () =>
  panel.locator(".messages").evaluate((list) => {
    const rows = [...list.querySelectorAll(".tool-run, .tool, .notice, .msg.assistant")].filter(
      (el) => !el.parentElement.closest(".tool-run"),
    );
    return rows
      .map((el) => {
        if (el.matches(".notice")) return `note(${el.querySelector("summary")?.textContent ?? el.textContent})`;
        if (!el.matches(".tool-run")) return el.matches(".tool") ? "tool" : "text";
        const steps = [...el.querySelectorAll(".tool, .step-note")];
        return `run(${steps.map((s) => (s.matches(".tool") ? "t" : "n")).join("")})`;
      })
      .join(" ");
  });
const expected =
  "run(ttnttnttttn) note(Manager after 6 tool calls: stuck, steered) text run(ttn) text";

async function check(when) {
  const rows = await drawn();
  if (rows !== expected) await fail(`${when}, the rows are\n  ${rows}\nand not\n  ${expected}`);
  const run = panel.locator(".tool-run").first();
  const title = await run.locator("> summary").innerText();
  if (!title.includes("8 steps") || !title.includes("3 failed")) await fail(`${when}, the run's title is ${JSON.stringify(title)}`);
  if (title.includes("01MA8") || title.split("context7 read-code").length !== 2 || !title.includes("context7 find-docs"))
    await fail(`${when}, the MCP tools in the title are not named once and without the id: ${JSON.stringify(title)}`);
  if (await panel.getByText("not stuck").first().isVisible()) await fail(`${when}, a note that all is well shows outside the run`);
}
await check("right after the reply");
await page.screenshot({ path: `${shots}/llm-agent-14-managed-run.png` });

// the same from what the server kept
await page.reload();
await panel.getByText("The managed run is done.").waitFor({ timeout: 60000 });
await check("after a reload");

const run = panel.locator(".tool-run").first();
await run.locator("> summary").click();
if (!(await run.getByText("Manager after 2 tool calls: not stuck").isVisible())) await fail("the opened run does not show its notes");
const card = run.locator(".tool", { hasText: "read-code" }).first();
await card.locator("summary").first().click();
if (!(await card.locator(".full-name").innerText()).includes("mcp_01MA8RBE7F4M6YFJX70F7SFJRH_context7_read-code"))
  await fail("the opened card does not show the tool's full name");
await page.screenshot({ path: `${shots}/llm-agent-14b-managed-run-open.png` });

const wrong = await errors.all();
if (wrong.length) await fail(`page errors:\n${wrong.join("\n")}`);
await browser.close();
console.log("E2E RUNS PASS");
