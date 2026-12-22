// What went wrong in a page, readable from the CI log alone. Playwright hands over a rejected
// plain object, which is how Home Assistant's connection reports a lost request, as the one
// word "Object". So the page itself says what was in it, and Chromium says where it was
// rejected. That place is where the connection gave up, not where the request was made.

/** Collects the errors of every page given to `watch`. Call `watch` before the page loads. */
export function pageErrors() {
  const found = [];
  const reading = [];
  const read = (text) => reading.push(text.then((t) => found.push(t)));

  const watch = async (page, label = "") => {
    page.on("pageerror", (e) => found.push(label + withStack(e)));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const from = m.location().url;
      const parts = Promise.all(m.args().map((a) => a.evaluate(inPage)));
      read(
        parts
          .then((p) => p.join(" ") || m.text(), () => m.text()) // the page may be gone by now
          .then((t) => `${label}${t}${from ? ` (logged by ${from})` : ""}`),
      );
    });
    await page.addInitScript(() =>
      addEventListener("unhandledrejection", ({ reason }) => {
        if (reason instanceof Error) return; // arrives whole as a page error
        let what = String(reason);
        try {
          what = JSON.stringify(reason) ?? what;
        } catch {
          // a cycle: its name has to do
        }
        console.error(`unhandled rejection: ${what}`);
      }),
    );
    if (page.context().browser()?.browserType().name() !== "chromium") return;
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: d }) => {
      if (d.exception?.subtype === "error") return;
      const frames = d.stackTrace?.callFrames ?? [];
      const at = frames.slice(0, 10).map((f) => `    at ${f.functionName || "?"} ${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1}`);
      found.push(`${label}${d.text}, thrown\n${at.join("\n") || "    at an unknown place"}`);
    });
    await cdp.send("Runtime.enable");
  };

  /** Everything collected so far, once the page has been asked about all of it. */
  const all = async () => {
    await Promise.allSettled(reading);
    return found;
  };
  return { watch, all };
}

/** WebKit's stack does not repeat the message, Chromium's does. */
function withStack(e) {
  const stack = e.stack ?? "";
  return stack.includes(e.message) && stack ? stack : `${e}\n${stack}`.trim();
}

/** Runs in the page: an error with its stack, an object as its content. */
function inPage(v) {
  if (v instanceof Error) return v.stack?.includes(v.message) ? v.stack : `${v}\n${v.stack}`;
  if (typeof v !== "object" || v === null) return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
