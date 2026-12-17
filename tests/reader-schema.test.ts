// Evidence someone else signed is read with the kernel READER schemas
// (@intentsolutions/core 0.14.0; gate-result rows through its per-row reader
// readGateResultV1Row): every field this kernel version knows is
// enforced exactly as before, and a field a later kernel revision adds is
// dropped instead of failing the row. A dropped field reaches nothing: not the
// binding checks, not the delegated decision.
//
// What the Action itself emits stays on the strict writer schemas.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateResultV1Schema } from "@intentsolutions/core/validators/v1";
import { statement } from "./verification-statement";
const { inputs, outputs, warning } = vi.hoisted(() => ({
  inputs: new Map<string, string>(),
  outputs: new Map<string, string>(),
  warning: vi.fn(),
}));
vi.mock("@actions/core", () => ({
  getInput: (key: string) => inputs.get(key) ?? "",
  setOutput: (key: string, value: string) => outputs.set(key, value),
  setFailed: vi.fn(),
  info: vi.fn(),
  warning,
  summary: { addRaw: vi.fn().mockReturnThis(), write: vi.fn() },
}));
vi.mock("@intentsolutions/rollout-gate", async (original) => {
  const actual =
    await original<typeof import("@intentsolutions/rollout-gate")>();
  return { ...actual, decideAuthenticated: vi.fn(actual.decideAuthenticated) };
});
import { decideAuthenticated } from "@intentsolutions/rollout-gate";
import {
  countKernelInvalidPredicates,
  runEnforcingAction,
  runVerified,
} from "../src/run";
import { VerificationFailure } from "../src/verification/failure";
import { verifyRow } from "../src/verification/verify-row";
import { signedFixture } from "./verification-private-fixture";

const GATE = "synth-tool:ci:synth-gate-1";
const RELEASE = "b".repeat(40);
const OTHER = "c".repeat(40);
const CONTROLS = join(
  __dirname,
  "fixtures",
  "release-decision-controls-2026-12-12",
);

type Predicate = Record<string, unknown>;

/** A valid gate-result row, edited before it is signed. */
function row(edit: (predicate: Predicate) => void = () => {}) {
  const base = statement();
  edit(base.predicate as Predicate);
  return base;
}

/** Sign one row and read it the way the enforcing Action does. */
function read(signed: unknown) {
  const fixture = signedFixture(signed);
  return verifyRow(JSON.stringify(fixture.bundle), fixture.trust);
}

/** The failure class a signed row is refused with. */
function refusedAs(signed: unknown): string {
  try {
    read(signed);
  } catch (err) {
    if (err instanceof VerificationFailure) return err.failureClass;
    throw err;
  }
  return "accepted";
}

const reasons = () => JSON.parse(outputs.get("reasons") ?? "[]") as string[];
/** The rows the delegated decision was given, in its one call. */
const decidedRows = () =>
  vi.mocked(decideAuthenticated).mock.calls[0]![0] as {
    predicate: Predicate;
  }[];

