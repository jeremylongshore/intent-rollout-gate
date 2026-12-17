// Release binding (intent-rollout-gate#126): a decision is bound to the
// revision and the artifact being released, and the expected values come only
// from protected Action inputs.
//
// The frozen controls under tests/fixtures/release-decision-controls-2026-12-12
// are byte-identical copies of the signed cases recorded in the platform
// umbrella (evidence/release-decision-controls-2026-12-12). Their private keys
// no longer exist; each file is checked against the digest the manifest records.
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
import {
  bindingRequired,
  runEnforcingAction,
  runVerified,
  validateArtifactBinding,
  validateRevisionBinding,
} from "../src/run";
import { signedFixture } from "./verification-private-fixture";

const RELEASE = "b".repeat(40);
const OTHER = "c".repeat(40);
const ARTIFACT = `sha256:${"a".repeat(64)}`;
const OTHER_ARTIFACT = `sha256:${"d".repeat(64)}`;
const GATE = "synth-tool:ci:synth-gate-1";

const CONTROLS = join(
  __dirname,
  "fixtures",
  "release-decision-controls-2026-12-12",
);
const controlCase = (id: string) =>
  join(CONTROLS, "cases", id, "signed-rows.json");
const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
// The digest every baseline control row carries, and the revision it names.
const BENCH_ARTIFACT = `sha256:${sha256("development artifact bytes")}`;
const BENCH_DIGESTS = JSON.stringify({
  "bench:ci:build": BENCH_ARTIFACT,
  "bench:ci:test": BENCH_ARTIFACT,
});

type Row = ReturnType<typeof statement>;

/** A gate-result row for `gateId`, optionally edited before signing. */
function gateRow(
  gateId = GATE,
  edit: (predicate: Record<string, unknown>, row: Row) => void = () => {},
) {
  const row = statement();
  row.subject[0]!.name = gateId;
  const predicate = row.predicate as Record<string, unknown>;
  predicate.gate_id = gateId;
  predicate.gate_name = gateId.split(":").pop();
  edit(predicate, row);
  return row;
}

const reasons = () => JSON.parse(outputs.get("reasons") ?? "[]") as string[];

let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "release-binding-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set("fail-on-block", "false");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("bindingRequired", () => {
  it.each(["", "false", "FALSE", " false "])("is off for %j", (value) => {
    expect(bindingRequired(value)).toBe(false);
  });

  it.each(["true", "TRUE", "1", "yes", "on", "0"])(
    "fails closed to on for %j",
    (value) => {
      expect(bindingRequired(value)).toBe(true);
    },
  );
});

describe("validateRevisionBinding with a required expected revision", () => {
  it("refuses a missing expected revision when the caller requires one", () => {
    expect(validateRevisionBinding([gateRow()], "", true)).toEqual([
      "expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied",
    ]);
  });

  it("stays a no-op without the requirement", () => {
    expect(validateRevisionBinding([gateRow()], "", false)).toEqual([]);
  });

  it("names the commit_sha field and the input in a mismatch reason", () => {
    const row = gateRow(GATE, (p) => {
      p.commit_sha = OTHER;
    });
    expect(validateRevisionBinding([row], RELEASE, true)).toEqual([
      `gate '${GATE}' at index 0 has commit_sha ${OTHER}, not the expected release commit ${RELEASE} (expected-commit-sha)`,
    ]);
  });
});

