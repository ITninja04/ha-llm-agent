import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/** Tailwind gives its internal variables (--tw-shadow, --tw-translate-x) their starting
 * values with @property, and browsers ignore @property inside a shadow root, which is
 * where the panel lives: every shadow, ring and transform would be dropped. Tailwind also
 * ships plain declarations of the same values, but behind an @supports test for old
 * browsers. This takes the test away, so they always apply. It fails the build when it
 * finds nothing to change, because the damage would otherwise only show on screen. */
function shadowRootProperties(): Plugin {
  const test = /@layer properties\{@supports [^{]*\{((?:[^{}]*\{[^{}]*\})+)\}\}/g;
  return {
    name: "shadow-root-properties",
    enforce: "post",
    generateBundle(_, bundle) {
      let changed = 0;
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk") continue;
        file.code = file.code.replace(test, (_all, rules: string) => {
          changed++;
          return `@layer properties{${rules}}`;
        });
      }
      if (changed !== 1) this.error(`expected one @layer properties fallback in the CSS, found ${changed}`);
    },
  };
}

/** Home Assistant does not compress an integration's files, but it sends a .gz lying next
 * to one to every browser that accepts it. Measured 2026-12-22 in e2e: without it the
 * panel is 1077 kB on the wire, over a second more on 4G than the version before React.
 * An existing copy with the same content is left alone, because zlib versions compress
 * the same bytes differently and CI compares the committed files with a fresh build. */
function compressedCopy(): Plugin {
  return {
    name: "compressed-copy",
    writeBundle(options, bundle) {
      for (const name of Object.keys(bundle)) {
        const file = join(options.dir!, name);
        const code = readFileSync(file);
        if (existsSync(`${file}.gz`) && gunzipSync(readFileSync(`${file}.gz`)).equals(code)) continue;
        writeFileSync(`${file}.gz`, gzipSync(code, { level: 9 }));
      }
    },
  };
}

// One self-contained ES module, served by the integration from www/.
export default defineConfig({
  plugins: [tailwindcss(), shadowRootProperties(), compressedCopy()],
  // Lib mode leaves this for the consumer to fill in, and here the consumer is a browser.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "../custom_components/llm_agent/www",
    emptyOutDir: false, // www/i18n holds the translations
    target: "es2022",
    sourcemap: false,
    // Vite's own minify option leaves whitespace alone in lib mode with es output, but
    // the bundler's output minifier does not: measured 2026-11-20 it took the panel from
    // 111765 to 102648 bytes gzipped.
    rolldownOptions: {
      output: { minify: true },
      // Base UI marks its files "use client" for server rendering, which this has none of;
      // a warning for each would bury a real one.
      onLog(level, log, handler) {
        if (log.code !== "MODULE_LEVEL_DIRECTIVE") handler(level, log);
      },
    },
    lib: {
      entry: "src/panel.tsx",
      formats: ["es"],
      fileName: () => "llm-agent-panel.js",
    },
  },
});
