import type { RowTrustPolicy } from "../src/verification/verify-row";
import { SKILL_REFINER_PASS_V1_URI } from "@intentsolutions/core";
import { statement } from "./verification-statement";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@intentsolutions/rollout-gate", async (original) => {
  const actual =
    await original<typeof import("@intentsolutions/rollout-gate")>();
  return {
    ...actual,
    decide: vi.fn(actual.decide),
    decideAuthenticated: vi.fn(actual.decideAuthenticated),
  };
});
import { decide, decideAuthenticated } from "@intentsolutions/rollout-gate";
import { run, runEnforcingAction, runVerified } from "../src/run";
import { bundleToJSON } from "@sigstore/bundle";
import { loggedFixture } from "./verification-log-fixture";
import { signedFixture } from "./verification-private-fixture";
let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "synthetic-verifier-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set(
    "policy-json",
    JSON.stringify({ required_gates: ["synth-tool:ci:*"] }),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function writeRows(rows: unknown[]) {
  writeFileSync(
    inputs.get("bundle-path")!,
    JSON.stringify({ format: "sigstore-dsse-rows/v1", rows }),
  );
}
describe("strict execution seam preserves existing policy exit semantics", () => {
  it.each([{}, { "fail-on-block": "false" }, { "dry-run": "true" }])(
    "never delegates invalid evidence with exit configuration %j",
    async (knobs) => {
      for (const [key, value] of Object.entries(knobs)) inputs.set(key, value!);
      const fixture = signedFixture();
      writeRows([fixture.bundle, {}]);
      await runVerified(fixture.trust);
      expect(decideAuthenticated).not.toHaveBeenCalled();
      expect(outputs.get("decision")).toBe("block");
      expect(outputs.get("verification-status")).toBe("failed");
      expect(outputs.get("verification-transparency")).toBe("not-verified");
      if (Object.keys(knobs).length === 0)
        expect(setFailed).toHaveBeenCalledOnce();
      else expect(setFailed).not.toHaveBeenCalled();
    },
  );
  it("never falls back to legacy parsing when a JavaScript caller omits trust", async () => {
    writeFileSync(inputs.get("bundle-path")!, JSON.stringify([statement()]));
    await runVerified(undefined as unknown as RowTrustPolicy);
    expect(decideAuthenticated).not.toHaveBeenCalled();
    expect(outputs.get("decision")).toBe("block");
    expect(outputs.get("verification-status")).toBe("failed");
    expect(outputs.get("verification-transparency")).toBe("not-verified");
  });
  it.each([
    { policy: {}, metadata: {}, expected: "allow" },
    { policy: {}, metadata: { provider: "stub" }, expected: "block" },
    {
      policy: { descriptive_metadata_gates: [statement().predicate.gate_id] },
      metadata: {},
      expected: "allow",
    },
    {
      policy: { descriptive_metadata_gates: [statement().predicate.gate_id] },
      metadata: { provider: "stub", ground_truth: false },
      expected: "allow",
    },
    { policy: {}, metadata: { ground_truth: false }, expected: "block" },
    {
      policy: { forbid_providers: [], require_ground_truth: false },
      metadata: { provider: "stub", ground_truth: false },
      expected: "allow",
    },
  ])(
    "uses the release owner's policy for signed receipts: %j",
    async ({ policy, metadata, expected }) => {
      const row = statement();
      const fixture = signedFixture({
        ...row,
        predicate: { ...row.predicate, metadata },
      });
      writeRows([fixture.bundle]);
      inputs.set(
        "policy-json",
        JSON.stringify({
          required_gates: [row.predicate.gate_id],
          ...policy,
        }),
      );
      inputs.set(
        "verification-policy-json",
        JSON.stringify({
          kind: "key",
          keyHint: "synthetic-key",
          status: "active",
          requireInclusion: false,
          publicKeyPem: fixture.keys.publicKey
            .export({ type: "spki", format: "pem" })
            .toString(),
          notBefore: "2020-01-01T00:00:00Z",
          notAfter: "2099-01-01T00:00:00Z",
        }),
      );
      await runEnforcingAction();
      expect(outputs.get("decision")).toBe(expected);
      expect(outputs.get("verification-status")).toBe("verified");
      expect(decideAuthenticated).toHaveBeenCalledOnce();
    },
  );
  it("confines the v1.0.0 bundle-wide opt-out with the documented exact policy", async () => {
    const required = ["bench:ci:build", "bench:ci:test"];
    const row = statement();
    const signer = signedFixture();
    const receipts = [...required, "bench:ci:extra"].map(
      (id) =>
        signedFixture(
          {
            ...row,
            subject: [{ ...row.subject[0], name: id }],
            predicate: {
              ...row.predicate,
              gate_id: id,
              metadata: { provider: "stub", ground_truth: false },
            },
          },
          signer.keys,
        ).bundle,
    );
    inputs.set(
      "policy-json",
      JSON.stringify({
        required_gates: required,
        allow_unknown_gates: false,
        forbid_decisions: ["fail", "error"],
        forbid_providers: [],
        require_ground_truth: false,
      }),
    );
    writeRows(receipts.slice(0, 2));
    await runVerified(signer.trust);
    expect(outputs.get("decision")).toBe("allow");
    writeRows(receipts);
    await runVerified(signer.trust);
    expect(outputs.get("decision")).toBe("block");
    expect(outputs.get("reasons")).toContain("bench:ci:extra");
    expect(decideAuthenticated).toHaveBeenCalledTimes(2);
  });
  it("applies the enrolled policy only to rows signed by the selected key", async () => {
    const row = statement();
    const receipt = {
      ...row,
      predicate: {
        ...row.predicate,
        metadata: { provider: "stub", ground_truth: false },
      },
    };
    const authorized = signedFixture(receipt);
    const other = signedFixture(receipt);
    inputs.set(
      "policy-json",
      JSON.stringify({
        required_gates: [row.predicate.gate_id],
        descriptive_metadata_gates: [row.predicate.gate_id],
      }),
    );

    writeRows([authorized.bundle]);
    await runVerified(authorized.trust);
    expect(outputs.get("decision")).toBe("allow");
    expect(decideAuthenticated).toHaveBeenCalledOnce();

    writeRows([other.bundle]);
    await runVerified(authorized.trust);
    expect(outputs.get("verification-status")).toBe("failed");
    expect(outputs.get("decision")).toBe("block");
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(decide).not.toHaveBeenCalled();

    writeFileSync(inputs.get("bundle-path")!, JSON.stringify([receipt]));
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(outputs.get("reasons")).toContain("caller-authenticated evidence");
    expect(decide).toHaveBeenCalledOnce();
    expect(decideAuthenticated).toHaveBeenCalledOnce();
  });
  it.each(["fail", "invalid"])(
    "refuses an explicitly enrolled receipt with decision %s",
    async (decision) => {
      const row = statement();
      const signed = signedFixture({
        ...row,
        predicate: {
          ...row.predicate,
          gate_decision: decision,
          gate_reasons: ["synthetic threshold exceeded"],
          metadata: { provider: "stub", ground_truth: false },
        },
      });
      inputs.set(
        "policy-json",
        JSON.stringify({
          required_gates: [row.predicate.gate_id],
          descriptive_metadata_gates: [row.predicate.gate_id],
        }),
      );
      writeRows([signed.bundle]);
      await runVerified(signed.trust);
      expect(outputs.get("decision")).toBe("block");
      expect(decideAuthenticated).toHaveBeenCalledOnce();
      expect(outputs.get("verification-status")).toBe("verified");
      if (decision === "invalid") {
        // A value this kernel does not know: the row is reported and never
        // reaches the decision, so the enrolled required gate is not covered.
        expect(vi.mocked(decideAuthenticated).mock.calls[0]![0]).toEqual([]);
        expect(outputs.get("reasons")).toContain(
          "row 0 is not valid for this kernel: predicate.gate_decision (UNKNOWN_VALUE)",
        );
      }
    },
  );
  it.each([false, true])(
    "keeps a mixed J-Rig row under its provenance checks (required=%j)",
    async (requireSkill) => {
      const gateRow = statement();
      const metadata = { provider: "stub", ground_truth: false };
      const gate = signedFixture({
        ...gateRow,
        predicate: { ...gateRow.predicate, metadata },
      });
      const skillId = "j-rig:local:development-skill";
      const skill = signedFixture(
        {
          ...gateRow,
          subject: [{ ...gateRow.subject[0], name: skillId }],
          predicate: { ...gateRow.predicate, gate_id: skillId, metadata },
        },
        gate.keys,
      );
      writeRows([gate.bundle, skill.bundle]);
      inputs.set(
        "policy-json",
        JSON.stringify({
          required_gates: requireSkill
            ? [gateRow.predicate.gate_id, skillId]
            : [gateRow.predicate.gate_id],
          descriptive_metadata_gates: [gateRow.predicate.gate_id],
        }),
      );
      await runVerified(gate.trust);
      expect(outputs.get("verification-status")).toBe("verified");
      expect(outputs.get("decision")).toBe("block");
      if (requireSkill) {
        // Required real-skill promotion evidence is checked before delegation.
        expect(decideAuthenticated).not.toHaveBeenCalled();
        expect(outputs.get("reasons")).toContain("skill-promotion");
      } else {
        expect(decideAuthenticated).toHaveBeenCalledOnce();
        const reasons: string[] = JSON.parse(outputs.get("reasons")!);
        expect(
          reasons.some(
            (reason) =>
              reason.includes("forbidden provider 'stub'") &&
              reason.includes(skillId),
          ),
        ).toBe(true);
        expect(
          reasons.some((reason) => reason.includes(gateRow.predicate.gate_id)),
        ).toBe(false);
      }
    },
  );
  it.each(["", "not-json", "x".repeat(64 * 1024 + 1)])(
    "blocks invalid or missing trusted input %# without delegation",
    async (policy) => {
      const fixture = signedFixture();
      writeRows([fixture.bundle]);
      inputs.set("verification-policy-json", policy);
      await runEnforcingAction();
      expect(outputs.get("decision")).toBe("block");
      expect(outputs.get("verification-status")).toBe("failed");
      expect(outputs.get("verification-transparency")).toBe("not-verified");
      expect(decideAuthenticated).not.toHaveBeenCalled();
    },
  );
  it("keeps a malformed but authenticated refiner advisory from changing the real gate verdict", async () => {
    const gate = signedFixture();
    writeRows([gate.bundle]);
    await runVerified(gate.trust);
    const baseline = outputs.get("decision");
    const advisory = signedFixture(
      {
        ...statement(),
        predicateType: SKILL_REFINER_PASS_V1_URI,
        predicate: { malformed: true },
      },
      gate.keys,
    );
    writeRows([gate.bundle, advisory.bundle]);
    await runVerified(gate.trust);
    expect(decideAuthenticated).toHaveBeenCalledTimes(2);
    expect(outputs.get("decision")).toBe(baseline);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("summary")).not.toContain("Skill Refiner");
  });
  it("delegates authenticated rows to the real decision package", async () => {
    const fixture = signedFixture();
    writeRows([fixture.bundle]);
    await runVerified(fixture.trust);
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("allow");
    expect(setFailed).not.toHaveBeenCalled();
  });
});

describe("authenticated transparency reporting is independent of verdict", () => {
  it.each(["inclusion", "private", "mixed"] as const)(
    "reports %s evidence without changing allow",
    async (mode) => {
      const fixture = await loggedFixture();
      if (fixture.trust.signer.kind !== "key")
        throw new Error("expected key fixture");
      fixture.trust.signer.requireInclusion = false;
      const anchored = bundleToJSON(fixture.bundle);
      fixture.bundle.verificationMaterial.tlogEntries = [];
      const privateRow = bundleToJSON(fixture.bundle);
      writeRows(
        mode === "inclusion"
          ? [anchored]
          : mode === "private"
            ? [privateRow]
            : [anchored, privateRow],
      );
      await runVerified(fixture.trust);
      const expected =
        mode === "inclusion" ? "all-inclusion" : "contains-private-unanchored";
      expect(outputs.get("verification-status")).toBe("verified");
      expect(outputs.get("verification-transparency")).toBe(expected);
      expect(outputs.get("summary")).toContain(
        `Evidence transparency: **${expected}**`,
      );
      expect(outputs.get("decision")).toBe("allow");
      expect(setFailed).not.toHaveBeenCalled();
    },
  );
});
