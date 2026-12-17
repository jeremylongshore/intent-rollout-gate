# Changelog

All notable changes to `intent-rollout-gate` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

> **Pending follow-ups:**
>
> - Phase 7.5 gist (deferred per release-sweep CTO call — `iep-gist-coverage` follow-up bead; each landing-page gist deserves bespoke `/appaudit` treatment).
> - **Decision-row signing (`rollout-decision/v1`)** — emit + sign the action's own in-toto decision row (distinct from signing the committed `dist/index.js` artifact, which v0.2.0 enabled). It delegates to `audit-harness` `emit-evidence`, inheriting the same DNSSEC/CAA pre-flight already wired here. The `signed-decision-row-path` output stays empty until this lands.
> - **`tests/TESTING.md` policy parsing** — deferred per DR-002 § 5; the action continues to consume JSON policy documents only.

## [1.3.0] - 2026-12-17

Prepared on 2026-12-17; the
[GitHub releases](https://github.com/jeremylongshore/intent-rollout-gate/releases)
list records publication. Pushing the `v1.3.0` tag runs the release workflow,
which advances the floating `v1` tag to 1.3.0. Callers pinned to `v1` pick this
release up then; callers pinned to a commit or to `v1.2.0` are unaffected.

**What is new.** Evidence is read row by row. A row this Action's kernel cannot
fully read no longer refuses the whole signed evidence set: it is reported by
row index and member path, kept out of the decision, and the run blocks. No
input or output was added, removed or renamed, and no default changed.

**What a caller can notice.** The decision for every one of the 19 recorded
release-decision controls is the same as on v1.2.0, and so are its reasons,
except that `refuse-wrong-predicate-type` now reports
`verification-status: verified` with a row-level reason instead of failing as
`statement-unsupported`. It still blocks.

### Changed

- The bundled decision library `@intentsolutions/rollout-gate` moves from
  2.4.0 to 2.5.0, which reads rows the same way with the same kernel. Compared
  with 2.4.0, its `decide()` changes from `block` to `allow` for exactly two
  inputs: a not-valid row for a gate the policy does not require, and a
  Statement of another predicate type, each beside valid passing required
  gates. Through this Action both still block: the Action removes such rows
  before it delegates and blocks with its own row-level reason.
  `tests/per-row-reader.test.ts` pins that the bundled library alone allows
  these inputs and that the Action blocks them, on both the verified and the
  raw path.
- Signed evidence is read one row at a time with the per-row readers in
  `@intentsolutions/core` 0.14.0 (`readGateResultV1Row` and
  `readEvidenceBundlePayload`, RFC 017 § 8), which moves from 0.13.0. An
  authenticated gate-result/v1 row whose `gate_decision`,
  `advisory_severity`, `replay_fidelity_level` or `coverage_detail[].status`
  holds a value this kernel does not know is no longer refused as
  `predicate-invalid` for the whole evidence set. It is reported with its row
  index and member path (the value itself is never echoed), removed before the
  binding checks and the delegated decision, and never counts toward ship. The
  other rows are still read and evaluated, and the decision is `block`. A
  well-formed Statement of another predicate type is handled the same way
  instead of failing as `statement-unsupported`, so the frozen
  `refuse-wrong-predicate-type` control still blocks but now reports
  `verification-status: verified`. A payload that is not an in-toto Statement
  still fails as `statement-unsupported`, and a malformed gate-result/v1 row
  still fails as `predicate-invalid`, exactly as before. The raw compatibility
  path reports and removes the same rows. The advisory kernel warning now
  counts malformed rows only. The emit side stays on the strict writer
  schemas. No input or output changes.
- This repository's own pins of its Action move from the v1.1.0 commit
  `06210a4` to the released v1.2.0 commit
  `a04758ecbabf19d345193dfb83986c641f53c102`: the reusable
  `release-gate-v1.yml`, the release-gate self-test, and the README examples.
  The caller example in `docs/examples/release.yml` still pins workflow commit
  `66825d1` until a release contains this workflow revision.
- `release-gate-v1.yml` resolves the expected source revision before the
  Action and passes it as `expected-commit-sha` with
  `require-revision-binding: 'true'`, so the released Action refuses a row for
  another revision. Its own shell binding step stays after the Action. A new
  optional `expected-artifact-digests` input is passed through to the Action,
  with `require-artifact-binding` set only when it is supplied. Existing inputs
  keep their meaning and defaults.
- The release-gate self-test policies passed to `release-gate-v1.yml` set
  `require_evaluated_dimensions: true`. The self-test also proves the pinned
  Action refuses authentic rows for another revision, an artifact-bound call
  allows, and the workflow wires the revision into the Action.

## [1.2.0] - 2026-12-16

A corrective release. Prepared on 2026-12-16; the
[GitHub releases](https://github.com/jeremylongshore/intent-rollout-gate/releases)
list records publication.

**What is new.** A caller can now state which release a decision is for, and
the Action refuses evidence about anything else.

- `expected-commit-sha` and `expected-artifact-digests` bind the decision to
  the revision and the artifact bytes being released.
  `require-revision-binding` and `require-artifact-binding` make a missing
  expected value a refusal.
- The policy field `require_evaluated_dimensions: true` stops a required gate
  from being satisfied by a `pass` that evaluated nothing.
- The `verification-failure-class` output says which authentication check
  refused the evidence.

**What is unchanged for a caller who passes no new input and whose policy
carries no new field.** The decision for every one of the 19 recorded
release-decision controls is the same as on v1.1.0, with the one exception
below. No input was removed or renamed, and no default changed. Two things such
a caller can still notice:

- The block reason for evidence that fails authentication now ends with the
  failing check and row, for example
  `Evidence authentication or signed artifact format failed (signature-invalid at row 1)`.
  On v1.1.0 the reason stopped before the parenthesis. Match on the prefix or,
  better, on the `decision` output.
- Sigstore verification is stricter in the cases listed under Changed. Evidence
  with a malformed certificate chain, timestamp or checkpoint that verified
  before can now be refused.

**The one loosening.** An authenticated gate-result/v1 row carrying a predicate
field this Action's kernel does not define is no longer refused. The field is
dropped before any check or decision reads the row, so it has no effect. On
v1.1.0 such a row blocked. Every field the kernel does define is enforced as
before.

### Added

- Release binding ([#126](https://github.com/jeremylongshore/intent-rollout-gate/issues/126)). A validly signed, passing row that describes another revision or other bytes can no longer allow a release whose caller states what is being released. All four inputs are optional and default to the earlier behaviour: a caller that passes none of them gets the same decisions as before.
  - `expected-commit-sha`: every gate-result/v1 row must carry exactly this full commit SHA.
  - `expected-artifact-digests`: a JSON object mapping exact gate IDs to the `sha256:<64 hex>` digest each gate must have evaluated. Each listed gate needs at least one row, and each of its rows must carry the digest as both its subject digest and its `input_hash`. Unlisted gates are not artifact-bound.
  - `require-revision-binding` and `require-artifact-binding`: when `'true'`, a missing expected value blocks. Production release workflows set them so the binding cannot be lost to an empty expression.
  - The expected values come only from these inputs. Nothing in a row, including its `metadata`, can supply or replace them.
  - New refusal reasons, each naming the field or input that did not match:
    - `gate '<id>' at index <n> has commit_sha <sha>, not the expected release commit <sha> (expected-commit-sha)`
    - `gate '<id>' at index <n> has subject digest <hex>, not the expected artifact digest <hex> (expected-artifact-digests)`
    - `gate '<id>' at index <n> has input_hash <digest>, not the expected artifact digest <digest> (expected-artifact-digests)`
    - `expected-artifact-digests names gate '<id>', but the evidence has no gate-result/v1 row for it`
    - `expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied`
    - `expected-artifact-digests is required by require-artifact-binding, but no expected artifact digest was supplied`
    - `expected-commit-sha must be a full 40-character hex commit SHA`
    - `expected-artifact-digests must be a JSON object that maps at least one exact gate ID to a sha256:<64 hex> digest`
- Evaluated dimensions. The policy field `require_evaluated_dimensions` (default `false`) is available because the bundled decision library `@intentsolutions/rollout-gate` moves from 2.3.0 to 2.4.0. With `true`, a required gate is satisfied only by passing rows that each evaluated at least one coverage dimension; a `pass` whose `coverage.dimensions_evaluated` is empty blocks with the new reason `required gate '<pattern>' passed without evaluating any coverage dimension ('<gate id>')`. A policy that omits the field, or sets it to `false`, decides exactly as before: `pass` alone satisfies a required gate. The policy schema is closed, so the v1.1.0 Action and earlier refuse a policy that carries the field. This repository's dogfood policy sets it, and the dogfood workflow proves on the built Action, against the recorded control, that a required pass that evaluated nothing blocks under the flag, that the same evidence allows when the flag is omitted, and that rows which evaluated a dimension allow under the flag.
- The `verification-failure-class` output names the authentication check that refused the evidence, and the block reason repeats it with the failing row index, for example `Evidence authentication or signed artifact format failed (signature-invalid at row 1)`. The decision is unchanged: every class blocks. An absent evidence file reports `artifact-missing`; a file that is present but is not a readable signed artifact set reports `artifact-format`.
- The dogfood workflow binds its own decision to `github.sha` and to the digest of the committed `dist/index.js`, with both requirements on, and proves on the built Action that evidence for another revision, evidence for another artifact and a missing expected revision each block.

### Changed

- Signed evidence is read with the kernel reader schema, and the bundled contracts kernel `@intentsolutions/core` moves from 0.12.1 to 0.13.0 to get it. An authenticated gate-result/v1 row that carries a predicate field this kernel version does not define is no longer refused as `predicate-invalid`. The field is dropped, at every object level the kernel defines, before the binding checks and the delegated decision, so it can change neither. Everything the kernel does define is enforced exactly as before: a missing, mistyped or malformed known field, or a broken cross-field rule, still blocks as `predicate-invalid`, with or without an unknown field beside it. The signed bytes are not altered. The open `metadata` record is kept whole, as the kernel defines it. Evidence the Action emits about itself stays on the strict writer schema. `@intentsolutions/rollout-gate` 2.4.0 reads rows the same way, so the Action and the library it delegates to agree. No input or output changes.
- The bundled contracts kernel `@intentsolutions/core` moves from 0.11.1 to 0.12.1. The gate-result, skill-refiner-pass and evidence-statement validators the Action calls are byte-identical in both versions. The bundle gains the kernel's new trajectory-assertion schemas, which the Action does not call. No input, output or decision changes.
- The bundled Sigstore verifier moves from `@sigstore/verify` 4.1.3 to 4.1.5, and its `@sigstore/core` dependency from 4.0.1 to 4.0.2. Verification is stricter; evidence that verified before can now be refused in these cases:
  - a transparency-log entry that does not record the same key or certificate that signed the evidence;
  - a signing certificate without the `digitalSignature` key usage or the `codeSigning` extended key usage, a CA certificate used as the signing leaf, or a certificate in the chain with an unsupported critical or duplicate extension;
  - a timestamp-authority certificate that is not a dedicated, critical `timeStamping` certificate;
  - a checkpoint whose first signature from a trusted log is invalid, even when a later signature would verify;
  - more than 32 transparency-log entries or 32 signed timestamps on one row, or more than 100 checkpoint signatures;
  - an Ed25519 public key or signature with a small-order, non-canonical or off-curve point.

  ECDSA and RSA verification names SHA-256 explicitly where it previously relied on the platform default. No input or output changes.
- The development and release tooling moves from `@intentsolutions/audit-harness` 2.0.0 to 3.1.0, and the release workflow's DNSSEC and CAA pre-flight fetches its two scripts from 3.1.0 where it fetched them from 1.1.8. Both scripts are byte-identical in the two versions. 3.1.0 fixes `escape-scan` passing a diff larger than a pipe buffer without reporting its findings. The Action bundle is unchanged.
- Development and CI tooling only, with no change to the Action bundle: `actions/setup-node` moves from v6 to v7 in the CI, dogfood and release workflows (same inputs; none of them uses a registry URL or `NODE_AUTH_TOKEN`, which is what v7 changed); the claim pre-check pins the lab's reusable workflow at a later commit where that file is byte-identical; and the test-only packages `@sigstore/mock` (0.13.1 to 0.13.3), `@sigstore/sign` (5.1.0 to 5.1.2), `@types/node` (22.19.21 to 22.20.8) and `prettier` (3.8.4 to 3.10.3) move within their major versions.

## [1.1.0] - prepared 2026-12-05

At the 2026-12-06 release check, 1.1.0 was prepared on main and the latest
published tag was v1.0.0. The [GitHub releases](https://github.com/jeremylongshore/intent-rollout-gate/releases)
list records publication.

### Added

- Release owners can use `descriptive_metadata_gates` to name exact gate IDs whose
  provider and ground-truth annotations are descriptive. The signed Action verifies
  each receipt against its protected signer and subject before applying the policy.
  An empty list preserves the existing provider checks, and the raw compatibility
  helper rejects nonempty enrollment.

- The signed-only reusable workflow authenticates caller-run artifacts, checks
  the expected source revision, and exposes a decision after binding succeeds.
  The workflow at `66825d1` uses the authenticated scoped-policy Action from
  `06210a4`, with signed allow and block cases in its workflow self-test.
  The caller example pins the workflow by commit, and existing callers of the
  compatibility workflow keep their original interface.

### Changed

- Document the v1.0.0 release owner's bundle-wide opt-out for homogeneous
  generic receipts and how to restrict it to an approved list of gate IDs.
- Embed the published decision library at 2.3.0 and distribute its notices
  alongside the checked-in Action.

### Security

- Update the locked minimatch dependency to 11.0.10 for GHSA-3924-r96c-gp9w.

## [1.0.0] - 2026-12-02

### Security

- Release publication validates dashboard evidence using its separately locked 0.10.0 kernel, verifies DNSSEC and CAA, and stages the signed manifest before updating the GitHub Release and major alias. The optional distribution signing dry-run uses an ephemeral local identity.
- Update the test dependencies and retain the existing coverage floors.
- Isolate each TUF bootstrap in a fresh owner-only cache and remove it after success or failure.

- **Incoming evidence enforcement:** the Action entry now requires externally
  admitted trust and independent signed in-toto v1 rows before policy evaluation. Vetted
  Sigstore primitives verify real signatures, identities and inclusion proofs; bounded
  descriptor reads reject oversized/growing inputs. Policy report-only exits remain
  unchanged, with explicit verification-status. The Node 24 Action requires signed
  rows in `sigstore-dsse-rows/v1` format and independent `verification-policy-json`.
  Migrate the producer and caller together. The v0 alias retains the legacy contract.

- Encode untrusted step-summary display values so embedded Markdown, table
  delimiters, line breaks and HTML cannot forge headings, rows or links.
  Decision logic and machine-readable outputs remain unchanged.

- **Release gate verifies the audit-harness it runs.** The reusable
  `release-gate.yml` fetched `emit-evidence` from an unreleased
  `intent-audit-harness` commit as a GitHub source archive, with no checksum.
  It now downloads `@intentsolutions/audit-harness@1.5.1` from npm with
  `npm pack` (no install, no package scripts), checks the tarball's sha512
  against the new `audit-harness-integrity` input (default: 1.5.1's npm
  `dist.integrity`), and only then unpacks and runs it. The commit-SHA path is
  removed; `audit-harness-version` now accepts an exact npm version only. The
  self-test gains an `integrity` job that runs the workflow's own fetch and
  verify scripts and proves a tampered tarball is refused.

### Fixed

- The step summary reports verified Rekor log indexes when present.

- The private `iar` dashboard emitter binds signed metadata to a kernel-valid
  statement-array payload. Manifest assembly rejects missing or mutated payloads,
  signed metadata drift and conflicting gate-result projections. Twelve synthetic
  contracts run in the existing test gate and before release signing. The kernel
  used to validate dashboard release evidence is pinned separately from the Action runtime.
  Refs bead `bd_000-projects-0s2a`.

- **README quickstart.** The quickstart told consumers to run `emit-evidence
  --out evidence/`, a flag the harness rejected, and to write a single
  Statement where the action reads an array. It now uses `--append-to`, and the
  build and decision steps share one job, so the bundle is actually present
  when the action runs.

### Changed

- **Stub-provider rows block by default.** Bumped
  `@intentsolutions/rollout-gate` 2.0.0 → 2.2.0, which adds the policy keys
  `forbid_providers` (default `["stub"]`) and `require_ground_truth` (default
  `true`). A row whose `predicate.metadata.provider` is forbidden, or whose
  `predicate.metadata.ground_truth` is `false`, now blocks the rollout, as
  J-Rig's `STUB-PROVIDERS.md` § 3 requires. Rows without those fields are
  unaffected; opting out takes both keys. The action's own `zod` floor moves to
  `^4.6.5` to match, so `dist/` bundles one zod copy.
- **Fail-closed real-skill promotion provenance.** Required `j-rig:local:*`
  rows now need the producer's `j-rig/skill-promotion/v1` metadata with bound
  run/skill/profile/Grader identity, clean thresholds, and an executed
  no-regression comparison. Missing, legacy, advisory, stale, or inconsistent
  evidence blocks before the delegated rollout decision. Generic report
  lineage remains additive and supported. See
  `000-docs/011-AT-SPEC-skill-promotion-consumer-compatibility-2026-08-02.md`.

- Align the action and signed-evidence release verification with the canonical
  `@intentsolutions/core@0.10.0` contract. The release workflow now refuses to
  emit evidence unless the lockfile resolves exactly to that kernel version.
- Add an optional `report-path` provenance preflight for generic J-Rig report
  promotion. When configured, the action requires exact report-byte and
  subject-digest binding, selected Grader identity, Run counts, clean
  sample-balance metadata, and a passing `audit-harness:ci:report-lineage` row
  before delegating to the unchanged rollout decision algebra. Suite reports
  additionally accept `audit-manifest-path` so the report-plus-manifest hash
  boundary emitted by audit-harness is reproducible at the consumer.

### Added

- Authenticated `skill-refiner-pass/v1` rows add advisory information to the summary.
- The reusable release gate accepts a pre-signed artifact by immutable ID and verifies it against the protected caller’s trust and expected source commit.

- **Reference tag-release gate.** `.github/workflows/release-gate.yml` is a
  reusable workflow. On a consumer's `v*` tag it runs that consumer's gates,
  assembles their rows with `audit-harness emit-evidence --append-to`, runs this
  action with a release policy, and uploads the bundle as evidence. Every action
  in it is pinned by full SHA, and it needs no secrets. Adoption guide:
  `docs/release-gate.md`, with a caller to copy at `docs/examples/release.yml`.
  `release-gate-self-test.yml` runs the workflow on synthetic fixtures
  (`tests/fixtures/release-gate/`) and asserts `allow` for passing rows and
  `block` naming the failing row.

- **Generic report promotion fixtures and CI dogfood.** A deterministic
  promotion bundle pairs the report-lineage row with a real-skill J-Rig
  rollout row; the policy requires both, while tests preserve the explicit
  skill-only path and prove missing, advisory, malformed, stale, and
  non-passing lineage blocks. Migration guidance lives in
  `000-docs/010-RL-REPT-generic-report-promotion-migration-notes-2026-08-01.md`.

## [0.3.2] - 2026-07-08

### Added

- The tag release publishes signed dashboard evidence for the harness-hash and reproducible-dist checks. [PR #51](https://github.com/jeremylongshore/intent-rollout-gate/pull/51)

## [0.3.1] - 2026-07-05

### Changed

- Bump `@intentsolutions/core` `^0.7.0` → `^0.9.0`. The committed `dist/index.js` is rebuilt with the current kernel validators, so the action's advisory `GateResultV1Schema` check (`countKernelInvalidPredicates`) runs against the 0.9.0 predicate schema. No change to the action's public `uses:` interface (inputs/outputs byte-identical to v0.3.0); adopters upgrade the pin, no rewiring required. (#50)

## [0.3.0] - 2026-06-15

**Release-pipeline hardening + provenance correctness.** No change to the action's public `uses:` interface (inputs/outputs are byte-identical to v0.2.0) — this release hardens the release/signing pipeline itself and fixes a provenance-correctness bug in the dispatch re-release path. Adopters upgrade the pin; no workflow rewiring is required.

> **Architectural bindings:**
>
> - [DR-004 § 6.1](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/004-AT-DECR-isedc-council-record-2026-05-10.md) — CISO DNSSEC + CAA pre-condition for any Rekor push referencing an `evals.intentsolutions.io` predicate URI; the always-on pre-flight enforces it.
> - ISEDC E09 DR / CISO reproducible-from-tag invariant — the #32 checkout-tag-pin fix closes the wrong-bytes attestation class.

### Added

- **`release.sh` helper + extracted `GITHUB_STEP_SUMMARY` renderer.** Step-summary rendering moved out of `src/main.ts` into a dedicated `src/summary.ts` module (unit-tested independently); a `release.sh` script standardizes the local bump-tag-push flow. (#29)
- **ntfy CI-failure alert over the tailnet.** A new `alert-on-failure` job joins the tailnet via Tailscale OIDC and pushes a high-priority alert to the `prod-deploys` ntfy topic when a tag-release build or release job fails. (#28)
- **Advisory `actionlint` CI lane** — non-blocking workflow-manifest linting. (#31)
- **Advisory `typos` spell-check CI lane** — non-blocking. (#30)

### Changed

- **Production signing is dispatch-only with a reversible dry-run; the sigstage path is removed.** The `sign` job runs ONLY on `workflow_dispatch` — a plain tag push does build + GitHub Release + floating-major retag and stops, never signing. Signing always targets the PRODUCTION sigstore public-good trust root (cosign defaults: `fulcio.sigstore.dev` + `rekor.sigstore.dev`, GitHub Actions ambient OIDC); `dry-run` (default `true`) controls only whether a permanent Rekor transparency-log entry is written. The non-representative sigstage path was dropped (its SCT verification failed against cosign's production-default TUF trust root). (#27)
- **The iah-E06 DNSSEC/CAA pre-flight always gates production signing (fail-closed).** Because production is the only target, the read-only DNSSEC + CAA verification against `evals.intentsolutions.io` runs on EVERY dispatch (dry-run and real fire); either non-zero exit aborts before cosign runs. (#27)
- **Release bump to v0.3.0** — `package.json` + `version.txt` advanced; CHANGELOG section cut for the pipeline-hardening release. (#33)

### Fixed

- **Checkout now pins to the dispatched tag, not `main` (provenance one-way-door fix).** On `workflow_dispatch` the `build`, `release`, and `sign` jobs previously resolved `GITHUB_REF` (the default branch) — so a re-release / sign dispatch would rebuild and attest `dist/index.js` bytes from `main`, NOT the bytes consumers resolve via `uses: jeremylongshore/intent-rollout-gate@<tag>`. Every checkout now sets `ref: ${{ inputs.tag }}`; on a plain tag-push event `inputs.tag` is empty and checkout correctly falls back to the pushed tag. This closes a wrong-bytes attestation class — a signed-provenance one-way door (CISO reproducible-from-tag invariant). (#32)

## [0.2.0] - 2026-06-13

**Stable consumption contract + production-Rekor signing enabled.** Graduates the M5 TypeScript MVP from `v0.1.0` ("experimental" per [DR-002](000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md) § 6 — behavior present, contract not yet frozen) to a frozen consumption contract, and enables the previously-HELD sigstore PRODUCTION transparency-log signing path behind the iah-E06 DNSSEC/CAA pre-flight (fail-closed). The action's public `uses:` interface stays forward-compatible: inputs/outputs are additive only ([Evidence Bundle SPEC](https://github.com/jeremylongshore/intent-eval-lab/blob/main/specs/evidence-bundle/v0.1.0-draft/SPEC.md) R18); no breaking change ships without a new predicate URI (SPEC R17). Adopters upgrade the pin; no workflow rewiring is required. Full migration guidance: [`000-docs/008-RL-REPT-v0.2.0-migration-notes-2026-06-18.md`](000-docs/008-RL-REPT-v0.2.0-migration-notes-2026-06-18.md).

This release satisfies DR-002 § 6 acceptance criteria **1** (frozen consumption contract), **3** (decision-signing preconditions met — both gates now land), **4** (Testing SOP gate green), and **5** (M6 first-adopter path) for the signing surface; criterion **2** (additive-only `uses:` interface) is preserved.

> **Architectural bindings:**
>
> - [DR-002 § 6](000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md) — the v0.1.0-experimental → v0.2.0 acceptance criteria.
> - [006-AT-SPEC](000-docs/006-AT-SPEC-evidence-bundle-normative-lock-verification-2026-06-18.md) — SPEC R14–R18 + kernel schema + DNSSEC/CAA pre-flight verification (E08 acceptance record).
> - [007-AT-DECR](000-docs/007-AT-DECR-spec-normative-lock-sign-off-2026-06-18.md) — acting-head-of-board sign-off ratifying the SPEC normative lock.

### Added

- **Tag-triggered release pipeline + dist reproducibility (iar-B).** A `release.yml` pipeline fires on tag push: build → dist-reproducibility check → GitHub Release → floating-major retag, with sigstore wiring present (production-Rekor config STAGED, not yet enabled at this PR). (#25)
- **Production-Rekor signing ENABLED (fail-closed).** The `release.yml` `sign` job previously HARD-REFUSED production (`use-production-rekor=true` → `exit 1`, HELD pending the CISO pre-flight). Both former preconditions are now met: (#26)
  - **iah-E06 DNSSEC/CAA pre-flight is live and published** — [`@intentsolutions/audit-harness@1.1.8`](https://www.npmjs.com/package/@intentsolutions/audit-harness) ships `scripts/dnssec-check.sh` + `scripts/caa-check.sh` (read-only, fail-closed verification against trusted public resolvers).
  - **`evals.intentsolutions.io` has DNSSEC enabled + CAA pinned** (CISO binding, DR-004 § 6.1) — verified live (DNSSEC fully validated; CAA pins the IS issuing CA).
  - A new **iah-E06 production pre-flight** step (gated `if: inputs.use-production-rekor == true`) fetches the published scripts and runs BOTH against the predicate-URI host (`evals.intentsolutions.io`) under `set -euo pipefail`. EITHER non-zero exit fails the job → cosign NEVER anchors to production Rekor. Production is reachable ONLY via the explicit `use-production-rekor=true` workflow_dispatch; a plain tag push still goes to STAGING (byte-unchanged from v0.1.0). Production cosign uses the public-good trust root (`rekor.sigstore.dev` / `fulcio.sigstore.dev`) with the GitHub Actions ambient OIDC issuer (`token.actions.githubusercontent.com`).
- **Recorded public gist id** for sweep/release tooling. (#22)

### Changed

- **Consumed-row contract frozen — kernel predicate URI consumed (C1) + real fixture-dominant self-test gate (C4).** The action now consumes `@intentsolutions/core` for `gate-result/v1` directly. The kernel `gate-result/v1` JSON Schema (`schemas/v1/gate-result.schema.json`, kernel 0.6.0) is pinned as the stable consumed-row contract for v0.2.0. Verified present and locked in [`000-docs/006-AT-SPEC-evidence-bundle-normative-lock-verification-2026-06-18.md`](000-docs/006-AT-SPEC-evidence-bundle-normative-lock-verification-2026-06-18.md) and ratified by the acting-head sign-off [`000-docs/007-AT-DECR-spec-normative-lock-sign-off-2026-06-18.md`](000-docs/007-AT-DECR-spec-normative-lock-sign-off-2026-06-18.md). (#23, #24)
- **`@intentsolutions/audit-harness` dev-dependency bumped `^1.1.7` → `^1.1.8`** — 1.1.8 is the first release to ship the iah-E06 pre-flight scripts the production gate consumes. (#26)
- **Governance gap-fill + v0.2.0 migration notes** — SPEC normative verification (E08), criterion-3 evidence, acting-head sign-off, and the migration report filed. (#24)
- Decision logic remains delegated to [`@intentsolutions/rollout-gate@2.0.0`](https://www.npmjs.com/package/@intentsolutions/rollout-gate) (thin shell preserved); no gate semantics added to this repo.
- The `policy-file` and `dry-run` deprecated aliases (introduced at v0.1.0) remain accepted — deprecated, not removed. Removing them would be a SemVer-major event with its own migration note.

## [0.1.0] - 2026-06-12

**M5 TypeScript MVP (experimental).** The action graduates from the v0.0.x composite no-op stub to a real Node-runtime action. Runtime language locked to TypeScript by [DR-002](000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md) (recording the upstream DR-010 § 13.5 TS-primary lock). **Thin shell by design (Blueprint A):** every line of decision logic is delegated to the published [`@intentsolutions/rollout-gate@2.0.0`](https://www.npmjs.com/package/@intentsolutions/rollout-gate) package (Apache-2.0, sigstore provenance, transparency log 1798629513) — `decide()` / `parsePolicy()`; row validation reuses the kernel `@intentsolutions/core` gate-result/v1 statement schema. Zero gate semantics live in this repo. Released **experimental**: DR-002 § 6 gates the v0.2.0 graduation on the signing preconditions (DNSSEC+CAA / Rekor) and M6 first-adopter criteria — both still open at this release.

> **Architectural bindings:**
>
> - [DR-002](000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md) — runtime language TypeScript on Node 20+; § 6 acceptance criteria frame the v0.1.0-experimental → v0.2.0 transition (this release is the v0.1.0-experimental step: criteria 1 + 2 land, criterion 4 (Testing SOP gate) is installed here and must stay green, criteria 3 (signing preconditions) + 5 (M6 adoption) gate the future v0.2.0 graduation).
> - [DR-018 § 9.2](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/018-AT-DECR-isedc-council-session-5-jrig-reconciliation-2026-05-21.md) — decision-logic delegation to the j-rig-published rollout-gate package; this repo is the thin shell.

### Added

- **Node runtime action** — `runs.using: node24`, `main: dist/index.js` (esbuild CJS bundle, node20-compatible transpile target per the DR-002 "Node 20+" lock). `dist/` is committed per GitHub Actions convention; CI enforces dist↔src sync (rebuild + `git diff --exit-code dist/`). (#21)
- **Inputs:** `policy-path` (JSON policy file), `policy-json` (inline policy), `fail-on-block` (default `'true'`). Exactly one of `policy-path` / `policy-json` is required — both or neither blocks (fail closed). (#21)
- **Outputs:** `reasons` (JSON array string of every blocking reason; `[]` exactly when allowed). `decision` now emits `allow` / `block` verbatim from the package (`allow` ≙ ship, `block` ≙ no-ship; the stub-era `not-implemented` value is retired). (#21)
- **Step summary** — markdown table of evaluated required gates (pattern / status / matched gate IDs) + blocking rows + flat reason list; also exposed as the `summary` output. (#21)
- **Fail-closed wiring** — missing/unreadable/invalid-JSON bundle file, ambiguous policy inputs, garbage policy (`parsePolicy` throws; no default-policy fallback), non-default `predicate-uri`, and any unexpected error all produce `decision=block`. The job fails on block unless `fail-on-block: 'false'` (or legacy `dry-run: 'true'`). (#21)
- **Unit tests** — vitest suite over the shell wiring (input validation, policy resolution, summary rendering, exit behavior) against synthetic-gate-ID fixtures: an allow bundle, a fail-row bundle, a malformed bundle. (#21)
- **CI** — `check` job (pnpm frozen install → typecheck → vitest → dist-sync), retained `lint-action-yaml` job (extended for the node runtime), new `smoke-action` job running the real action against the fixtures (allow path + non-failing block path). (#21)
- **Per-repo blueprint (Blueprint C application)** filed for iar-E01. (#20)
- **L2 doc-quality gates** installed (advisory on first run). (#16)
- **Umbrella + sibling-repo doc cross-links** — link back to the Intent Eval Platform umbrella; fix the audit-harness link to the renamed `intent-audit-harness` repo. (#17, #18)

### Changed

- **BREAKING (stub-era behavior):** the action no longer unconditionally exits 0. A `block` decision fails the job by default. The v0.0.x always-exit-0 contract was explicitly a bootstrap affordance ("substantive enforcement begins at v0.1.0"). (#21)
- **IEP convergence-debt fixes** — license-drift fix, `action.yml` heredoc hardening, and the runtime-language lock recorded as DR-002. (#19)
- `policy-file` input is now a **deprecated alias** for `policy-path` and its `tests/TESTING.md` default is removed (TESTING.md parsing stays deferred per DR-002 § 5; a markdown policy would fail closed anyway). (#21)
- `dry-run` input is now a **deprecated alias** for `fail-on-block: 'false'`. (#21)
- `predicate-uri`, `rekor-url`, `cosign-key` inputs are retained additively (Evidence Bundle SPEC R18) as **reserved**: only the default v1 predicate URI is accepted (anything else blocks), no Rekor push ever happens at v0.1.0, and `cosign-key` warns + no-ops. `signed-decision-row-path` output stays empty until decision-row signing lands. (#21)
- `.gitignore` rewritten for the locked TS runtime (Go/Python sections removed; `dist/` now tracked). (#21)

## [0.0.1] - 2026-05-26

**Baseline release.** Establishes the tag + CHANGELOG baseline for this repo. No npm-publish surface yet — this is a GitHub Action distributed via the `action.yml` manifest at the repo root. Tag enables GitHub Marketplace listing.

> **Architectural bindings:**
>
> - [Blueprint A](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/011-AT-ARCH-ecosystem-master-blueprint.md) — 12 binding principles, 5-repo taxonomy (this repo is the GitHub Action shell layer).
> - [Blueprint B § 7](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/012-AT-ARCH-platform-runtime-blueprint.md) — `gate-result/v1` NORMATIVE predicate spec (the Action consumes this predicate from Evidence Bundles).
> - [DR-018 § 9.2](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/018-AT-DECR-isedc-council-session-5-jrig-reconciliation-2026-05-21.md) — `@j-rig/rollout-gate` decision-logic delegation (M5 consumes; this repo is the thin shell).
>
> **Quality posture:**
>
> - CI workflow (`.github/workflows/ci.yml`) — `yamllint action.yml` for manifest validation. M5 substantive runtime adds the full TS gate chain.
> - Scaffolding files present: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `LICENSE` (Apache 2.0), `NOTICE`, `README.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md` (this release).

### Added

- **Initial repo scaffold** (commit `8abcfdc`) — repository bootstrap.
- **Beads issue tracking** initialized (commit `fc40b3f`).
- **M4 substantive bootstrap** (commit `87de651`) — repository, `action.yml` Action manifest (Intent Rollout Gate — consume Evidence Bundle + policy → ship/no-ship decision per the consuming repo's `tests/TESTING.md`), initial design doc at `000-docs/001-DR-DESIGN-rollout-gate-architecture-2026-05-12.md`. Predicate URI is the stable v1 form `https://evals.intentsolutions.io/gate-result/v1`; consumers MUST NOT change unless consuming a different predicate type.
- **First IEP /appaudit baseline** (#13) — operator-grade devops playbook filed at `000-docs/002-AA-AUDT-appaudit-devops-playbook.md` + `.pdf`.
- **Repo scaffolding** for baseline release: `CHANGELOG.md` (this file), `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `version.txt` tracking baseline as `0.0.1`. (#14)
- **Baseline release AAR** at `000-docs/003-RL-REPT-baseline-release-v0.0.1-2026-05-26.md` (first `RL` filing-code use in this repo — Release Report). (#14)

### Changed

- **License relicensed from MIT to Apache 2.0** (#12, commit `295cbe4`) — BREAKING. Mirrors the audit-harness (#32) and `j-rig-skill-binary-eval` (#73) relicenses. Per Blueprint A, the 5-repo IEP taxonomy standardizes on Apache 2.0 for downstream-friendly patent grant.

[Unreleased]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v1.0.0...66825d1b3bcff92dc8556bcd31c6de00cbe63ae7
[1.0.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.3.2...v1.0.0
[0.3.2]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/jeremylongshore/intent-rollout-gate/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/jeremylongshore/intent-rollout-gate/releases/tag/v0.0.1
