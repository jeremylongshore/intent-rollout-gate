/**
 * intent-rollout-gate — GitHub Action shell wiring.
 *
 * THIN SHELL by design (Blueprint A; DR-002 § 6.1): every rollout decision is
 * delegated to the published `@intentsolutions/rollout-gate` package. This
 * file contains ONLY:
 *   - action input reading + validation (exactly-one policy source, etc.)
 *   - file I/O (bundle + policy files)
 *   - output + step-summary rendering
 *   - exit-code wiring (`fail-on-block` / legacy `dry-run`)
 *
 * No gate semantics, no predicate evaluation, no policy interpretation is
 * re-implemented here. FAIL CLOSED: any wiring failure produces a `block`
 * decision rather than a silent pass.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as core from "@actions/core";
import {
  decide,
  decideAuthenticated,
  parsePolicy,
  type DecideResult,
  type RolloutPolicy,
} from "@intentsolutions/rollout-gate";
import {
  GATE_RESULT_V1_URI,
  SKILL_REFINER_PASS_V1_URI,
} from "@intentsolutions/core";
import { SkillRefinerPassV1Schema } from "@intentsolutions/core/validators/v1";
import {
  readGateResultV1Row,
  type GateResultV1ReadFinding,
} from "@intentsolutions/core/validators/v1/gate-result-v1";
import { readEvidenceBundlePayload } from "@intentsolutions/core/validators/v1/evidence-statement";
import { renderSummary, type RefinerAdvisoryRow } from "./summary";
import { validateSkillPromotionBinding } from "./skill-promotion";
import { phase, phaseAsync, VerificationFailure } from "./verification/failure";
import { loadTrustedPolicy } from "./verification/trusted-loader";
import { readSignedArtifacts } from "./verification/read-artifacts";
import { verifyArtifactSet } from "./verification/verify-artifacts";
import type { RowTrustPolicy } from "./verification/verify-row";

export { validateSkillPromotionBinding } from "./skill-promotion";

/**
 * Re-exported so existing wiring + tests keep importing `renderSummary` from
 * this module. The implementation lives in `./summary` (iar-summary-renderer
 * Option C carve-out): the step-summary markdown renderer is its own pure,
 * directly-unit-tested module, while this shell owns the actual
 * `$GITHUB_STEP_SUMMARY` write + exit wiring in `conclude()`.
 */
export { renderSummary };

/**
 * The only predicate URI this shell supports (Evidence Bundle SPEC R17).
 *
 * SINGLE SOURCE OF TRUTH: re-exported verbatim from the canonical contracts
 * kernel `@intentsolutions/core` (`GATE_RESULT_V1_URI`). This was previously a
 * hand-rolled local string constant — the only local copy of a kernel-owned
 * artifact in this shell. Aliased here so existing wiring + tests keep their
 * name while the value comes from the kernel (drift-proof).
 */
export const SUPPORTED_PREDICATE_URI = GATE_RESULT_V1_URI;

/**
 * The ADVISORY predicate URI this shell recognizes for enrichment-only display
 * (bead r8ir.1). skill-refiner-pass/v1 rows are surfaced in the step-summary but
 * NEVER influence the ship/no-ship decision. Re-exported VERBATIM from the
 * canonical kernel `@intentsolutions/core` (no local string copy) so the value
 * tracks the kernel and can never drift.
 */
export const ADVISORY_REFINER_PASS_URI = SKILL_REFINER_PASS_V1_URI;

/** The audit-harness row that binds a generic report to its exact bytes. */
const REPORT_LINEAGE_GATE_ID = "audit-harness:ci:report-lineage";
const REPORT_SCHEMAS = new Set([
  "j-rig/unified-report/v1",
  "j-rig/suite-report/v1",
]);
const REPORT_COUNT_KEYS = [
  "cell_count",
  "attempted_runs",
  "completed_runs",
  "active_runs",
  "harness_failure_count",
  "graded_runs",
  "ungraded_completed_runs",
  "pass_count",
  "fail_count",
] as const;

type GraderIdentity = {
  grader_id: string;
  grader_version: string;
  grader_snapshot_sha256: string;
};

function readGraderIdentity(value: unknown): GraderIdentity | null {
  if (value === null || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.grader_id !== "string" ||
    typeof candidate.grader_version !== "string" ||
    typeof candidate.grader_snapshot_sha256 !== "string"
  ) {
    return null;
  }
  return {
    grader_id: candidate.grader_id,
    grader_version: candidate.grader_version,
    grader_snapshot_sha256: candidate.grader_snapshot_sha256,
  };
}

function readReportCounts(value: unknown): Record<string, number> | null {
  if (value === null || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const key of REPORT_COUNT_KEYS) {
    const count = candidate[key];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      return null;
    }
    counts[key] = count;
  }
  return counts;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Extract the row array from an Evidence Bundle in either supported wire form —
 * the v2 plain-array `EvidenceBundlePayload` or the v1 `{ rows: [...] }`
 * container — WITHOUT interpreting the rows. Returns `null` for any shape that
 * is neither (so callers can no-op safely). Never throws.
 *
 * Shared by `countKernelInvalidPredicates`, `extractRefinerPassRows`, and
 * `stripRefinerPassRows` so all three agree on "what counts as a bundle".
 */
