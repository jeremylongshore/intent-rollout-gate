// A required gate must not count as satisfied when it evaluated nothing.
//
// The rule lives in @intentsolutions/rollout-gate 2.4.0 as the policy field
// `require_evaluated_dimensions`. It defaults to false, so a caller whose
// policy omits it decides exactly as before. First-party production policies
// in this repository set it to true. Nothing here re-implements the rule: the
// tests drive the Action's enforcing entry and read what it decided.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePolicy } from "@intentsolutions/rollout-gate";
import { statement } from "./verification-statement";
const { inputs, outputs } = vi.hoisted(() => ({
  inputs: new Map<string, string>(),
  outputs: new Map<string, string>(),
}));
vi.mock("@actions/core", () => ({
  getInput: (key: string) => inputs.get(key) ?? "",
  setOutput: (key: string, value: string) => outputs.set(key, value),
  setFailed: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  summary: { addRaw: vi.fn().mockReturnThis(), write: vi.fn() },
}));
import { runEnforcingAction, runVerified } from "../src/run";
import { signedFixture } from "./verification-private-fixture";

const GATE = "synth-tool:ci:synth-gate-1";
const NOTES = "synth-tool:ci:notes";
const CONTROLS = join(
  __dirname,
  "fixtures",
  "release-decision-controls-2026-12-12",
);
const FROZEN_POLICY = JSON.parse(
  readFileSync(join(CONTROLS, "config", "policy.json"), "utf8"),
) as Record<string, unknown>;

type Coverage = {
  dimensions_evaluated: string[];
  dimensions_skipped: string[];
};

/** One passing gate-result row that differs from the next only in coverage. */
function passingRow(coverage: Coverage, gateId = GATE) {
  const row = statement();
  row.subject[0]!.name = gateId;
  const predicate = row.predicate as Record<string, unknown>;
  predicate.gate_id = gateId;
  predicate.gate_name = gateId.split(":").pop();
  predicate.coverage = coverage;
  return row;
}
const EVALUATED: Coverage = {
  dimensions_evaluated: ["static"],
  dimensions_skipped: [],
};
const NOTHING: Coverage = { dimensions_evaluated: [], dimensions_skipped: [] };
const ALL_SKIPPED: Coverage = {
  dimensions_evaluated: [],
  dimensions_skipped: ["static"],
};

const result = (): [string | undefined, string | undefined, string[]] => [
  outputs.get("decision"),
  outputs.get("verification-status"),
  JSON.parse(outputs.get("reasons") ?? "[]") as string[],
];
const refusal = (gateId: string) =>
  `required gate '${gateId}' passed without evaluating any coverage dimension ('${gateId}')`;

let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "evaluated-dimensions-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set("fail-on-block", "false");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Sign rows with one key, write them where the Action reads them. */
function write(rows: unknown[]) {
  const first = signedFixture(rows[0]);
  const signed = [
    first.bundle,
    ...rows.slice(1).map((next) => signedFixture(next, first.keys).bundle),
  ];
  writeFileSync(
    inputs.get("bundle-path")!,
    JSON.stringify({ format: "sigstore-dsse-rows/v1", rows: signed }),
  );
  return first.trust;
}
const policy = (extra: Record<string, unknown> = {}) =>
  inputs.set(
    "policy-json",
    JSON.stringify({ required_gates: [GATE], ...extra }),
  );

describe("a required pass under require_evaluated_dimensions: true", () => {
  it("allows the row when it evaluated a dimension", async () => {
    const trust = write([passingRow(EVALUATED)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["allow", "verified", []]);
  });

  it("blocks the same row when it evaluated nothing, and names the row", async () => {
    const trust = write([passingRow(NOTHING)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["block", "verified", [refusal(GATE)]]);
  });

  it("blocks when every dimension was skipped", async () => {
    const trust = write([passingRow(ALL_SKIPPED)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["block", "verified", [refusal(GATE)]]);
  });

  it("blocks when one of two rows for the required gate evaluated nothing", async () => {
    const trust = write([passingRow(EVALUATED), passingRow(NOTHING)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["block", "verified", [refusal(GATE)]]);
  });

  it("does not let an optional row that evaluated something stand in", async () => {
    const trust = write([passingRow(NOTHING), passingRow(EVALUATED, NOTES)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["block", "verified", [refusal(GATE)]]);
  });

  it("leaves an optional row that evaluated nothing alone", async () => {
    const trust = write([passingRow(EVALUATED), passingRow(NOTHING, NOTES)]);
    policy({ require_evaluated_dimensions: true });
    await runVerified(trust);
    expect(result()).toEqual(["allow", "verified", []]);
  });
});

describe("a caller whose policy does not ask for it", () => {
  it.each([
    ["omits the field", {}],
    ["sets it to false", { require_evaluated_dimensions: false }],
  ])(
    "still allows a required pass that evaluated nothing when it %s",
    async (_name, extra) => {
      const trust = write([passingRow(NOTHING)]);
      policy(extra);
      await runVerified(trust);
      expect(result()).toEqual(["allow", "verified", []]);
    },
  );

  it("refuses a value that is not a boolean instead of guessing", async () => {
    const trust = write([passingRow(EVALUATED)]);
    policy({ require_evaluated_dimensions: "true" });
    await runVerified(trust);
    const [decision, , reasons] = result();
    expect(decision).toBe("block");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("invalid rollout policy");
    expect(reasons[0]).toContain("require_evaluated_dimensions");
  });
});

describe("the frozen required-pass-nothing-evaluated control", () => {
  function useControl(id: string, extra: Record<string, unknown> = {}) {
    inputs.set("bundle-path", join(CONTROLS, "cases", id, "signed-rows.json"));
    inputs.set(
      "verification-policy-json",
      readFileSync(join(CONTROLS, "config", "trust.json"), "utf8"),
    );
    inputs.set("policy-json", JSON.stringify({ ...FROZEN_POLICY, ...extra }));
  }

  it("is the baseline with one required row that evaluated nothing", () => {
    expect(FROZEN_POLICY).not.toHaveProperty("require_evaluated_dimensions");
    expect(FROZEN_POLICY.required_gates).toContain("bench:ci:test");
  });

  it("blocks under the flag and names the gate", async () => {
    useControl("gap-required-pass-nothing-evaluated", {
      require_evaluated_dimensions: true,
    });
    await runEnforcingAction();
    expect(result()).toEqual(["block", "verified", [refusal("bench:ci:test")]]);
  });

  it("still allows under the recorded policy, which omits the flag", async () => {
    useControl("gap-required-pass-nothing-evaluated");
    await runEnforcingAction();
    expect(result()).toEqual(["allow", "verified", []]);
  });

  it.each([
    "allow-baseline",
    "allow-optional-advisory",
    "allow-descriptive-metadata",
  ])("still allows %s under the flag", async (id) => {
    useControl(id, { require_evaluated_dimensions: true });
    await runEnforcingAction();
    expect(result()).toEqual(["allow", "verified", []]);
  });
});

describe("first-party production policy", () => {
  it("the dogfood policy requires evaluated dimensions", () => {
    const raw = JSON.parse(
      readFileSync(join(__dirname, "fixtures", "dogfood-policy.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(raw.require_evaluated_dimensions).toBe(true);
    expect(parsePolicy(raw).require_evaluated_dimensions).toBe(true);
  });

  it("a policy that omits the field resolves to false", () => {
    expect(
      parsePolicy({ required_gates: [GATE] }).require_evaluated_dimensions,
    ).toBe(false);
  });
});
