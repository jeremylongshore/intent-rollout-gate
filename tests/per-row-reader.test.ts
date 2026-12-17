// Evidence is read one row at a time with the kernel per-row readers
// (@intentsolutions/core 0.14.0: readGateResultV1Row and
// readEvidenceBundlePayload), as RFC 017 § 8 asks of a reader:
//
// - an unknown value is never a pass;
// - a row that is not valid is not covered and never counts toward ship;
// - it does not reject the other rows;
// - a Statement of another predicate type is kept and not interpreted.
//
// The run still blocks when such a row is present: the delegated package
// blocks any row it cannot read, and this shell does not loosen that rule.
// A malformed row stays fail-closed exactly as before.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  return {
    ...actual,
    decide: vi.fn(actual.decide),
    decideAuthenticated: vi.fn(actual.decideAuthenticated),
  };
});
import { decide, decideAuthenticated } from "@intentsolutions/rollout-gate";
import { run, runVerified } from "../src/run";
import { verifyRow } from "../src/verification/verify-row";
import { signedFixture } from "./verification-private-fixture";

const GATE = "synth-tool:ci:synth-gate-1";
const OTHER_GATE = "synth-tool:ci:synth-gate-2";
const OTHER_PREDICATE = "https://example.invalid/other-predicate/v1";

type Predicate = Record<string, unknown>;
type Row = ReturnType<typeof statement>;

/** A valid passing gate-result row, edited before it is signed. */
function row(edit: (predicate: Predicate) => void = () => {}, gate = GATE) {
  const base: Row = statement();
  base.subject[0]!.name = gate;
  (base.predicate as Predicate).gate_id = gate;
  edit(base.predicate as Predicate);
  return base;
}

/** A well-formed Statement of a predicate type this Action does not read. */
function otherPredicate() {
  return {
    ...statement(),
    predicateType: OTHER_PREDICATE,
    predicate: { verdict: "pass", gate_id: GATE },
  };
}

/** Unknown values in each closed member, each on an otherwise passing row. */
const UNKNOWN: Record<string, [(p: Predicate) => void, string]> = {
  gate_decision: [
    (p) => {
      p.gate_decision = "waived";
    },
    "predicate.gate_decision",
  ],
  advisory_severity: [
    (p) => {
      p.advisory_severity = "critical";
    },
    "predicate.advisory_severity",
  ],
  replay_fidelity_level: [
    (p) => {
      p.replay_fidelity_level = "RF-9";
    },
    "predicate.replay_fidelity_level",
  ],
  "coverage_detail[].status": [
    (p) => {
      p.coverage_detail = [{ id: "static", status: "assumed" }];
    },
    "predicate.coverage_detail.0.status",
  ],
};

const reasons = () => JSON.parse(outputs.get("reasons") ?? "[]") as string[];
const decidedRows = (fn: typeof decide) =>
  vi.mocked(fn).mock.calls[0]![0] as Row[];