function bundleRows(bundle: unknown): unknown[] | null {
  if (Array.isArray(bundle)) {
    return bundle; // v2 plain-array EvidenceBundlePayload
  }
  if (
    bundle !== null &&
    typeof bundle === "object" &&
    Array.isArray((bundle as { rows?: unknown }).rows)
  ) {
    return (bundle as { rows: unknown[] }).rows; // v1 legacy container
  }
  return null;
}

/**
 * A `require-*-binding` switch is on unless it is empty or an explicit
 * `false`. Like `fail-on-block`, an unrecognised value fails closed: a typo
 * turns the requirement on, never off.
 */
export function bindingRequired(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "false";
}

/** Echo an evidence value only when it has the expected shape. */
function shown(value: unknown, pattern: RegExp): string {
  if (value === undefined || value === null) return "<missing>";
  return typeof value === "string" && pattern.test(value)
    ? value
    : "<malformed>";
}

/** gate-result/v1 rows of a bundle, each with its index and predicate body. */
function gateResultRows(bundle: unknown): {
  index: number;
  row: Record<string, unknown>;
  predicate: Record<string, unknown> | null;
  gateId: string;
}[] {
  const out = [];
  for (const [index, row] of (bundleRows(bundle) ?? []).entries()) {
    if (!isRowOfType(row, GATE_RESULT_V1_URI)) continue;
    const body = (row as { predicate?: unknown }).predicate;
    const predicate =
      body !== null && typeof body === "object"
        ? (body as Record<string, unknown>)
        : null;
    out.push({
      index,
      row: row as Record<string, unknown>,
      predicate,
      gateId: predicate === null ? "<unknown>" : String(predicate.gate_id),
    });
  }
  return out;
}

/**
 * Bind every gate-result/v1 row to the revision being released.
 *
 * Signature verification proves who produced a row and that its subject
 * matches its own predicate, but not that the row describes THIS release: a
 * valid, passing row from another revision would otherwise be accepted. When
 * `expected-commit-sha` is supplied (typically `${{ github.sha }}` from
 * protected workflow configuration), every gate-result/v1 row must carry
 * exactly that full 40-character commit SHA. Abbreviated row SHAs are refused
 * because they are ambiguous. Empty input keeps the unchanged decision path,
 * unless the caller set `require-revision-binding`: then a missing expected
 * revision is itself a refusal, so a first-party production workflow cannot
 * lose the binding to an empty expression.
 *
 * The expected value comes only from the caller's input. Nothing a row says
 * about itself, in its predicate or its metadata, can supply or replace it.
 *
 * Like report binding, this is invocation-context wiring, not rollout algebra:
 * the expected revision is a property of the run, so it does not belong in the
 * reusable policy delegated to `@intentsolutions/rollout-gate`.
 */
export function validateRevisionBinding(
  bundle: unknown,
  expectedCommitSha: string,
  required = false,
): string[] {
  if (expectedCommitSha === "") {
    return required
      ? [
          "expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied",
        ]
      : [];
  }
  const expected = expectedCommitSha.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(expected)) {
    return ["expected-commit-sha must be a full 40-character hex commit SHA"];
  }
  const reasons: string[] = [];
  for (const { index, predicate, gateId } of gateResultRows(bundle)) {
    const commit = predicate?.commit_sha;
    if (commit !== expected) {
      reasons.push(
        `gate '${gateId}' at index ${index} has commit_sha ` +
          `${typeof commit === "string" ? commit : "<missing>"}, not the ` +
          `expected release commit ${expected} (expected-commit-sha)`,
      );
    }
  }
  return reasons;
}

const ARTIFACT_DIGEST = /^sha256:[0-9a-f]{64}$/;
const MAX_EXPECTED_DIGESTS_BYTES = 64 * 1024;
const EXPECTED_DIGESTS_SHAPE =
  "expected-artifact-digests must be a JSON object that maps at least one " +
  "exact gate ID to a sha256:<64 hex> digest";