describe("validateArtifactBinding", () => {
  const expected = (map: Record<string, unknown>) => JSON.stringify(map);

  it("is a no-op when no expected digest is supplied", () => {
    expect(validateArtifactBinding([gateRow()], "")).toEqual([]);
  });

  it("refuses a missing expected digest when the caller requires one", () => {
    expect(validateArtifactBinding([gateRow()], "", true)).toEqual([
      "expected-artifact-digests is required by require-artifact-binding, but no expected artifact digest was supplied",
    ]);
  });

  it("accepts a row for the expected artifact, case-insensitively on the input", () => {
    expect(
      validateArtifactBinding(
        [gateRow()],
        expected({
          [GATE]: ARTIFACT.toUpperCase().replace("SHA256", "sha256"),
        }),
        true,
      ),
    ).toEqual([]);
  });

  it("refuses a consistently signed row about other bytes and names both fields", () => {
    expect(
      validateArtifactBinding(
        [gateRow()],
        expected({ [GATE]: OTHER_ARTIFACT }),
      ),
    ).toEqual([
      `gate '${GATE}' at index 0 has subject digest ${"a".repeat(64)}, not the expected artifact digest ${"d".repeat(64)} (expected-artifact-digests)`,
      `gate '${GATE}' at index 0 has input_hash ${ARTIFACT}, not the expected artifact digest ${OTHER_ARTIFACT} (expected-artifact-digests)`,
    ]);
  });

  it("refuses a row whose input_hash alone differs", () => {
    const row = gateRow(GATE, (p) => {
      p.input_hash = OTHER_ARTIFACT;
    });
    const result = validateArtifactBinding(
      [row],
      expected({ [GATE]: ARTIFACT }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain("has input_hash");
    expect(result[0]).toContain(OTHER_ARTIFACT);
  });

  it("refuses a row whose subject digest alone differs", () => {
    const row = gateRow(GATE, (_p, r) => {
      r.subject[0]!.digest.sha256 = "d".repeat(64);
    });
    const result = validateArtifactBinding(
      [row],
      expected({ [GATE]: ARTIFACT }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toContain("has subject digest");
  });

  it("refuses a row with no subject for its gate or no input_hash", () => {
    const row = gateRow(GATE, (p, r) => {
      r.subject[0]!.name = "synth-tool:ci:other";
      delete p.input_hash;
    });
    const result = validateArtifactBinding(
      [row],
      expected({ [GATE]: ARTIFACT }),
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toContain("has subject digest <missing>");
    expect(result[1]).toContain("has input_hash <missing>");
  });

  it("does not echo a malformed evidence value", () => {
    const row = gateRow(GATE, (p, r) => {
      (r.subject[0]!.digest as Record<string, unknown>).sha256 = "<b>x</b>";
      p.input_hash = "<b>y</b>";
    });
    const result = validateArtifactBinding(
      [row],
      expected({ [GATE]: ARTIFACT }),
    );
    expect(result.join(" ")).not.toContain("<b>");
    expect(result[0]).toContain("has subject digest <malformed>");
    expect(result[1]).toContain("has input_hash <malformed>");
  });

  it("refuses when a listed gate has no row at all", () => {
    expect(
      validateArtifactBinding(
        [gateRow()],
        expected({ [GATE]: ARTIFACT, "synth-tool:ci:package": ARTIFACT }),
      ),
    ).toEqual([
      "expected-artifact-digests names gate 'synth-tool:ci:package', but the evidence has no gate-result/v1 row for it",
    ]);
  });

  it("holds every row of a listed gate to the digest and leaves other gates alone", () => {
    const other = gateRow("synth-tool:ci:report", (p, r) => {
      r.subject[0]!.digest.sha256 = "e".repeat(64);
      p.input_hash = `sha256:${"e".repeat(64)}`;
    });
    const second = gateRow(GATE, (p, r) => {
      r.subject[0]!.digest.sha256 = "d".repeat(64);
      p.input_hash = OTHER_ARTIFACT;
    });
    const result = validateArtifactBinding(
      [gateRow(), other, second],
      expected({ [GATE]: ARTIFACT }),
    );
    expect(result).toHaveLength(2);
    expect(result.every((reason) => reason.includes("at index 2"))).toBe(true);
  });

  it("ignores other predicate types and reads the legacy container", () => {
    const advisory = {
      predicateType: "https://example.invalid/other/v1",
      subject: [{ name: GATE, digest: { sha256: "d".repeat(64) } }],
      predicate: { gate_id: GATE, input_hash: OTHER_ARTIFACT },
    };
    expect(
      validateArtifactBinding(
        { rows: [advisory, gateRow()] },
        expected({ [GATE]: ARTIFACT }),
      ),
    ).toEqual([]);
  });

  it.each([
    ["not JSON", "{"],
    ["an array", JSON.stringify([ARTIFACT])],
    ["null", "null"],
    ["an empty object", "{}"],
    ["a non-string digest", JSON.stringify({ [GATE]: 7 })],
    ["a bare hex digest", JSON.stringify({ [GATE]: "a".repeat(64) })],
    ["a short digest", JSON.stringify({ [GATE]: "sha256:abc" })],
    [
      "another algorithm",
      JSON.stringify({ [GATE]: `sha512:${"a".repeat(64)}` }),
    ],
    ["an empty gate ID", JSON.stringify({ "": ARTIFACT })],
    [
      "an oversized document",
      JSON.stringify({ [GATE]: ARTIFACT, pad: "x".repeat(70_000) }),
    ],
  ])("refuses a malformed expected-digest input: %s", (_name, value) => {
    expect(validateArtifactBinding([gateRow()], value)).toEqual([
      "expected-artifact-digests must be a JSON object that maps at least one exact gate ID to a sha256:<64 hex> digest",
    ]);
  });
});

describe("frozen release-decision controls", () => {
  const manifest = JSON.parse(
    readFileSync(join(CONTROLS, "controls.json"), "utf8"),
  ) as {
    controls: {
      id: string;
      class: string;
      input_sha256: string;
      gate_v1_1_0: { decision: string; verification_status: string };
    }[];
  };
  const ids = manifest.controls.map((control) => control.id);

  function useControl(id: string) {
    inputs.set("bundle-path", controlCase(id));
    inputs.set(
      "verification-policy-json",
      readFileSync(join(CONTROLS, "config", "trust.json"), "utf8"),
    );
    inputs.set(
      "policy-json",
      readFileSync(join(CONTROLS, "config", "policy.json"), "utf8"),
    );
  }
  /** What a first-party production release workflow passes. */
  function bindRelease() {
    inputs.set("expected-commit-sha", RELEASE);
    inputs.set("require-revision-binding", "true");
    inputs.set("expected-artifact-digests", BENCH_DIGESTS);
    inputs.set("require-artifact-binding", "true");
  }

  it("holds exactly the 19 recorded cases, byte for byte", () => {
    expect(readdirSync(join(CONTROLS, "cases")).sort()).toEqual(
      [...ids].sort(),
    );
    expect(ids).toHaveLength(19);
    for (const control of manifest.controls) {
      expect([
        control.id,
        sha256(readFileSync(controlCase(control.id))),
      ]).toEqual([control.id, control.input_sha256]);
    }
  });

  // An external 1.x caller that passes neither binding input keeps the
  // decisions recorded for v1.1.0, including the two unbound gaps. Two
  // differences: gap-unknown-later-field is now read with the kernel reader,
  // so the allow its record asks for is what it gets
  // (tests/reader-schema.test.ts); and refuse-wrong-predicate-type still
  // blocks, but its row now authenticates and is reported as a Statement of
  // another predicate type, not covered, instead of failing verification
  // (tests/per-row-reader.test.ts).
  const UNBOUND: Record<string, [string, string]> = {
    "allow-baseline": ["allow", "verified"],
    "allow-optional-advisory": ["allow", "verified"],
    "allow-descriptive-metadata": ["allow", "verified"],
    "refuse-tampered-payload": ["block", "failed"],
    "refuse-untrusted-signer": ["block", "failed"],
    "refuse-swapped-signature": ["block", "failed"],
    "refuse-unsigned-row": ["block", "failed"],
    "refuse-subject-name-mismatch": ["block", "failed"],
    "refuse-input-hash-mismatch": ["block", "failed"],
    "refuse-missing-required": ["block", "verified"],
    "refuse-required-error": ["block", "verified"],
    "refuse-required-fail": ["block", "verified"],
    "refuse-required-advisory": ["block", "verified"],
    "refuse-stub-metadata-on-required": ["block", "verified"],
    "refuse-wrong-predicate-type": ["block", "verified"],
    "gap-unknown-later-field": ["allow", "verified"],
    "gap-wrong-revision": ["allow", "verified"],
    "gap-wrong-artifact": ["allow", "verified"],
    "gap-required-pass-nothing-evaluated": ["allow", "verified"],
  };

  it("lists an unbound expectation for every recorded control", () => {
    expect(Object.keys(UNBOUND).sort()).toEqual([...ids].sort());
  });

  it("departs from the recorded v1.1.0 decisions only for the two per-row reader cases", () => {
    const changed = manifest.controls
      .filter(
        (control) =>
          control.gate_v1_1_0.decision !== UNBOUND[control.id]![0] ||
          control.gate_v1_1_0.verification_status !== UNBOUND[control.id]![1],
      )
      .map((control) => control.id);
    expect(changed).toEqual([
      "refuse-wrong-predicate-type",
      "gap-unknown-later-field",
    ]);
    // Every control the record refuses still refuses.
    for (const control of manifest.controls)
      if (control.class === "refuse")
        expect(UNBOUND[control.id]![0]).toBe("block");
  });

  it.each(Object.entries(UNBOUND))(
    "without binding inputs %s keeps its recorded decision",
    async (id, [decision, status]) => {
      useControl(id);
      await runEnforcingAction();
      expect([
        outputs.get("decision"),
        outputs.get("verification-status"),
      ]).toEqual([decision, status]);
    },
  );

  it.each([
    "allow-baseline",
    "allow-optional-advisory",
    "allow-descriptive-metadata",
  ])("with the release bound, %s still allows", async (id) => {
    useControl(id);
    bindRelease();
    await runEnforcingAction();
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("allow");
    expect(reasons()).toEqual([]);
    expect(decideAuthenticated).toHaveBeenCalledOnce();
  });

  it("with the release bound, gap-wrong-revision is refused and names commit_sha", async () => {
    useControl("gap-wrong-revision");
    bindRelease();
    await runEnforcingAction();
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `gate 'bench:ci:test' at index 1 has commit_sha ${OTHER}, not the expected release commit ${RELEASE} (expected-commit-sha)`,
    ]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("with the release bound, gap-wrong-artifact is refused and names both digest fields", async () => {
    useControl("gap-wrong-artifact");
    bindRelease();
    await runEnforcingAction();
    const other = sha256("a different artifact");
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `gate 'bench:ci:test' at index 1 has subject digest ${other}, not the expected artifact digest ${BENCH_ARTIFACT.slice(7)} (expected-artifact-digests)`,
      `gate 'bench:ci:test' at index 1 has input_hash sha256:${other}, not the expected artifact digest ${BENCH_ARTIFACT} (expected-artifact-digests)`,
    ]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it.each(ids.filter((id) => id.startsWith("refuse-")))(
    "with the release bound, %s is still refused",
    async (id) => {
      useControl(id);
      bindRelease();
      await runEnforcingAction();
      expect(outputs.get("decision")).toBe("block");
      expect(reasons().length).toBeGreaterThan(0);
    },
  );

  it("refuses the baseline when the revision is required but not supplied", async () => {
    useControl("allow-baseline");
    inputs.set("require-revision-binding", "true");
    await runEnforcingAction();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied",
    ]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("refuses the baseline when the artifact digest is required but not supplied", async () => {
    useControl("allow-baseline");
    inputs.set("expected-commit-sha", RELEASE);
    inputs.set("require-artifact-binding", "true");
    await runEnforcingAction();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "expected-artifact-digests is required by require-artifact-binding, but no expected artifact digest was supplied",
    ]);
  });

  it("reports a wrong revision and a wrong artifact together", async () => {
    useControl("gap-wrong-artifact");
    inputs.set("expected-commit-sha", OTHER);
    inputs.set("expected-artifact-digests", BENCH_DIGESTS);
    await runEnforcingAction();
    expect(reasons()).toHaveLength(4);
    expect(reasons().filter((r) => r.includes("commit_sha"))).toHaveLength(2);
  });

  // Missing, malformed, stale and incompatible evidence each refuse, and each
  // for its own reason.
  describe("refusal reasons by kind of bad evidence", () => {
    const AUTH = "Evidence authentication or signed artifact format failed";

    async function refusal(arrange: () => void) {
      useControl("allow-baseline");
      bindRelease();
      arrange();
      await runEnforcingAction();
      expect(outputs.get("decision")).toBe("block");
      expect(reasons().length).toBeGreaterThan(0);
      // Exact match below pins every reason, so the count is pinned too.
      return reasons().join(" | ");
    }

    const kinds: Record<string, () => void> = {
      "missing: the evidence file is absent": () =>
        inputs.set("bundle-path", join(dir, "absent.json")),
      "missing: a required gate has no row": () =>
        inputs.set("bundle-path", controlCase("refuse-missing-required")),
      "malformed: the evidence file is not a signed artifact set": () => {
        writeFileSync(join(dir, "rows.json"), "{ not json");
        inputs.set("bundle-path", join(dir, "rows.json"));
      },
      "stale: the evidence is for another revision": () =>
        inputs.set("bundle-path", controlCase("gap-wrong-revision")),
      "incompatible: the predicate type is not gate-result v1": () =>
        inputs.set("bundle-path", controlCase("refuse-wrong-predicate-type")),
    };
    const EXPECTED: Record<string, string> = {
      "missing: the evidence file is absent": `${AUTH} (artifact-missing)`,
      "missing: a required gate has no row":
        "expected-artifact-digests names gate 'bench:ci:test', but the evidence has no gate-result/v1 row for it",
      "malformed: the evidence file is not a signed artifact set": `${AUTH} (artifact-format)`,
      "stale: the evidence is for another revision": `gate 'bench:ci:test' at index 1 has commit_sha ${OTHER}, not the expected release commit ${RELEASE} (expected-commit-sha)`,
      "incompatible: the predicate type is not gate-result v1":
        "row 1 is a statement of another predicate type 'https://evals.intentsolutions.io/gate-result/v9': it is kept, not interpreted, not covered, and never a pass | expected-artifact-digests names gate 'bench:ci:test', but the evidence has no gate-result/v1 row for it",
    };

    it.each(Object.keys(kinds))("%s", async (kind) => {
      expect(await refusal(kinds[kind]!)).toBe(EXPECTED[kind]);
    });

    it("gives every kind its own reason", () => {
      const all = Object.values(EXPECTED);
      expect(new Set(all).size).toBe(all.length);
    });

    it("names the missing required gate when no artifact digest is bound", async () => {
      useControl("refuse-missing-required");
      inputs.set("expected-commit-sha", RELEASE);
      inputs.set("require-revision-binding", "true");
      await runEnforcingAction();
      expect(reasons()).toEqual([
        "required gate 'bench:ci:test' missing from bundle",
      ]);
    });

    it("sets the artifact-missing failure class for an absent evidence file", async () => {
      await refusal(kinds["missing: the evidence file is absent"]!);
      expect(outputs.get("verification-status")).toBe("failed");
      expect(outputs.get("verification-failure-class")).toBe(
        "artifact-missing",
      );
    });

    it("refuses an unsupported signed artifact set version as artifact-format", async () => {
      const set = JSON.parse(
        readFileSync(controlCase("allow-baseline"), "utf8"),
      ) as { format: string };
      set.format = "sigstore-dsse-rows/v2";
      const reason = await refusal(() => {
        writeFileSync(join(dir, "rows.json"), JSON.stringify(set));
        inputs.set("bundle-path", join(dir, "rows.json"));
      });
      expect(reason).toBe(`${AUTH} (artifact-format)`);
    });
  });
});

describe("descriptive metadata never acquires release authority", () => {
  const REQUIRED = "synth-tool:ci:synth-gate-1";
  const NOTES = "synth-tool:ci:notes";

  function write(rows: unknown[]) {
    const first = signedFixture(rows[0]);
    const signed = [
      first.bundle,
      ...rows.slice(1).map((row) => signedFixture(row, first.keys).bundle),
    ];
    writeFileSync(
      inputs.get("bundle-path")!,
      JSON.stringify({ format: "sigstore-dsse-rows/v1", rows: signed }),
    );
    return first.trust;
  }

  it("does not read the expected revision from a row's metadata", async () => {
    const trust = write([
      gateRow(REQUIRED, (p) => {
        p.commit_sha = OTHER;
        p.metadata = {
          expected_commit_sha: RELEASE,
          commit_sha: RELEASE,
          release_commit: RELEASE,
        };
      }),
    ]);
    inputs.set("policy-json", JSON.stringify({ required_gates: [REQUIRED] }));
    inputs.set("expected-commit-sha", RELEASE);
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()[0]).toContain(`has commit_sha ${OTHER}`);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("does not let a row's metadata satisfy a required expected revision", async () => {
    const trust = write([
      gateRow(REQUIRED, (p) => {
        p.metadata = { expected_commit_sha: RELEASE, revision_bound: true };
      }),
    ]);
    inputs.set("policy-json", JSON.stringify({ required_gates: [REQUIRED] }));
    inputs.set("require-revision-binding", "true");
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied",
    ]);
  });

  it("does not read the expected artifact digest from a row's metadata", async () => {
    const trust = write([
      gateRow(REQUIRED, (p) => {
        p.metadata = {
          expected_artifact_digest: ARTIFACT,
          artifact_digest: OTHER_ARTIFACT,
        };
      }),
    ]);
    inputs.set("policy-json", JSON.stringify({ required_gates: [REQUIRED] }));
    inputs.set(
      "expected-artifact-digests",
      JSON.stringify({ [REQUIRED]: OTHER_ARTIFACT }),
    );
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toHaveLength(2);
    expect(reasons()[1]).toContain(`has input_hash ${ARTIFACT}`);
  });

  it("does not let a descriptive row stand in for a missing required gate", async () => {
    // The notes row is valid, signed and listed as descriptive. Its metadata
    // claims the required gate passed; that claim carries no authority.
    const trust = write([
      gateRow(NOTES, (p) => {
        p.metadata = {
          provider: "stub",
          gate_id: REQUIRED,
          gate_decision: "pass",
          satisfies: [REQUIRED],
        };
      }),
    ]);
    inputs.set(
      "policy-json",
      JSON.stringify({
        required_gates: [REQUIRED],
        descriptive_metadata_gates: [NOTES],
      }),
    );
    inputs.set("expected-commit-sha", RELEASE);
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `required gate '${REQUIRED}' missing from bundle`,
    ]);
  });

  it("does not exempt a descriptive row from the revision binding", async () => {
    const trust = write([
      gateRow(REQUIRED),
      gateRow(NOTES, (p) => {
        p.commit_sha = OTHER;
        p.metadata = { provider: "stub" };
      }),
    ]);
    inputs.set(
      "policy-json",
      JSON.stringify({
        required_gates: [REQUIRED],
        descriptive_metadata_gates: [NOTES],
      }),
    );
    inputs.set("expected-commit-sha", RELEASE);
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `gate '${NOTES}' at index 1 has commit_sha ${OTHER}, not the expected release commit ${RELEASE} (expected-commit-sha)`,
    ]);
  });

  it("does not let an advisory skill-refiner row satisfy a required gate it is named after", async () => {
    const SECOND = "synth-tool:ci:synth-gate-2";
    const bundle = JSON.parse(
      readFileSync(
        join(__dirname, "fixtures", "evidence", "refiner-pass-bundle.json"),
        "utf8",
      ),
    ) as { predicateType: string; subject: { name: string }[] }[];
    const refiner = bundle.find((row) =>
      row.predicateType.endsWith("/skill-refiner-pass/v1"),
    )!;
    refiner.subject[0]!.name = SECOND;
    const trust = write([gateRow(REQUIRED), refiner]);
    inputs.set(
      "policy-json",
      JSON.stringify({ required_gates: [REQUIRED, SECOND] }),
    );
    inputs.set("expected-commit-sha", RELEASE);
    inputs.set(
      "expected-artifact-digests",
      JSON.stringify({ [REQUIRED]: ARTIFACT }),
    );
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `required gate '${SECOND}' missing from bundle`,
    ]);
    expect(outputs.get("summary")).toContain("Skill Refiner");
  });
});

describe("action metadata", () => {
  const metadata = readFileSync(join(__dirname, "..", "action.yml"), "utf8");

  it.each([
    "require-revision-binding",
    "expected-artifact-digests",
    "require-artifact-binding",
  ])("declares the %s input", (name) => {
    expect(metadata).toMatch(new RegExp(`^  ${name}:$`, "m"));
  });

  it("documents the artifact-missing failure class", () => {
    expect(metadata).toContain("artifact-missing");
  });
});
