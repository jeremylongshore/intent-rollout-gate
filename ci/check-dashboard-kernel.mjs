// The emitter and assembler live in ci/, so imports here resolve from the same package.
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const manifestPath = new URL(
  "./node_modules/@intentsolutions/core/package.json",
  import.meta.url,
);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
assert.equal(
  manifest.version,
  "0.10.0",
  "Dashboard release evidence requires kernel 0.10.0",
);
const coreRoot = new URL("./", manifestPath);
const expected = new URL(
  manifest.exports["."].import ?? manifest.exports["."],
  coreRoot,
);
assert.equal(
  realpathSync(fileURLToPath(import.meta.resolve("@intentsolutions/core"))),
  realpathSync(fileURLToPath(expected)),
  "Release evidence must use the isolated Dashboard kernel",
);
