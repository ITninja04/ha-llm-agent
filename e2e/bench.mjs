// TEMPORARY, removed before merge: opening the panel with the released bundle (v0.12.1)
// against this one, both served by Home Assistant itself.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
const [ha, tokenFile, config] = process.argv.slice(2);
const tokens = JSON.parse(readFileSync(tokenFile, "utf8"));
const file = `${config}/custom_components/llm_agent/www/llm-agent-panel.js`;
const raw = "https://raw.githubusercontent.com/ITninja04/ha-llm-agent/v0.12.1/custom_components/llm_agent/www/llm-agent-panel.js";
const bodies = { old: Buffer.from(await (await fetch(raw)).arrayBuffer()), new: readFileSync(file) };
const gz = readFileSync(`${file}.gz`);
// the released version has no compressed copy
const put = (which) => {
  writeFileSync(file, bodies[which]);
  if (which === "new") writeFileSync(`${file}.gz`, gz);
  else rmSync(`${file}.gz`, { force: true });
};
process.on("exit", () => put("new"));
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const mid = (a) => Math.round([...a].sort((x, y) => x - y)[a.length >> 1]);
const nets = {
  "4G 9 Mbit 60 ms": { latency: 60, downloadThroughput: (9e6 / 8) | 0, uploadThroughput: (3e6 / 8) | 0 },
  "wifi 40 Mbit 10 ms": { latency: 10, downloadThroughput: (40e6 / 8) | 0, uploadThroughput: (15e6 / 8) | 0 },
};
for (const [net, limits] of Object.entries(nets)) {
  const out = { old: { cold: [], warm: [] }, new: { cold: [], warm: [] } };
  let sent = {};
  // old and new in turn, so a slow moment of the machine hits both
  for (let i = 0; i < (net.startsWith("4G") ? 5 : 3); i++)
    for (const which of ["old", "new"]) {
      put(which);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      const id = {};
      cdp.on("Network.responseReceived", (e) => {
        if (e.response.url.includes("llm-agent-panel.js")) id[e.requestId] = e.response.headers["Content-Encoding"] ?? e.response.headers["content-encoding"] ?? "none";
      });
      cdp.on("Network.loadingFinished", (e) => {
        if (id[e.requestId] && e.encodedDataLength > 1000) sent[which] = `${e.encodedDataLength} bytes sent, encoding ${id[e.requestId]}`;
      });
      await page.addInitScript((t) => localStorage.setItem("hassTokens", JSON.stringify(t)), tokens);
      // Home Assistant's own files are cached first: only the panel is cold
      await page.goto(`${ha}/profile`);
      await page.locator("ha-panel-profile").waitFor({ state: "attached", timeout: 60000 });
      await page.waitForTimeout(500);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await cdp.send("Network.emulateNetworkConditions", { offline: false, ...limits });
      const box = page.locator("llm-agent-panel .composer .box");
      const open = () =>
        page.evaluate(async () => {
          const t = performance.now();
          history.pushState(null, "", "/llm-agent");
          window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
          const main = document.querySelector("home-assistant").shadowRoot.querySelector("home-assistant-main").shadowRoot;
          while (!main.querySelector("llm-agent-panel")?.shadowRoot?.querySelector(".composer .box"))
            await new Promise((r) => requestAnimationFrame(r));
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
          return performance.now() - t;
        });
      out[which].cold.push(await open());
      await box.waitFor();
      // warm: a new page load, the bundle in the browser's cache
      await page.goto(`${ha}/profile`);
      await page.locator("ha-panel-profile").waitFor({ state: "attached", timeout: 60000 });
      await page.waitForTimeout(700);
      out[which].warm.push(await open());
      await context.close();
    }
  for (const which of ["old", "new"])
    console.log(`BENCH ${net}, CPU 4x, ${which}: gz ${gzipSync(bodies[which]).length}, ${sent[which]}; cold ${mid(out[which].cold)} ms, warm ${mid(out[which].warm)} ms (cold runs ${out[which].cold.map(Math.round)}; warm runs ${out[which].warm.map(Math.round)})`);
}
await browser.close();