let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "reader-schema-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set("fail-on-block", "false");
  inputs.set("policy-json", JSON.stringify({ required_gates: [GATE] }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Write signed rows where the Action reads them; returns the trust to use. */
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

describe("a row carrying a field this kernel version does not define", () => {
  it("is accepted, and the field is dropped from what the Action reads", () => {
    const signed = row((p) => {
      p.future_minor_field = { trials: 5 };
    });
    const verified = read(signed);
    const { future_minor_field: dropped, ...known } =
      signed.predicate as Predicate;
    expect(dropped).toEqual({ trials: 5 });
    expect(verified.statement.predicate).toEqual(known);
    expect(verified.statement.predicate).not.toHaveProperty(
      "future_minor_field",
    );
  });

  it("keeps the exact signed bytes, unknown field included", () => {
    const signed = row((p) => {
      p.future_minor_field = { trials: 5 };
    });
    const verified = read(signed);
    expect(JSON.parse(verified.payloadBytes.toString("utf8"))).toEqual(signed);
  });

  it("leaves every other part of the Statement as it was signed", () => {
    const signed = row((p) => {
      p.future_minor_field = 1;
    });
    const { predicate: _predicate, ...envelope } = read(signed).statement;
    const { predicate: _signedPredicate, ...signedEnvelope } = signed;
    expect(envelope).toEqual(signedEnvelope);
  });

  it("drops unknown keys nested inside known objects too", () => {
    const signed = row((p) => {
      p.coverage = {
        dimensions_evaluated: ["static"],
        dimensions_skipped: ["dynamic"],
        future_coverage_field: "x",
      };
      p.coverage_detail = [
        { id: "static", status: "evaluated", future_detail_field: 1 },
        { id: "dynamic", status: "skipped", skip_reason: "not applicable" },
      ];
    });
    const predicate = read(signed).statement.predicate as Predicate;
    expect(predicate.coverage).toEqual({
      dimensions_evaluated: ["static"],
      dimensions_skipped: ["dynamic"],
    });
    expect(predicate.coverage_detail).toEqual([
      { id: "static", status: "evaluated" },
      { id: "dynamic", status: "skipped", skip_reason: "not applicable" },
    ]);
  });

  it("keeps the open metadata record whole, since the kernel defines it as open", () => {
    const signed = row((p) => {
      p.metadata = { provider: "stub", nested: { later: true } };
      p.future_minor_field = 1;
    });
    const predicate = read(signed).statement.predicate as Predicate;
    expect(predicate.metadata).toEqual({
      provider: "stub",
      nested: { later: true },
    });
  });

  it("reaches an allow decision, and the delegated decision never sees the field", async () => {
    const trust = write([
      row((p) => {
        p.future_minor_field = { trials: 5 };
      }),
    ]);
    await runVerified(trust);
    expect([
      outputs.get("decision"),
      outputs.get("verification-status"),
      reasons(),
    ]).toEqual(["allow", "verified", []]);
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(decidedRows()).toHaveLength(1);
    expect(Object.keys(decidedRows()[0]!.predicate).sort()).toEqual(
      Object.keys(statement().predicate).sort(),
    );
  });

  it("is still refused by the strict writer schema the Action emits with", () => {
    const strict = GateResultV1Schema.safeParse(
      row((p) => {
        p.future_minor_field = 1;
      }).predicate,
    );
    expect(strict.success).toBe(false);
    expect(GateResultV1Schema.safeParse(row().predicate).success).toBe(true);
  });
});

describe("a violation of a field this kernel version does define", () => {
  const violations: Record<string, (p: Predicate) => void> = {
    "a malformed policy_ref": (p) => {
      p.policy_ref = "not-a-sha256-prefixed-ref";
    },
    "a missing commit_sha": (p) => {
      delete p.commit_sha;
    },
    "a commit_sha that is not a commit": (p) => {
      p.commit_sha = "not-a-commit";
    },
    "a gate_reasons that is not an array": (p) => {
      p.gate_reasons = "none";
    },
    "a fail decision with no reason": (p) => {
      p.gate_decision = "fail";
      p.gate_reasons = [];
    },
    "an advisory decision with no severity": (p) => {
      p.gate_decision = "advisory";
      p.gate_reasons = ["advisory only"];
    },
    "coverage without its required arrays": (p) => {
      p.coverage = { future_coverage_field: "x" };
    },
    "a coverage_detail entry naming a dimension coverage does not list": (
      p,
    ) => {
      p.coverage_detail = [{ id: "dynamic", status: "evaluated" }];
    },
  };
  // A value outside a closed enum (gate_decision, advisory_severity,
  // replay_fidelity_level, coverage_detail[].status) is no longer a parse
  // failure: the row is kept, reported and never covered
  // (tests/per-row-reader.test.ts).

  it.each(Object.keys(violations))(
    "still refuses %s as predicate-invalid",
    (name) => {
      expect(refusedAs(row(violations[name]!))).toBe("predicate-invalid");
    },
  );

  it.each(Object.keys(violations))(
    "still refuses %s when an unknown field rides along",
    (name) => {
      expect(
        refusedAs(
          row((p) => {
            violations[name]!(p);
            p.future_minor_field = { trials: 5 };
          }),
        ),
      ).toBe("predicate-invalid");
    },
  );

  it("refuses the whole evidence set and never delegates a decision", async () => {
    const trust = write([
      row((p) => {
        p.policy_ref = "not-a-sha256-prefixed-ref";
        p.future_minor_field = 1;
      }),
    ]);
    await runVerified(trust);
    expect([
      outputs.get("decision"),
      outputs.get("verification-status"),
      outputs.get("verification-failure-class"),
    ]).toEqual(["block", "failed", "predicate-invalid"]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("still requires the subject to bind the known input_hash", () => {
    expect(
      refusedAs(
        row((p) => {
          p.input_hash = `sha256:${"d".repeat(64)}`;
          p.future_minor_field = 1;
        }),
      ),
    ).toBe("subject-binding");
  });
});

describe("an unknown field carries no authority", () => {
  it("cannot turn a failing required gate into a pass", async () => {
    const trust = write([
      row((p) => {
        p.gate_decision = "fail";
        p.gate_reasons = ["synthetic failure"];
        p.gate_decision_override = "pass";
        p.waived = true;
        p.effective_decision = "pass";
      }),
    ]);
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(decidedRows()[0]!.predicate).not.toHaveProperty(
      "gate_decision_override",
    );
    expect(decidedRows()[0]!.predicate.gate_decision).toBe("fail");
  });

  it("cannot stand in for the expected release revision", async () => {
    const trust = write([
      row((p) => {
        p.commit_sha = OTHER;
        p.expected_commit_sha = RELEASE;
        p.release_commit_sha = RELEASE;
      }),
    ]);
    inputs.set("expected-commit-sha", RELEASE);
    inputs.set("require-revision-binding", "true");
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `gate '${GATE}' at index 0 has commit_sha ${OTHER}, not the expected release commit ${RELEASE} (expected-commit-sha)`,
    ]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("cannot stand in for the expected artifact digest", async () => {
    const expected = `sha256:${"d".repeat(64)}`;
    const trust = write([
      row((p) => {
        p.expected_artifact_digest = expected;
        p.artifact_digest = expected;
      }),
    ]);
    inputs.set(
      "expected-artifact-digests",
      JSON.stringify({ [GATE]: expected }),
    );
    inputs.set("require-artifact-binding", "true");
    await runVerified(trust);
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toHaveLength(2);
    expect(reasons()[0]).toContain("has subject digest");
    expect(reasons()[1]).toContain("has input_hash");
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("cannot make an optional row satisfy a required gate", async () => {
    const trust = write(
      [
        row((p) => {
          p.gate_id = "synth-tool:ci:notes";
          p.gate_name = "notes";
          p.satisfies_gate = GATE;
          p.required_gate = GATE;
        }),
      ].map((signed) => {
        signed.subject[0]!.name = "synth-tool:ci:notes";
        return signed;
      }),
    );
    await runVerified(trust);
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons().join(" ")).toContain(GATE);
  });
});

describe("the frozen unknown-later-field control", () => {
  const manifest = JSON.parse(
    readFileSync(join(CONTROLS, "controls.json"), "utf8"),
  ) as { controls: { id: string; needed?: string }[] };

  function useControl() {
    inputs.set(
      "bundle-path",
      join(CONTROLS, "cases", "gap-unknown-later-field", "signed-rows.json"),
    );
    inputs.set(
      "verification-policy-json",
      readFileSync(join(CONTROLS, "config", "trust.json"), "utf8"),
    );
    inputs.set(
      "policy-json",
      readFileSync(join(CONTROLS, "config", "policy.json"), "utf8"),
    );
  }

  it("is recorded as needing an allow", () => {
    expect(
      manifest.controls.find(
        (control) => control.id === "gap-unknown-later-field",
      )!.needed,
    ).toMatch(/^allow:/);
  });

  it("now allows, and the later field is not passed on", async () => {
    useControl();
    await runEnforcingAction();
    expect([
      outputs.get("decision"),
      outputs.get("verification-status"),
      reasons(),
    ]).toEqual(["allow", "verified", []]);
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(decidedRows()).toHaveLength(2);
    for (const decided of decidedRows())
      expect(decided.predicate).not.toHaveProperty("future_minor_field");
  });

  it("still has to match the bound release revision and artifact", async () => {
    useControl();
    inputs.set("expected-commit-sha", OTHER);
    inputs.set("require-revision-binding", "true");
    await runEnforcingAction();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toHaveLength(2);
    for (const reason of reasons())
      expect(reason).toContain(
        `has commit_sha ${RELEASE}, not the expected release commit ${OTHER} (expected-commit-sha)`,
      );
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });
});

describe("the advisory kernel check on evidence the Action did not produce", () => {
  const unsigned = (edit: (p: Predicate) => void) => [row(edit)];

  it("does not count a row for carrying an unknown field", () => {
    expect(
      countKernelInvalidPredicates(
        unsigned((p) => {
          p.future_minor_field = { trials: 5 };
        }),
      ),
    ).toBe(0);
  });

  it("does not count a row for a value this kernel does not know: that row is reported as not covered instead", () => {
    expect(
      countKernelInvalidPredicates(
        unsigned((p) => {
          p.gate_decision = "waived";
        }),
      ),
    ).toBe(0);
  });

  it("still counts a known-field violation, with or without an unknown field", () => {
    expect(
      countKernelInvalidPredicates(
        unsigned((p) => {
          p.policy_ref = "not-a-sha256-prefixed-ref";
        }),
      ),
    ).toBe(1);
    expect(
      countKernelInvalidPredicates(
        unsigned((p) => {
          p.policy_ref = "not-a-sha256-prefixed-ref";
          p.future_minor_field = 1;
        }),
      ),
    ).toBe(1);
  });
});

describe("what the Action itself emits", () => {
  it.each(["scripts/dogfood-bundle.mjs", "ci/emit-evidence.ts"])(
    "%s validates with the strict writer schema, never a reader schema",
    (file) => {
      const source = readFileSync(join(__dirname, "..", file), "utf8");
      expect(source).toContain("GateResultV1Schema");
      expect(source).not.toContain("ReaderSchema");
    },
  );
});
