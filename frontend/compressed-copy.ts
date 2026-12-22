import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Plugin } from "vite";

/** Home Assistant does not compress an integration's files, but it sends a .gz lying next
 * to one to every browser that accepts it. Measured 2026-12-22 in e2e: without it the
 * panel is 1077 kB on the wire, over a second more on 4G than the version before React.
 * A copy that no longer matches would keep serving the old panel, so it is written in the
 * same step as the file. One that still unpacks to the file is left alone: zlib builds
 * compress the same bytes differently, and CI compares the committed files with a build. */
export function compressedCopy(): Plugin {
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
