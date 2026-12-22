import { defineConfig } from "tsup";

// @execpod/sdk is a regular dependency (published alongside); nothing private is bundled or referenced.
export default defineConfig({
  entry: ["src/index.ts", "src/lib.ts"],
  format: ["esm"],
  target: "node20",
  dts: { entry: "src/lib.ts" },
  // Shebang only matters for the bin; harmless on lib.js.
  banner: { js: "#!/usr/bin/env node" },
  clean: true,
  sourcemap: true,
});
