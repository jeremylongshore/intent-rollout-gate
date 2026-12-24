# tests/TESTING.md — intent-rollout-gate testing policy

The canonical testing-policy spec for this repo. Per the Intent Solutions
Testing SOP, implemented gates travel with the code through
`.github/workflows/ci.yml` and reference the in-repo
`@intentsolutions/audit-harness` (never a `~/.claude/` path). The 7-layer
taxonomy mapping and the gap-analysis that produced this policy live in
`TEST_AUDIT.md` at the repo root.

## Repo classification

- **Type:** GitHub Action (composite delegate shell). `audit-harness classify`
  → `kind: action`, signal `action.yml`.
- **Architecture:** thin shell — ALL rollout-decision logic is delegated to
  `@intentsolutions/rollout-gate`; the predicate URI + `gate-result/v1` body
  schema come from `@intentsolutions/core` (the SSoT kernel). This repo owns
  wiring (input validation, file I/O, output + step-summary rendering,
  optional report-byte/lineage and j-rig skill-promotion provenance preflights,
  incoming signature, externally trusted identity and transparency-proof authentication,
  and fail-closed exit plumbing). The preflights verify
  producer evidence but never replace delegated rollout algebra.
- **Consequence for testing:** the suite is **fixture-dominant**. We assert the
  EXACT emitted decision for a given Evidence Bundle + policy; we do NOT
  re-test the decision algebra (owned + tested upstream in the package) or the
  predicate schema (owned + tested upstream in the kernel).

## Policy thresholds

These keys are read by `audit-harness escape-scan` (an explicit edit that
lowers any of them below the floor is treated as an escape attempt):

```yaml
coverage.line: 85
coverage.branch: 80
mutation.kill_rate: 70
```

Rationale: the Action shell and its isolated provenance preflights are entirely
branch-driven (fail-closed wiring), so a high line + branch floor is realistic.
Mutation testing is not yet wired in CI; the `mutation.kill_rate` floor is
declared so the policy is complete and any future Stryker config inherits a real
target.
The decision-logic mutation budget lives upstream in `@intentsolutions/rollout-gate`.

## Layers that apply (and how they are enforced)

| Layer | Applies | Enforcement |
|---|---|---|
| L1 — git hooks / harness integrity | Yes (advisory) | `audit-harness verify` in CI (`.harness-hash` pins workflows, test configuration, Action I/O, testing policy, all production TypeScript, and the extra-pattern inventory). No git hook is installed. On every pull request the `Typecheck + tests + dist-sync` job also runs `audit-harness escape-scan` over the change between the base branch and the merge commit (`scripts/escape-scan-change.sh`): an added skip marker or a deleted assertion fails the job, an edit to a hash-pinned file without a new pin is refused, and a scan of nothing fails. `scripts/test-escape-scan-change.mjs` proves each of those on every run. CI has no override: remove the weakening, or change this policy in a reviewed pull request. |
| L2 — static | Yes | `pnpm run typecheck` (tsc strict, `noUncheckedIndexedAccess`) + `action.yml` structural lint. |
| L3 — unit | Yes | `tests/run.test.ts` — pure helpers (`renderSummary`, `countKernelInvalidPredicates`, `readUncoveredRows`) over a mocked `@actions/core`; `test:coverage` measures all `src/**/*.ts` and enforces the declared line/branch floors. |
| L4 — integration (PRIMARY) | Yes | Fixture Evidence Bundle + policy → real `decide()`/`run()` → exact decision + reasons + exit behavior; promotion fixtures additionally bind exact generic-report bytes to lineage evidence and require the skill gate. The dominant layer for this action. |
| L5 — system | Yes | `ci.yml smoke-action` runs the built action against fixtures end-to-end and asserts outputs. |
| L6 — E2E | N/A | No deployed surface; the consumer workflow is the real E2E, exercised by L5. |
| L7 — acceptance | N/A | No BDD/`.feature` surface; the action's acceptance contract is `action.yml`'s I/O, covered by L4 + L5. |

## Mandatory test properties

1. **Fixture-dominant self-test.** A fixture EvidenceBundle + policy MUST be
   fed through `decide()`/`run()` asserting the exact `allow` / `block` output.
   Inputs MUST be asymmetric and non-tautological — e.g. the SAME advisory
   bundle MUST flip ship → no-ship purely on the `advisory_blocks` policy knob.
2. **Fail-closed coverage.** Every wiring failure path (missing/unreadable
   bundle, both-or-neither policy source, invalid policy, unsupported
   predicate-uri, unexpected error) MUST assert a `block` decision.
3. **Credential redaction.** No secret/credential supplied via inputs (the
   reserved `cosign-key`, or a secret smuggled into a policy field) may appear
   in any output, the step-summary markdown, or any `info`/`warning`/`setFailed`
   log argument — on both allow and block paths.