/** Parse the protected `expected-artifact-digests` input; null when invalid. */
function parseExpectedDigests(input: string): Map<string, string> | null {
  if (Buffer.byteLength(input) > MAX_EXPECTED_DIGESTS_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const expected = new Map<string, string>();
  for (const [gateId, digest] of Object.entries(parsed)) {
    if (gateId === "" || typeof digest !== "string") return null;
    const normalized = digest.toLowerCase();
    if (!ARTIFACT_DIGEST.test(normalized)) return null;
    expected.set(gateId, normalized);
  }
  return expected.size === 0 ? null : expected;
}

/**
 * Bind named gates to the artifact being released.
 *
 * Each gate hashes what it evaluated (`input_hash`, repeated as the subject
 * digest), and different gates evaluate different bytes: a package, a report,
 * a source tree. There is therefore no single release digest to hold every row
 * to. `expected-artifact-digests` is a JSON object from protected workflow
 * configuration that maps exact gate IDs to the sha256 digest that gate must
 * have evaluated, for example the digest of the package being published.
 *
 * For every listed gate: at least one row must be present, and each of its
 * rows must carry that digest both as the subject digest and as `input_hash`.
 * A passing, validly signed row about other bytes is refused, with a reason
 * naming the field. Gates that are not listed are not artifact-bound. Empty
 * input keeps the unchanged decision path, unless the caller set
 * `require-artifact-binding`.
 *
 * The expected digests come only from the caller's input, never from a row.
 * This is invocation-context wiring, not rollout algebra.
 */
export function validateArtifactBinding(
  bundle: unknown,
  expectedArtifactDigests: string,
  required = false,
): string[] {
  if (expectedArtifactDigests === "") {
    return required
      ? [
          "expected-artifact-digests is required by require-artifact-binding, but no expected artifact digest was supplied",
        ]
      : [];
  }
  const expected = parseExpectedDigests(expectedArtifactDigests);
  if (expected === null) return [EXPECTED_DIGESTS_SHAPE];

  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const { index, row, predicate, gateId } of gateResultRows(bundle)) {
    const digest = expected.get(gateId);
    if (digest === undefined) continue;
    seen.add(gateId);
    const subjects = Array.isArray(row.subject) ? row.subject : [];
    const named = subjects.filter(
      (subject: unknown) =>
        subject !== null &&
        typeof subject === "object" &&
        (subject as { name?: unknown }).name === gateId,
    ) as { digest?: unknown }[];
    const subjectDigests = named.map((subject) =>
      subject.digest !== null && typeof subject.digest === "object"
        ? (subject.digest as { sha256?: unknown }).sha256
        : undefined,
    );
    const expectedHex = digest.slice("sha256:".length);
    if (
      subjectDigests.length === 0 ||
      subjectDigests.some((value) => value !== expectedHex)
    ) {
      const actual = subjectDigests.find((value) => value !== expectedHex);
      reasons.push(
        `gate '${gateId}' at index ${index} has subject digest ` +
          `${subjectDigests.length === 0 ? "<missing>" : shown(actual, /^[0-9a-f]{64}$/)}, ` +
          `not the expected artifact digest ${expectedHex} (expected-artifact-digests)`,
      );
    }
    const inputHash = predicate?.input_hash;
    if (inputHash !== digest) {
      reasons.push(
        `gate '${gateId}' at index ${index} has input_hash ` +
          `${shown(inputHash, ARTIFACT_DIGEST)}, not the expected artifact ` +
          `digest ${digest} (expected-artifact-digests)`,
      );
    }
  }
  for (const gateId of expected.keys()) {
    if (!seen.has(gateId)) {
      reasons.push(
        `expected-artifact-digests names gate '${gateId}', but the evidence ` +
          `has no gate-result/v1 row for it`,
      );
    }
  }
  return reasons;
}

/**
 * Bind an optional generic report file to its audit-harness Evidence Bundle row.
 *
 * This is provenance wiring, not rollout algebra: the actual allow/block
 * decision remains delegated to `decide()`. When `report-path` is supplied,
 * promotion is refused unless the exact report bytes are represented by one
 * passing `audit-harness:ci:report-lineage` row carrying the producer's
 * deterministic metadata contract. Existing skill-only callers leave this
 * input empty and take the unchanged decision path.
 */
