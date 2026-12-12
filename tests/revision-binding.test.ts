// Revision binding (intent-rollout-gate#126): with expected-commit-sha set,
// validly signed evidence for another revision must not allow this release.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
vi.mock("@intentsolutions/rollout-gate", async (original) => {
  const actual =
    await original<typeof import("@intentsolutions/rollout-gate")>();
  return { ...actual, decideAuthenticated: vi.fn(actual.decideAuthenticated) };
});
import { decideAuthenticated } from "@intentsolutions/rollout-gate";
import { runVerified, validateRevisionBinding } from "../src/run";
import { signedFixture } from "./verification-private-fixture";

const RELEASE = "b".repeat(40);
const OTHER = "c".repeat(40);

function row(commit: unknown) {
  const s = statement();
  return { ...s, predicate: { ...s.predicate, commit_sha: commit } };
}

describe("validateRevisionBinding", () => {
  it("is a no-op when no expected revision is supplied", () => {
    expect(validateRevisionBinding([row(OTHER)], "")).toEqual([]);
  });

  it("accepts rows for the expected revision, case-insensitively on the input", () => {
    expect(
      validateRevisionBinding([row(RELEASE)], RELEASE.toUpperCase()),
    ).toEqual([]);
  });

  it("refuses a row for another revision and names the gate and both commits", () => {
    const reasons = validateRevisionBinding(
      [row(RELEASE), row(OTHER)],
      RELEASE,
    );
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("synth-tool:ci:synth-gate-1");
    expect(reasons[0]).toContain("index 1");
    expect(reasons[0]).toContain(OTHER);
    expect(reasons[0]).toContain(RELEASE);
  });

  it("refuses an abbreviated row commit even when it is a prefix of the release", () => {
    expect(
      validateRevisionBinding([row(RELEASE.slice(0, 7))], RELEASE),
    ).toHaveLength(1);
  });

  it("refuses a row with no commit_sha", () => {
    expect(validateRevisionBinding([row(undefined)], RELEASE)[0]).toContain(
      "<missing>",
    );
  });

  it.each(["abc1234", "z".repeat(40), "b".repeat(64)])(
    "refuses a malformed expected revision %s",
    (expected) => {
      expect(validateRevisionBinding([row(RELEASE)], expected)).toEqual([
        "expected-commit-sha must be a full 40-character hex commit SHA",
      ]);
    },
  );

  it("ignores rows of other predicate types and reads the legacy container", () => {
    const other = {
      predicateType: "https://example.invalid/other/v1",
      predicate: {},
    };
    expect(
      validateRevisionBinding({ rows: [other, row(RELEASE)] }, RELEASE),
    ).toEqual([]);
  });
});

describe("revision binding on authenticated evidence", () => {
  let dir: string;
  beforeEach(() => {
    vi.clearAllMocks();
    inputs.clear();
    outputs.clear();
    dir = mkdtempSync(join(tmpdir(), "revision-binding-"));
    inputs.set("bundle-path", join(dir, "rows.json"));
    inputs.set(
      "policy-json",
      JSON.stringify({ required_gates: ["synth-tool:ci:*"] }),
    );
    inputs.set("fail-on-block", "false");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function write(value: unknown) {
    const fixture = signedFixture(value);
    writeFileSync(
      inputs.get("bundle-path")!,
      JSON.stringify({
        format: "sigstore-dsse-rows/v1",
        rows: [fixture.bundle],
      }),
    );
    return fixture.trust;
  }

  it("allows signed evidence for the expected revision", async () => {
    const trust = write(row(RELEASE));
    inputs.set("expected-commit-sha", RELEASE);
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("allow");
  });

  it("blocks validly signed evidence for another revision before delegating", async () => {
    const trust = write(row(OTHER));
    inputs.set("expected-commit-sha", RELEASE);
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(outputs.get("reasons")).toContain("not the expected release commit");
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("keeps the previous behaviour when the input is empty", async () => {
    const trust = write(row(OTHER));
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("allow");
    expect(decideAuthenticated).toHaveBeenCalledTimes(1);
  });
});

describe("action metadata", () => {
  const metadata = readFileSync(join(__dirname, "..", "action.yml"), "utf8");

  it("declares the expected-commit-sha input", () => {
    expect(metadata).toMatch(/^  expected-commit-sha:$/m);
  });

  it("contains no workflow expression syntax, which the runner evaluates and rejects", () => {
    // A literal "${{ github.sha }}" in a description made the Action fail to load.
    expect(metadata).not.toContain("${{");
  });
});