let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  dir = mkdtempSync(join(tmpdir(), "per-row-reader-"));
  inputs.set("bundle-path", join(dir, "rows.json"));
  inputs.set("fail-on-block", "false");
  inputs.set("policy-json", JSON.stringify({ required_gates: [GATE] }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Sign rows with one key, write them where the Action reads them. */
function writeSigned(rows: unknown[]) {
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

/** Write unsigned rows for the raw compatibility path. */
function writeRaw(rows: unknown[]) {
  writeFileSync(inputs.get("bundle-path")!, JSON.stringify(rows));
}

describe("a row with a value this kernel does not know", () => {
  it.each(Object.keys(UNKNOWN))(
    "in %s authenticates, and the row is kept as signed",
    (member) => {
      const signed = row(UNKNOWN[member]![0]);
      const fixture = signedFixture(signed);
      const verified = verifyRow(JSON.stringify(fixture.bundle), fixture.trust);
      expect(verified.statement).toEqual(signed);
    },
  );

  it.each(Object.keys(UNKNOWN))(
    "in %s never yields ship on a required gate, and is reported with its finding",
    async (member) => {
      const [edit, path] = UNKNOWN[member]!;
      await runVerified(writeSigned([row(edit)]));
      expect(outputs.get("verification-status")).toBe("verified");
      expect(outputs.get("decision")).toBe("block");
      expect(reasons()[0]).toBe(
        `row 0 is not valid for this kernel: ${path} (UNKNOWN_VALUE) holds a value this kernel does not know; the row is not covered and never a pass`,
      );
      // Not covered: the delegated decision never sees the row, so the
      // required gate it claims has no row.
      expect(decidedRows(decideAuthenticated)).toEqual([]);
      expect(warning).toHaveBeenCalledWith(reasons()[0]);
    },
  );

  it("never yields ship on the raw compatibility path either", async () => {
    writeRaw([row(UNKNOWN.advisory_severity![0])]);
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()[0]).toContain("row 0 is not valid for this kernel");
    expect(decidedRows(decide)).toEqual([]);
  });

  it("cannot be outvoted by a passing row for the same gate", async () => {
    await runVerified(writeSigned([row(), row(UNKNOWN.gate_decision![0])]));
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "row 1 is not valid for this kernel: predicate.gate_decision (UNKNOWN_VALUE) holds a value this kernel does not know; the row is not covered and never a pass",
    ]);
  });

  it("still blocks when it matches no required gate and unknown gates are allowed", async () => {
    // Not looser than before: the delegated package blocks any row it
    // cannot read, so this shell does not let an unreadable row slide.
    await runVerified(
      writeSigned([row(), row(UNKNOWN.advisory_severity![0], OTHER_GATE)]),
    );
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toHaveLength(1);
    expect(reasons()[0]).toMatch(/^row 1 is not valid for this kernel/);
  });

  it("never echoes the unknown value into the public reasons", async () => {
    await runVerified(
      writeSigned([
        row((p) => {
          p.gate_decision = "**see https://attacker.invalid**";
        }),
      ]),
    );
    expect(reasons().join(" ")).not.toContain("attacker.invalid");
  });
});

describe("a mixed bundle", () => {
  it("is read row by row: each kind of row keeps its own outcome", async () => {
    const valid = row();
    await runVerified(
      writeSigned([
        valid,
        row(UNKNOWN.replay_fidelity_level![0], OTHER_GATE),
        otherPredicate(),
      ]),
    );
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "row 1 is not valid for this kernel: predicate.replay_fidelity_level (UNKNOWN_VALUE) holds a value this kernel does not know; the row is not covered and never a pass",
      `row 2 is a statement of another predicate type '${OTHER_PREDICATE}': it is kept, not interpreted, not covered, and never a pass`,
    ]);
    // The valid row is still read and evaluated on its own: it alone reaches
    // the delegated decision, which passes its required gate.
    expect(decideAuthenticated).toHaveBeenCalledOnce();
    expect(decidedRows(decideAuthenticated)).toEqual([valid]);
    const result = vi.mocked(decideAuthenticated).mock.results[0]!.value as {
      decision: string;
    };
    expect(result.decision).toBe("allow");
  });

  it("leaves a required gate uncovered when only a not-valid row claims it", async () => {
    await runVerified(
      writeSigned([
        row(() => {}, OTHER_GATE),
        row(UNKNOWN["coverage_detail[].status"]![0]),
      ]),
    );
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()[0]).toMatch(/^row 1 is not valid for this kernel/);
    // The delegated package's own coverage rule names the uncovered gate.
    expect(reasons().slice(1).join(" ")).toContain(GATE);
    expect(decidedRows(decideAuthenticated)).toHaveLength(1);
  });

  it("keeps another-predicate statements out of the decision on the raw path", async () => {
    const valid = row();
    writeRaw([valid, otherPredicate()]);
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `row 1 is a statement of another predicate type '${OTHER_PREDICATE}': it is kept, not interpreted, not covered, and never a pass`,
    ]);
    expect(decidedRows(decide)).toEqual([valid]);
  });

  it("keeps the v1 container form when rows are removed", async () => {
    const valid = row();
    writeFileSync(
      inputs.get("bundle-path")!,
      JSON.stringify({
        bundle_format: "json-array",
        rows: [valid, row(UNKNOWN.gate_decision![0], OTHER_GATE)],
      }),
    );
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(vi.mocked(decide).mock.calls[0]![0]).toEqual({
      bundle_format: "json-array",
      rows: [valid],
    });
  });

  it("does not hide a non-printable predicate type behind the echo", async () => {
    writeRaw([row(), { ...otherPredicate(), predicateType: "x\n**y**" }]);
    await run();
    expect(reasons()[0]).toContain("'<malformed>'");
  });
});