export function validateReportBinding(
  bundle: unknown,
  reportPath: string,
  auditManifestPath = "",
): string[] {
  if (reportPath === "") {
    return auditManifestPath === ""
      ? []
      : ["audit-manifest-path requires report-path"];
  }

  let reportBytes: Buffer;
  let report: unknown;
  try {
    reportBytes = readFileSync(reportPath);
    report = JSON.parse(reportBytes.toString("utf8")) as unknown;
  } catch {
    return ["report-path must be a readable, valid JSON report"];
  }

  if (
    report === null ||
    typeof report !== "object" ||
    !REPORT_SCHEMAS.has(String((report as { schema?: unknown }).schema))
  ) {
    return [
      "report-path must contain a supported j-rig unified or suite report",
    ];
  }

  const reportSchema = (report as { schema: string }).schema;
  if (reportSchema === "j-rig/suite-report/v1" && auditManifestPath === "") {
    return [
      "suite report promotion requires audit-manifest-path to bind the verified source",
    ];
  }
  if (reportSchema === "j-rig/unified-report/v1" && auditManifestPath !== "") {
    return ["audit-manifest-path is only valid with j-rig/suite-report/v1"];
  }
  const reportProjection =
    reportSchema === "j-rig/suite-report/v1"
      ? (report as { report?: unknown }).report
      : report;
  if (
    reportProjection === null ||
    typeof reportProjection !== "object" ||
    !Array.isArray((reportProjection as { runs?: unknown }).runs) ||
    (reportProjection as { runs: unknown[] }).runs.length === 0
  ) {
    return [
      "report-path must contain at least one projected Run before promotion",
    ];
  }

  const reportGrader = readGraderIdentity(
    (reportProjection as { grader?: unknown }).grader,
  );
  if (reportGrader === null) {
    return ["report-path is missing the selected Grader identity"];
  }
  const reportCounts = readReportCounts(
    (reportProjection as { summary?: unknown }).summary,
  );
  if (reportCounts === null) {
    return ["report-path is missing deterministic Run counts in summary"];
  }

  let inputBytes = reportBytes;
  if (auditManifestPath !== "") {
    let manifestBytes: Buffer;
    try {
      manifestBytes = readFileSync(auditManifestPath);
      JSON.parse(manifestBytes.toString("utf8"));
    } catch {
      return ["audit-manifest-path must be a readable JSON audit manifest"];
    }
    inputBytes = Buffer.concat([reportBytes, Buffer.from("\0"), manifestBytes]);
  }
  const expectedInputHash = `sha256:${createHash("sha256").update(inputBytes).digest("hex")}`;
  const rows = bundleRows(bundle);
  if (rows === null) {
    return ["report-path requires a valid Evidence Bundle"];
  }

  const lineageRows = rows.filter((row) => {
    if (row === null || typeof row !== "object") return false;
    const predicate = (row as { predicate?: unknown }).predicate;
    return (
      (row as { predicateType?: unknown }).predicateType ===
        SUPPORTED_PREDICATE_URI &&
      predicate !== null &&
      typeof predicate === "object" &&
      (predicate as { gate_id?: unknown }).gate_id === REPORT_LINEAGE_GATE_ID
    );
  });
  if (lineageRows.length !== 1) {
    return [
      `report-path requires exactly one ${REPORT_LINEAGE_GATE_ID} Evidence Bundle row (found ${lineageRows.length})`,
    ];
  }

  const predicate = (lineageRows[0] as { predicate: Record<string, unknown> })
    .predicate;
  if (predicate.gate_decision !== "pass") {
    return [
      `report-lineage gate must pass before report promotion (got ${String(predicate.gate_decision ?? "missing")})`,
    ];
  }
  if (predicate.input_hash !== expectedInputHash) {
    return ["report-lineage input_hash does not match report-path bytes"];
  }

  const subjects = (lineageRows[0] as { subject?: unknown }).subject;
  const expectedSubjectDigest = expectedInputHash.slice("sha256:".length);
  if (
    !Array.isArray(subjects) ||
    !subjects.some((subject) => {
      if (subject === null || typeof subject !== "object") return false;
      const digest = (subject as { digest?: unknown }).digest;
      return (
        digest !== null &&
        typeof digest === "object" &&
        (digest as { sha256?: unknown }).sha256 === expectedSubjectDigest
      );
    })
  ) {
    return ["report-lineage subject digest does not match report-path bytes"];
  }

  const metadata = predicate.metadata;
  if (metadata === null || typeof metadata !== "object") {
    return ["report-lineage row is missing deterministic validator metadata"];
  }
  const metadataRecord = metadata as Record<string, unknown>;
  if (metadataRecord.validator !== "audit-harness-report-lineage-v1") {
    return [
      "report-lineage row was not produced by audit-harness-report-lineage-v1",
    ];
  }
  if (metadataRecord.report_schema !== reportSchema) {
    return ["report-lineage report_schema does not match report-path"];
  }
  const lineageGrader = readGraderIdentity(metadataRecord.selected_grader);
  if (lineageGrader === null) {
    return ["report-lineage row is missing the selected Grader identity"];
  }
  if (
    lineageGrader.grader_id !== reportGrader.grader_id ||
    lineageGrader.grader_version !== reportGrader.grader_version ||
    lineageGrader.grader_snapshot_sha256 !== reportGrader.grader_snapshot_sha256
  ) {
    return ["report-lineage Grader identity does not match report-path"];
  }
  const lineageCounts = readReportCounts(metadataRecord.run_counts);
  if (lineageCounts === null) {
    return ["report-lineage row is missing deterministic Run counts"];
  }
  for (const key of REPORT_COUNT_KEYS) {
    if (lineageCounts[key] !== reportCounts[key]) {
      return [`report-lineage ${key} does not match report-path summary`];
    }
  }
  const sampleBalance = metadataRecord.sample_balance;
  if (
    sampleBalance === null ||
    typeof sampleBalance !== "object" ||
    (sampleBalance as { duplicate_sample_index_count?: unknown })
      .duplicate_sample_index_count !== 0
  ) {
    return ["report-lineage sample-balance metadata is not clean"];
  }
  if (
    reportSchema === "j-rig/suite-report/v1" &&
    metadataRecord.source_verified !== true
  ) {
    return ["suite report promotion requires a verified audit-manifest source"];
  }

  return [];
}

/** Narrow: is this row a statement whose predicateType is the given URI? */
function isRowOfType(row: unknown, uri: string): boolean {
  return (
    row !== null &&
    typeof row === "object" &&
    (row as { predicateType?: unknown }).predicateType === uri
  );
}

