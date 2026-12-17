// Authentication failures name the check that refused the evidence
// (intent-rollout-gate#127). Every case still blocks; only the class differs.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { statement } from "./verification-statement";
const { inputs, outputs, setFailed } = vi.hoisted(() => ({
  inputs: new Map<string, string>(),
  outputs: new Map<string, string>(),
  setFailed: vi.fn(),
}));
vi.mock("@actions/core", () => ({
  getInput: (key: string) => inputs.get(key) ?? "",
  setOutput: (key: string, value: string) => outputs.set(key, value),
  setFailed,
  info: vi.fn(),
  warning: vi.fn(),
  summary: { addRaw: vi.fn().mockReturnThis(), write: vi.fn() },
}));
import { runVerified } from "../src/run";
import { signedFixture } from "./verification-private-fixture";

const PREFIX = "Evidence authentication or signed artifact format failed";
let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "failure-class-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set(
    "policy-json",
    JSON.stringify({ required_gates: ["synth-tool:ci:*"] }),
  );
  inputs.set("fail-on-block", "false");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Bundle = ReturnType<typeof signedFixture>["bundle"] & {
  dsseEnvelope: { payload: string; signatures: unknown[] };
  verificationMaterial: { publicKey?: { hint: string } };
};

function writeRows(rows: unknown[]) {
  writeFileSync(
    inputs.get("bundle-path")!,
    JSON.stringify({ format: "sigstore-dsse-rows/v1", rows }),
  );
}

function withPredicate(edit: (p: Record<string, unknown>) => void) {
  const s = statement() as ReturnType<typeof statement> &
    Record<string, unknown>;
  const predicate = { ...s.predicate } as Record<string, unknown>;
  edit(predicate);
  return { ...s, predicate };
}

async function expectClass(cls: string, row: number | null, leaked?: string) {
  expect(outputs.get("decision")).toBe("block");
  expect(outputs.get("verification-status")).toBe("failed");
  expect(outputs.get("verification-failure-class")).toBe(cls);
  const reasons = outputs.get("reasons") ?? "";
  const expected =
    row === null ? `${PREFIX} (${cls})` : `${PREFIX} (${cls} at row ${row})`;
  expect(reasons).toContain(expected);
  if (leaked) expect(reasons).not.toContain(leaked);
}

describe("verification failure class", () => {
  it("passes evidence without setting a class", async () => {
    const good = signedFixture();
    writeRows([good.bundle]);
    await runVerified(good.trust);
    expect(outputs.get("decision")).toBe("allow");
    expect(outputs.has("verification-failure-class")).toBe(false);
  });

  it("names signature-invalid, with the row, for a payload edited after signing", async () => {
    const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const good = signedFixture(statement(), keys);
    const tampered = structuredClone(
      signedFixture(statement(), keys).bundle,
    ) as Bundle;
    const s = statement();
    tampered.dsseEnvelope.payload = Buffer.from(
      JSON.stringify({
        ...s,
        predicate: { ...s.predicate, gate_reasons: ["edited"] },
      }),
    ).toString("base64");
    writeRows([good.bundle, tampered]);
    await runVerified(good.trust);
    await expectClass("signature-invalid", 1);
  });

  it("names signature-invalid for a different key that reuses the trusted hint", async () => {
    const trusted = signedFixture();
    const other = signedFixture(
      statement(),
      generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
    );
    writeRows([other.bundle]);
    await runVerified(trusted.trust);
    await expectClass("signature-invalid", 0);
  });

  it("names untrusted-signer when the key hint is not the enrolled one", async () => {
    const good = signedFixture();
    const bundle = structuredClone(good.bundle) as Bundle;
    bundle.verificationMaterial.publicKey = { hint: "someone-else" };
    writeRows([bundle]);
    await runVerified(good.trust);
    await expectClass("untrusted-signer", 0);
  });

  it("names signature-missing for an unsigned envelope", async () => {
    const good = signedFixture();
    const bundle = structuredClone(good.bundle) as Bundle;
    bundle.dsseEnvelope.signatures = [];
    writeRows([bundle]);
    await runVerified(good.trust);
    await expectClass("signature-missing", 0);
  });

  it("names subject-binding without leaking the internal detail", async () => {
    const fixture = signedFixture(
      withPredicate((p) => {
        p.input_hash = `sha256:${"c".repeat(64)}`;
      }),
    );
    writeRows([fixture.bundle]);
    await runVerified(fixture.trust);
    await expectClass(
      "subject-binding",
      0,
      "subject identity or digest mismatch",
    );
  });

  it("names statement-unsupported for a payload that is not an in-toto Statement", async () => {
    const fixture = signedFixture({
      ...statement(),
      _type: "https://example.invalid/Statement/v0",
    });
    writeRows([fixture.bundle]);
    await runVerified(fixture.trust);
    await expectClass("statement-unsupported", 0);
  });

  // A Statement of another predicate type, and a gate-result body with a value
  // this kernel does not know, are no longer verification failures: they are
  // kept, reported and not covered (tests/per-row-reader.test.ts).
  it("names predicate-invalid for a gate-result body the kernel rejects", async () => {
    const fixture = signedFixture(
      withPredicate((p) => {
        p.policy_ref = "not-a-sha256-prefixed-ref";
      }),
    );
    writeRows([fixture.bundle]);
    await runVerified(fixture.trust);
    await expectClass("predicate-invalid", 0);
  });

  it("names artifact-format, with no row, for a malformed container", async () => {
    const good = signedFixture();
    writeFileSync(
      inputs.get("bundle-path")!,
      JSON.stringify({ rows: [good.bundle] }),
    );
    await runVerified(good.trust);
    await expectClass("artifact-format", null);
  });
});