describe("a malformed row", () => {
  const malformed = () =>
    row((p) => {
      p.policy_ref = "not-a-sha256-prefixed-ref";
    });

  it("still refuses the whole signed evidence set as predicate-invalid", async () => {
    await runVerified(writeSigned([row(), malformed()]));
    expect([
      outputs.get("decision"),
      outputs.get("verification-status"),
      outputs.get("verification-failure-class"),
      reasons(),
    ]).toEqual([
      "block",
      "failed",
      "predicate-invalid",
      [
        "Evidence authentication or signed artifact format failed (predicate-invalid at row 1)",
      ],
    ]);
    expect(decideAuthenticated).not.toHaveBeenCalled();
  });

  it("still refuses when it also carries an unknown value", () => {
    // The open-values read fails first, so the row is malformed, not merely
    // not valid: an unknown value never softens a malformed row.
    const signed = row((p) => {
      p.policy_ref = "not-a-sha256-prefixed-ref";
      p.gate_decision = "waived";
    });
    const fixture = signedFixture(signed);
    expect(() =>
      verifyRow(JSON.stringify(fixture.bundle), fixture.trust),
    ).toThrow(expect.objectContaining({ failureClass: "predicate-invalid" }));
  });

  it("still reaches the delegated decision on the raw path, which blocks it", async () => {
    writeRaw([row(), malformed()]);
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(decidedRows(decide)).toHaveLength(2);
    expect(reasons().join(" ")).not.toContain("not valid for this kernel");
  });
});

// @intentsolutions/rollout-gate 2.5.0 reads rows the same way and, compared
// with 2.4.0, decides `allow` for exactly two inputs that used to block: a
// not-valid row for a gate the policy does not require, and a statement of
// another predicate type, each beside valid passing required gates. This
// Action removes both kinds before it delegates and blocks with its own
// reason, so through the Action they still block. Each test first pins that
// the bundled package alone would allow the full input, then proves the
// Action blocks it, so a later change to either side fails here.
describe("inputs the bundled decision package alone would allow", () => {
  const policy = { required_gates: [GATE], allow_unknown_gates: true };
  let actual: typeof import("@intentsolutions/rollout-gate");
  beforeEach(async () => {
    actual = await vi.importActual("@intentsolutions/rollout-gate");
    inputs.set("policy-json", JSON.stringify(policy));
  });

  it("a not-valid row for a gate the policy does not require still blocks", async () => {
    const valid = row();
    const rows = [valid, row(UNKNOWN.gate_decision![0], OTHER_GATE)];
    expect(actual.decideAuthenticated(rows, policy).decision).toBe("allow");
    expect(actual.decide(rows, policy).decision).toBe("allow");

    await runVerified(writeSigned(rows));
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      "row 1 is not valid for this kernel: predicate.gate_decision (UNKNOWN_VALUE) holds a value this kernel does not know; the row is not covered and never a pass",
    ]);
    expect(decidedRows(decideAuthenticated)).toEqual([valid]);
  });

  it("a statement of another predicate type still blocks", async () => {
    const valid = row();
    const rows = [valid, otherPredicate()];
    expect(actual.decideAuthenticated(rows, policy).decision).toBe("allow");
    expect(actual.decide(rows, policy).decision).toBe("allow");

    await runVerified(writeSigned(rows));
    expect(outputs.get("verification-status")).toBe("verified");
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toEqual([
      `row 1 is a statement of another predicate type '${OTHER_PREDICATE}': it is kept, not interpreted, not covered, and never a pass`,
    ]);
    expect(decidedRows(decideAuthenticated)).toEqual([valid]);
  });

  it("both, on the raw compatibility path, still block", async () => {
    const valid = row();
    const rows = [
      valid,
      row(UNKNOWN.advisory_severity![0], OTHER_GATE),
      otherPredicate(),
    ];
    expect(actual.decide(rows, policy).decision).toBe("allow");

    writeRaw(rows);
    await run();
    expect(outputs.get("decision")).toBe("block");
    expect(reasons()).toHaveLength(2);
    expect(decidedRows(decide)).toEqual([valid]);
  });
});