/**
 * OPTIONAL kernel-side narrowing (cab3): read every consumed gate-result
 * predicate body with the kernel per-row reader (`readGateResultV1Row` from
 * `@intentsolutions/core`): the rows were produced by someone else, so a field
 * added by a later kernel revision is not a defect, while every known field is
 * still checked. This is ADVISORY only — it never changes the ship/no-ship
 * decision (that stays 100% delegated to `@intentsolutions/rollout-gate`). It
 * exists so a structurally-malformed predicate body that the decision package
 * happens to tolerate is still surfaced as a `core.warning`, keeping the kernel
 * the single source of truth for "what a valid gate-result/v1 body looks like".
 *
 * Returns the count of MALFORMED predicate bodies. A body the reader marks
 * `not_valid` (an unknown value in a closed member) is not counted here: it is
 * reported by {@link readUncoveredRows} and never covered. Defensive by
 * design: any unexpected bundle shape yields 0 (never throws) so this advisory
 * pass can never break the fail-closed decision path.
 */
export function countKernelInvalidPredicates(bundle: unknown): number {
  const rows = bundleRows(bundle);
  if (rows === null) {
    return 0;
  }

  let invalid = 0;
  for (const row of rows) {
    if (!isRowOfType(row, SUPPORTED_PREDICATE_URI)) {
      continue; // not a gate-result/v1 row — not this validator's concern
    }
    const predicate = (row as { predicate?: unknown }).predicate;
    if (readGateResultV1Row(predicate).status === "malformed") {
      invalid += 1;
    }
  }
  return invalid;
}

/**
 * A Statement the kernel reader keeps but this gate cannot count (RFC 017 § 8):
 * a gate-result/v1 row with a value this kernel does not know (`not_valid`), or
 * a well-formed Statement of a predicate type this Action does not interpret
 * (`other_predicate`; the advisory skill-refiner-pass/v1 type keeps its own
 * handling and is not listed).
 */
export interface UncoveredRow {
  index: number;
  status: "not_valid" | "other_predicate";
  predicateType: string | undefined;
  findings: readonly GateResultV1ReadFinding[];
}

/**
 * Read the bundle one Statement at a time with the kernel's
 * `readEvidenceBundlePayload` and return the rows that are not covered. A
 * malformed row is NOT returned: it keeps its existing fail-closed handling
 * (a verification refusal on the enforcing path, a schema-invalid block from
 * the delegated decision on the raw path). Never throws.
 */
export function readUncoveredRows(bundle: unknown): UncoveredRow[] {
  const rows = bundleRows(bundle);
  if (rows === null) return [];
  const out: UncoveredRow[] = [];
  for (const read of readEvidenceBundlePayload(rows).rows) {
    if (
      read.status === "not_valid" ||
      (read.status === "other_predicate" &&
        read.predicate_type !== ADVISORY_REFINER_PASS_URI)
    )
      out.push({
        index: read.index,
        status: read.status,
        predicateType: read.predicate_type,
        findings: read.findings,
      });
  }
  return out;
}