4. **Kernel source of truth.** `SUPPORTED_PREDICATE_URI` MUST equal
   `GATE_RESULT_V1_URI` from `@intentsolutions/core` by identity (no local
   duplicate). Consumed gate-result rows MAY be narrowed through
   `readGateResultV1Row`, but only as an ADDITIVE advisory that never overrides
   the delegated decision. Evidence someone else signed is read one row at a
   time with the kernel per-row readers (`readGateResultV1Row`,
   `readEvidenceBundlePayload`): tests MUST prove that an authenticated row
   with a field this kernel version does not define is accepted with that
   field dropped before the binding checks and the delegated decision, that a
   malformed row (a violation of any known field or cross-field invariant)
   still refuses the evidence as `predicate-invalid`, that a dropped field
   cannot change a decision or stand in for an expected release value, that a
   row with a value this kernel does not know in any closed member never
   yields ship and never reaches the decision, that a Statement of another
   predicate type is kept and not interpreted, and that a mixed bundle is read
   row by row (`tests/per-row-reader.test.ts`). What this repo emits stays on
   the strict writer schemas.
5. **dist sync.** `dist/index.js` is a committed artifact. Any source change
   MUST be accompanied by a rebuild (`pnpm run build`); CI fails on a stale dist.
6. **Promotion provenance.** When `report-path` is supplied, tests MUST prove
   that the same promotion policy allows only a clean
   `audit-harness:ci:report-lineage` row plus a passing
   `j-rig:local:*` row, and blocks missing, advisory, malformed,
   stale-hash, or non-passing lineage evidence. The required local row must
   also carry valid `j-rig/skill-promotion/v1` identity, threshold, and
   executed no-regression evidence. Suite promotion must cover the
   report-plus-audit-manifest hash boundary. A skill-only policy remains
   supported when it explicitly requires a local row and the caller omits
   `report-path`; optional unknown rows retain delegated compatibility.

7. **Release binding.** Tests MUST prove, on the frozen release-decision
   controls (`tests/fixtures/release-decision-controls-2026-12-12`, each file
   checked against its recorded digest), that with the release bound the
   baseline allows while evidence for another revision and evidence for
   another artifact block with a reason naming the field; that a caller passing
   no binding input keeps the recorded decisions; that a required but missing
   expected value blocks; that missing, malformed, stale and incompatible
   evidence each block for their own reason; and that nothing in a row's
   metadata can supply an expected value or satisfy a required gate.
8. **Evaluated dimensions.** A required gate MUST NOT count as satisfied when
   it evaluated nothing. Every first-party production policy in this repo
   (`tests/fixtures/dogfood-policy.json`) MUST set
   `require_evaluated_dimensions: true`. Tests MUST prove, through the
   enforcing entry, that under that flag a required `pass` row with an empty
   `coverage.dimensions_evaluated` blocks while the same row with a dimension
   allows, and that a policy omitting the flag decides as before. The rule
   itself lives in `@intentsolutions/rollout-gate`; tests assert the Action's
   decision, never a local copy of the rule.

## CI gates (`.github/workflows/ci.yml`)

| Job | Gate |
|---|---|
| `check` | `audit-harness verify` → typecheck → `vitest run --coverage` → dist-sync (rebuild + `git diff --exit-code dist/`). |
| `lint-action-yaml` | `action.yml` is well-formed YAML with required `name`/`description`/`runs` + node `runs.main`. |
| `smoke-action` | runs the built action against allow + fail-row bundles and the generic-report promotion bundle, asserting emitted `decision`/`reasons`. |

## Changing this policy

Editing a threshold above requires a paired re-init of the hash manifest in the
same commit:

```bash
pnpm exec audit-harness init   # re-pin after a reviewed policy edit
```

An AI-proposed threshold edit without a paired `init` fails `audit-harness verify`
in CI by design.

## Incoming signed evidence boundary

The enforcing Action authenticates every row before advisory or delegated decision work.
Focused tests use real ephemeral P256 signatures, synthetic CA/CT/log keys, signed checkpoints,
and Merkle proofs through the pinned Sigstore verifier. TUF acquisition alone is substituted
with synthetic trusted material in offline tests; the crypto verifier is not mocked.
Private key status/current validity, OIDC identity, mixed valid/invalid log entries, exact
subject binding, bounded reads and descriptor cleanup have negative controls. Authenticated
malformed refiner advisory bodies keep their established nondisplay semantics.

Self-consumer fixtures use the vetted DSSE producer with an ephemeral key in memory and no
witnesses/network access. Their generated public policy is test admission, not independent
production trust enrollment. Invalid evidence must never reach decide(), including with
fail-on-block=false or dry-run=true. Global coverage and other policy floors above are unchanged.
