import { defineConfig } from "tsup";

// @execpod/shared is a private workspace package: bundle it (code and types) into the published SDK.
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  tsconfig: "tsconfig.build.json",
  dts: { resolve: ["@execpod/shared"] },
  noExternal: ["@execpod/shared"],
  clean: true,
  sourcemap: true,
});