/** A predicate type is echoed only when it looks like a plain URI. */
const SHOWN_PREDICATE_TYPE = /^[A-Za-z0-9][A-Za-z0-9+.:/_~%#?=&-]{0,199}$/;

/**
 * The blocking reason for one uncovered row. It names the row, the member path
 * and the kernel rule, never the unknown value itself: the value is evidence
 * content, and this text reaches a public step summary.
 */
export function uncoveredReason(row: UncoveredRow): string {
  if (row.status === "other_predicate") {
    return (
      `row ${row.index} is a statement of another predicate type ` +
      `'${shown(row.predicateType, SHOWN_PREDICATE_TYPE)}': it is kept, not ` +
      `interpreted, not covered, and never a pass`
    );
  }
  const members = row.findings
    .map((finding) => `${finding.path.join(".")} (${finding.rule})`)
    .join(", ");
  return (
    `row ${row.index} is not valid for this kernel: ${members} holds a value ` +
    `this kernel does not know; the row is not covered and never a pass`
  );
}

/** The bundle without the given row indexes, in the same wire form. */
function withoutRows(bundle: unknown, drop: ReadonlySet<number>): unknown {
  const keep = (_row: unknown, index: number) => !drop.has(index);
  if (Array.isArray(bundle)) return bundle.filter(keep);
  const container = bundle as { rows: unknown[] };
  return { ...container, rows: container.rows.filter(keep) };
}

/**
 * ADVISORY enrichment (bead r8ir.1): extract every VALID skill-refiner-pass/v1
 * predicate body from the incoming bundle, projected down to the display fields
 * the step-summary renders.
 *
 * Each candidate row (matched by the kernel `SKILL_REFINER_PASS_V1_URI`) is run
 * through the kernel `SkillRefinerPassV1Schema` — the single source of truth for
 * "what a valid skill-refiner-pass/v1 body looks like". A row whose body FAILS
 * kernel validation is silently DROPPED, never surfaced and never a hard fail:
 * this is advisory enrichment, so a malformed refiner row must degrade to
 * "nothing to show" rather than block the job.
 *
 * Defensive by design: any unexpected bundle/row shape yields `[]` (never
 * throws) so this advisory pass can never perturb the fail-closed decision path.
 */
export function extractRefinerPassRows(bundle: unknown): RefinerAdvisoryRow[] {
  const rows = bundleRows(bundle);
  if (rows === null) {
    return [];
  }

  const out: RefinerAdvisoryRow[] = [];
  for (const row of rows) {
    if (!isRowOfType(row, ADVISORY_REFINER_PASS_URI)) {
      continue; // not a skill-refiner-pass/v1 row
    }
    const predicate = (row as { predicate?: unknown }).predicate;
    const parsed = SkillRefinerPassV1Schema.safeParse(predicate);
    if (!parsed.success) {
      continue; // malformed refiner-pass body → dropped (advisory, never a fail)
    }
    const body = parsed.data;
    // The Rekor reference is envelope-time metadata — it lives on the STATEMENT
    // (sibling to `predicate`), NOT in the signed determinant body (which is
    // `.strict()` and carries no timestamp/log fields per the kernel spec).
    // An absent index does not identify a log or a signing environment.
    const stmtRekor = (row as { rekor_log_index?: unknown }).rekor_log_index;
    const rekorRef =
      typeof stmtRekor === "number" &&
      Number.isSafeInteger(stmtRekor) &&
      stmtRekor >= 0
        ? String(stmtRekor)
        : null;
    out.push({
      verdict: body.verdict,
      skillVersionId: body.skill_version_id,
      behavioralDelta: body.behavioral_delta,
      rekorRef,
    });
  }
  return out;
}

/**
 * Return a copy of the bundle with every skill-refiner-pass/v1 row REMOVED, so
 * the gate-result-only remainder is what reaches `@intentsolutions/rollout-gate`
 * `decide()`.
 *
 * This is what makes the advisory enrichment VERDICT-INVARIANT by construction:
 * `decide()`'s `EvidenceStatementSchema` is `.strict()` on
 * `predicateType: gate-result/v1`, so a skill-refiner-pass row reaching it would
 * be scored schema-invalid → blocking. Stripping the refiner rows here means the
 * decision engine sees the EXACT same gate-result rows whether or not any
 * refiner-pass rows were present — the refiner rows can only ever add a
 * read-only summary section, never flip ship→no-ship.
 *
 * The bundle wire form is preserved (array in → array out; container in →
 * container out with the same sibling keys). Any non-bundle shape is returned
 * unchanged so the downstream fail-closed handling still classifies it.
 */
export function stripRefinerPassRows(bundle: unknown): unknown {
  if (Array.isArray(bundle)) {
    return bundle.filter((row) => !isRowOfType(row, ADVISORY_REFINER_PASS_URI));
  }
  if (
    bundle !== null &&
    typeof bundle === "object" &&
    Array.isArray((bundle as { rows?: unknown }).rows)
  ) {
    const container = bundle as { rows: unknown[] };
    return {
      ...container,
      rows: container.rows.filter(
        (row) => !isRowOfType(row, ADVISORY_REFINER_PASS_URI),
      ),
    };
  }
  return bundle; // not a bundle shape — leave it for the fail-closed path
}

/**
 * Set every declared output, write the step summary, and wire the exit code.
 * `signed-decision-row-path` is reserved (always empty at v0.3.0 — decision-row
 * signing lands with the DNSSEC + CAA pre-condition work per DR-002 § 6.3).
 */
async function concludeResult(
  decision: string,
  reasons: string[],
  result: DecideResult | null,
  failOnBlock: boolean,
  refinerRows: readonly RefinerAdvisoryRow[] = [],
  transparency?: string,
): Promise<void> {
  const summary =
    renderSummary(decision, reasons, result, refinerRows) +
    (transparency ? `\n\nEvidence transparency: **${transparency}**.\n` : "");

  core.setOutput("decision", decision);
  core.setOutput("reasons", JSON.stringify(reasons));
  core.setOutput("summary", summary);
  core.setOutput("signed-decision-row-path", "");

  if (process.env.GITHUB_STEP_SUMMARY) {
    await core.summary.addRaw(summary).write();
  }

  if (decision === "block") {
    if (failOnBlock) {
      core.setFailed(`Rollout blocked: ${reasons.join("; ")}`);
    } else {
      core.info(
        `Rollout blocked (non-failing per fail-on-block/dry-run): ${reasons.join("; ")}`,
      );
    }
  } else {
    core.info(`Rollout decision: ${decision}`);
  }
}

/** Legacy exported helper retained for compatibility tests; not the Action entry. */
export async function run(): Promise<void> {
  return execute();
}

/** Strict staging entry: caller must supply admitted external trust material. */
export async function runVerified(trust: RowTrustPolicy): Promise<void> {
  return execute(trust, true);
}

/** Proposed enforcing entry: only protected caller input supplies trust. */
export async function runEnforcingAction(): Promise<void> {
  return execute(undefined, true, async () => {
    const input = core.getInput("verification-policy-json", { required: true });
    if (Buffer.byteLength(input) > 64 * 1024)
      throw new Error("verification policy exceeds size limit");
    return loadTrustedPolicy(JSON.parse(input) as unknown);
  });
}

async function execute(
  trust?: RowTrustPolicy,
  verificationRequired = false,
  prepareTrust?: () => Promise<RowTrustPolicy>,
): Promise<void> {
  let transparency = verificationRequired ? "not-verified" : undefined;
  const conclude = (
    decision: string,
    reasons: string[],
    result: DecideResult | null,
    failOnBlock: boolean,
    refinerRows: readonly RefinerAdvisoryRow[] = [],
  ) =>
    concludeResult(
      decision,
      reasons,
      result,
      failOnBlock,
      refinerRows,
      transparency,
    );
  if (verificationRequired) {
    core.setOutput("verification-status", "not-verified");
    core.setOutput("verification-transparency", "not-verified");
  }
  // FAIL CLOSED on the exit knob: anything except an explicit 'false' fails
  // the job on block. Legacy `dry-run: 'true'` (v0.0.x input) also disables
  // the failing exit — same observable contract the stub documented.
  const failOnBlock =
    core.getInput("fail-on-block").trim().toLowerCase() !== "false" &&
    core.getInput("dry-run").trim().toLowerCase() !== "true";

  try {
    const bundlePath = core.getInput("bundle-path", { required: true });
    const policyPathInput = core.getInput("policy-path").trim();
    const policyFileAlias = core.getInput("policy-file").trim(); // deprecated v0.0.x name
    const policyJson = core.getInput("policy-json").trim();

    if (policyFileAlias !== "" && policyPathInput === "") {
      core.warning(
        "input 'policy-file' is deprecated; use 'policy-path' (treated as policy-path for this run)",
      );
    }
    const policyPath =
      policyPathInput !== "" ? policyPathInput : policyFileAlias;

    // Reserved v0.0.x inputs that have no behavior yet — honest no-ops.
    const predicateUri = core.getInput("predicate-uri").trim();
    if (predicateUri !== "" && predicateUri !== SUPPORTED_PREDICATE_URI) {
      await conclude(
        "block",
        [
          `unsupported predicate-uri '${predicateUri}': v0.3.0 evaluates only ${SUPPORTED_PREDICATE_URI}`,
        ],
        null,
        failOnBlock,
      );
      return;
    }
    if (core.getInput("cosign-key").trim() !== "") {
      core.warning(
        "input 'cosign-key' is reserved: decision-row signing is not implemented at v0.3.0; no signing performed, signed-decision-row-path stays empty",
      );
    }

    // Exactly one policy source — both or neither is a wiring error → block.
    const hasPath = policyPath !== "";
    const hasJson = policyJson !== "";
    if (hasPath === hasJson) {
      await conclude(
        "block",
        [
          hasPath
            ? "both 'policy-path' (or legacy 'policy-file') and 'policy-json' were provided; set exactly one"
            : "no policy provided; set exactly one of 'policy-path' or 'policy-json'",
        ],
        null,
        failOnBlock,
      );
      return;
    }

    // Bundle file: missing / unreadable / non-JSON → block (fail closed).
    let bundle: unknown;
    let evaluate = decide;
    try {
      if (verificationRequired) {
        trust ??= await phaseAsync("trust-configuration", async () => {
          const prepared = await prepareTrust?.();
          if (!prepared)
            throw new Error("trusted verification policy is required");
          return prepared;
        });
        const bytes = phase("artifact-format", () =>
          readSignedArtifacts(bundlePath),
        );
        const rows = verifyArtifactSet(bytes, trust);
        transparency = rows.every(
          (row) => row.transparency === "verified-inclusion",
        )
          ? "all-inclusion"
          : "contains-private-unanchored";
        core.setOutput("verification-transparency", transparency);
        bundle = rows.map((row) => row.statement);
        // Every admitted row matched this invocation's protected signer and
        // subject binding. The raw compatibility path keeps the plain evaluator.
        evaluate = decideAuthenticated;
        core.setOutput("verification-status", "verified");
      } else {
        bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as unknown;
      }
    } catch (err) {
      if (verificationRequired) {
        core.setOutput("verification-status", "failed");
        core.setOutput(
          "verification-failure-class",
          err instanceof VerificationFailure
            ? err.failureClass
            : "unclassified",
        );
      }
      await conclude(
        "block",
        [
          verificationRequired
            ? `Evidence authentication or signed artifact format failed (${
                err instanceof VerificationFailure
                  ? err.summary()
                  : "unclassified"
              })`
            : `unreadable or invalid-JSON Evidence Bundle at '${bundlePath}': ${errMessage(err)}`,
        ],
        null,
        failOnBlock,
      );
      return;
    }

    // Policy: parsePolicy throws on garbage — never fall back to a default
    // policy (fail closed, per the package contract).
    let policy: RolloutPolicy;
    try {
      const rawPolicy: unknown = hasJson
        ? JSON.parse(policyJson)
        : JSON.parse(readFileSync(policyPath, "utf8"));
      policy = parsePolicy(rawPolicy);
    } catch (err) {
      await conclude(
        "block",
        [`invalid rollout policy: ${errMessage(err)}`],
        null,
        failOnBlock,
      );
      return;
    }

    // OPTIONAL kernel-side narrowing (cab3) — ADVISORY, never blocking. Flags
    // gate-result/v1 predicate bodies the kernel reader finds malformed so the
    // kernel stays the single source of truth for body validity. The decision
    // itself is unaffected (still 100% delegated below).
    const kernelInvalid = countKernelInvalidPredicates(bundle);
    if (kernelInvalid > 0) {
      core.warning(
        `${kernelInvalid} gate-result/v1 predicate body(ies) are malformed ` +
          `under the @intentsolutions/core readGateResultV1Row reader (advisory only; ` +
          `decision is unaffected)`,
      );
    }

    // Per-row reading (RFC 017 § 8). A row with a value this kernel does not
    // know, or a Statement of another predicate type, is reported with its
    // finding and removed before any binding check or the delegated decision:
    // it is not covered and can never contribute a pass. The other rows are
    // still read and evaluated. The run still blocks, as the delegated
    // package blocks a row it cannot read: whether such a row may be ignored
    // is a policy question for that package, not for this shell.
    const uncovered = readUncoveredRows(bundle);
    const uncoveredReasons = uncovered.map(uncoveredReason);
    if (uncovered.length > 0) {
      for (const reason of uncoveredReasons) core.warning(reason);
      bundle = withoutRows(bundle, new Set(uncovered.map((row) => row.index)));
    }

    // Release binding: the expected revision and artifact digests come only
    // from these protected inputs, never from the evidence being judged.
    const releaseBindingReasons = [
      ...validateRevisionBinding(
        bundle,
        core.getInput("expected-commit-sha").trim(),
        bindingRequired(core.getInput("require-revision-binding")),
      ),
      ...validateArtifactBinding(
        bundle,
        core.getInput("expected-artifact-digests").trim(),
        bindingRequired(core.getInput("require-artifact-binding")),
      ),
    ];
    if (releaseBindingReasons.length > 0) {
      await conclude(
        "block",
        [...uncoveredReasons, ...releaseBindingReasons],
        null,
        failOnBlock,
      );
      return;
    }

    const reportBindingReasons = validateReportBinding(
      bundle,
      core.getInput("report-path").trim(),
      core.getInput("audit-manifest-path").trim(),
    );
    if (reportBindingReasons.length > 0) {
      await conclude(
        "block",
        [...uncoveredReasons, ...reportBindingReasons],
        null,
        failOnBlock,
      );
      return;
    }

    // Producer-side j-rig/skill-promotion/v1 provenance preflight. This does
    // not replace the delegated rollout algebra: it only prevents a required
    // real-skill row from being promoted when its identity, thresholds, or
    // regression evidence is absent or internally inconsistent.
    const skillPromotionReasons = validateSkillPromotionBinding(bundle, policy);
    if (skillPromotionReasons.length > 0) {
      await conclude(
        "block",
        [...uncoveredReasons, ...skillPromotionReasons],
        null,
        failOnBlock,
      );
      return;
    }

    // ADVISORY skill-refiner-pass/v1 enrichment (bead r8ir.1). Extract the valid
    // refiner-pass rows for a read-only summary section, then STRIP them from the
    // bundle before delegating. Stripping is what guarantees verdict-invariance:
    // decide()'s schema is strict on gate-result/v1, so a refiner row reaching it
    // would score schema-invalid → block. Feeding decide() the gate-result-only
    // remainder means the decision is identical with or without refiner rows.
    const refinerRows = extractRefinerPassRows(bundle);
    if (refinerRows.length > 0) {
      const acceptedCount = refinerRows.filter(
        (row) => row.verdict === "accept",
      ).length;
      core.info(
        `Skill Refiner: ${acceptedCount} accepted refinement(s) attested ` +
          `(advisory only; ship/no-ship decision is unaffected)`,
      );
    }
    const decisionBundle = stripRefinerPassRows(bundle);

    // ALL decision logic lives in @intentsolutions/rollout-gate.
    // decide() never throws; the outer try/catch is belt-and-suspenders.
    const result = evaluate(decisionBundle, policy);
    await conclude(
      uncoveredReasons.length > 0 ? "block" : result.decision,
      [...uncoveredReasons, ...result.reasons],
      result,
      failOnBlock,
      refinerRows,
    );
  } catch (err) {
    // Unexpected wiring error → block (fail closed), never a silent pass.
    await conclude(
      "block",
      [`unexpected error: ${errMessage(err)}`],
      null,
      failOnBlock,
    );
  }
}
