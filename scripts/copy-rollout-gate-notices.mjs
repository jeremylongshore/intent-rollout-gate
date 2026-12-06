import { copyFileSync } from "node:fs";

// esbuild embeds the decision package's code but leaves its notices on disk.
for (const file of ["NOTICE", "THIRD_PARTY_LICENSES.txt"]) {
  copyFileSync(
    new URL(
      `../node_modules/@intentsolutions/rollout-gate/${file}`,
      import.meta.url,
    ),
    new URL(`../dist/rollout-gate.${file}`, import.meta.url),
  );
}
