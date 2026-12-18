import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

// The Lumina version, from the root package.json, shown next to the logo and in Help.
const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version as string;

// Writes a .br and a .gz copy next to each script, stylesheet and SVG, so the server sends about a third of the bytes
// without compressing on every request (@fastify/static's preCompressed picks the one the browser accepts).
function precompress() {
  return {
    name: "lumina-precompress",
    apply: "build" as const,
    closeBundle() {
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const f = join(dir, name);
          if (statSync(f).isDirectory()) { walk(f); continue; }
          if (!/\.(js|css|svg)$/.test(name) || statSync(f).size < 1024) continue;
          const body = readFileSync(f);
          writeFileSync(`${f}.br`, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
          writeFileSync(`${f}.gz`, gzipSync(body, { level: 9 }));
        }
      };
      walk(new URL("./dist", import.meta.url).pathname);
    },
  };
}

export default defineConfig({
  plugins: [react(), precompress()],
  define: { __LUMINA_VERSION__: JSON.stringify(version) },
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": "http://localhost:3000",
      "/socket.io": { target: "http://localhost:3000", ws: true },
    },
  },
});
