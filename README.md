# intent-rollout-gate

<!-- intent-select-partner:start -->
<p><a href="https://intentsolutions.io/"><img src="https://raw.githubusercontent.com/intent-solutions-io/.github/b82af5d3e7951d85e39ea9e65cc24ee8278722a7/assets/brand/claude-select-partner.svg" alt="Intent Solutions: Claude Partner Network Select Services Partner" width="300" height="95" /></a></p>

Intent Solutions is a Claude Partner Network Select Services Partner.
<!-- intent-select-partner:end -->

Part of the **[Intent Eval Platform](https://github.com/intent-solutions-io/intent-eval-platform)** — the umbrella grouping the platform's six repos: five converge via a shared Evidence Bundle schema (`intent-eval-core`, `intent-eval-lab`, `audit-harness`, `j-rig-skill-binary-eval`, `intent-rollout-gate`), plus `intent-eval-dashboard` as a satellite consumer (not part of the convergence taxonomy).

**Action v1 requires signed evidence and a Node 24-compatible runner.** The
Action authenticates each incoming Statement against independently configured
trust, then delegates the rollout decision to `@intentsolutions/rollout-gate`.
The `v0` line accepts legacy unsigned evidence.

A GitHub Action that consumes [Evidence Bundles](https://github.com/jeremylongshore/intent-eval-lab/tree/main/specs/evidence-bundle) (collections of signed [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) rows under predicateType `https://evals.intentsolutions.io/gate-result/v1`) and decides **allow** or **block** for a CI pipeline based on a declared rollout policy.

The Rollout Gate is the **fourth repo** in the Intent Eval Platform convergence, alongside:

| Sister repo | Role | License |
| --- | --- | --- |
| [`intent-eval-lab`](https://github.com/jeremylongshore/intent-eval-lab) | Methodology, Evidence Bundle spec, Intentional Mapping taxonomy, OTel RFC | Apache 2.0 |
| [`audit-harness`](https://github.com/jeremylongshore/intent-audit-harness) | Deterministic static gates—emits Evidence Bundle `gate-result/v1` rows | Apache 2.0 |
| [`j-rig-binary-eval`](https://github.com/jeremylongshore/j-rig-skill-binary-eval) | 7-layer behavioral judgment harness—emits and consumes Evidence Bundle rows; home of the `@intentsolutions/rollout-gate` decision library | Apache 2.0 |
| **`intent-rollout-gate`** *(this repo)* | **Thin GitHub Action shell—delegates the ship/no-ship decision to `@intentsolutions/rollout-gate`** | **Apache 2.0** |

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/U5S225PTME)

## How v1 evaluates a rollout

1. **Authenticates every signed row** in the bounded `sigstore-dsse-rows/v1` file
   at `bundle-path`, using externally trusted `verification-policy-json`.
   Sigstore verifies signatures, certificate identities and claimed inclusion proofs;
   invalid or unsigned evidence blocks before decision or advisory processing.
   Each authenticated row is then read on its own with the kernel per-row
   readers from `@intentsolutions/core` (`readGateResultV1Row`,
   `readEvidenceBundlePayload`). Every field this kernel version defines is
   enforced, and a malformed gate-result/v1 row blocks as `predicate-invalid`.
   A field added by a later kernel revision does not fail the row: it is
   dropped, so neither the binding checks nor the delegated decision ever see
   it, and it can carry no authority. A row whose closed member
   (`gate_decision`, `advisory_severity`, `replay_fidelity_level` or
   `coverage_detail[].status`) holds a value this kernel does not know, and a
   Statement of another predicate type, are reported by row index and member
   path. Such a row is not covered and never counts toward ship: it is removed
   before the binding checks and the delegated decision, the other rows are
   still evaluated, and the run blocks.
2. **Resolves the rollout policy** from exactly one of `policy-path` (a JSON
   file) or `policy-json` (an inline JSON string). Both or neither → block.
3. **Optionally binds the decision to the release being decided.** With
   `expected-commit-sha`, every row must carry that exact `commit_sha`. With
   `expected-artifact-digests`, each listed gate must have evaluated exactly
   the listed bytes. Evidence for another revision or another artifact blocks,
   however valid its signature. See
   [Bind the decision to the release](#bind-the-decision-to-the-release).
4. **Optionally binds a generic report** supplied through `report-path` to the
   exact report bytes. Promotion then requires one passing
   `audit-harness:ci:report-lineage` row with the matching input hash and subject
   digest, selected Grader identity, Run counts, clean sample-balance metadata,
   and matching report schema. Suite reports additionally require
   `audit-manifest-path`, because the producer hashes the report, a NUL
   separator, and the verified audit manifest together. This is a provenance
   preflight; it does not re-implement rollout algebra.
5. **Verifies required real-skill promotion evidence.** A policy pattern that
   matches `j-rig:local:*` activates the additive
   `j-rig/skill-promotion/v1` preflight. It binds run, skill, profile, Grader,
   threshold, and executed no-regression evidence; missing, stale, advisory,
   or inconsistent producer metadata blocks before delegation. Optional
   unknown local rows retain the delegated package's compatibility behavior.
6. **Delegates the decision** for verified rows to `decideAuthenticated(bundle, policy)` from
   [`@intentsolutions/rollout-gate@2.5.0`](https://www.npmjs.com/package/@intentsolutions/rollout-gate).
   Row validation reuses the kernel `@intentsolutions/core` gate-result/v1
   schemas — no schema is re-declared anywhere in this repo.
7. **Reports**: `decision` + `reasons` outputs, a markdown step summary with
   the required-gate table and every blocking row, and a failing exit on
   `block` (unless `fail-on-block: 'false'`).

**Fail closed, everywhere.** Missing/unreadable/invalid-JSON bundle file,
ambiguous policy inputs, garbage policy, malformed bundle, empty bundle,
schema-invalid rows, missing or non-passing required gates, forbidden
decisions, evidence for another revision or artifact when the release is
bound, unexpected wiring errors — all produce `decision=block` with every
contributing reason listed. There is no silent pass.

Composable partial attestation (Evidence Bundle SPEC R2) still applies: a
bundle that covers three of six MM categories can pass — if the declared
policy only requires those three.

## Quickstart

Place the admitted producer’s signed rows at the bundle path used in the step below.
Configure `ROLLOUT_VERIFICATION_POLICY_JSON` in the protected caller independently
of that artifact. The rollout policy identifies the gates required for this release.

```yaml
- uses: jeremylongshore/intent-rollout-gate@4a37d448ba30b02ac68b23032131df11c399cbb8 # v1.3.0
  id: gate
  with:
    bundle-path: evidence/signed-rows.json
    verification-policy-json: ${{ vars.ROLLOUT_VERIFICATION_POLICY_JSON }}
    policy-path: tests/rollout-policy.json
    expected-commit-sha: ${{ github.sha }}
    require-revision-binding: 'true'
```

Test the new producer and caller together before replacing an immutable v0 pin.
For rollback, restore the previous producer and Action pins together. That
legacy pair accepts unsigned rows.

A tag release signs dashboard evidence after the namespace checks. Distribution signing is a separate manual operation. Its dry-run uses a local ephemeral identity.

### Bind the decision to the release

Signature verification proves who produced a row and that the row is
internally consistent. It does not prove the row is about this release: a
valid, passing row from an older revision, or about other bytes, authenticates
just as well. Two inputs close that gap. They ship in `v1.2.0`, the release
the Action commit pinned in this README names; an earlier Action does not
accept them.

```yaml
- name: Digest the artifact this workflow is about to release
  id: artifact
  run: echo "digest=sha256:$(sha256sum dist/package.tgz | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"

- uses: jeremylongshore/intent-rollout-gate@4a37d448ba30b02ac68b23032131df11c399cbb8 # v1.3.0
  with:
    bundle-path: evidence/signed-rows.json
    verification-policy-json: ${{ vars.ROLLOUT_VERIFICATION_POLICY_JSON }}
    policy-path: tests/rollout-policy.json
    expected-commit-sha: ${{ github.sha }}
    require-revision-binding: 'true'
    expected-artifact-digests: '{"bench:ci:package": "${{ steps.artifact.outputs.digest }}"}'
    require-artifact-binding: 'true'
```

- **Revision.** `expected-commit-sha` is the full 40-character commit being
  released. Every gate-result/v1 row must carry exactly that `commit_sha`.
- **Artifact.** `expected-artifact-digests` is a JSON object that maps exact
  gate IDs to the `sha256:<64 hex>` digest that gate must have evaluated. Each
  gate hashes its own input (a package, a report, a source tree), so there is
  no single release digest: you name the gates that evaluate the released
  artifact. For every listed gate at least one row must be present, and each of
  its rows must carry the digest as both its subject digest and its
  `input_hash`. Gates you do not list are not artifact-bound.
- **Required binding.** Both inputs are optional, so a caller that passes
  neither keeps the earlier behaviour. A production release workflow sets
  `require-revision-binding: 'true'` (and `require-artifact-binding: 'true'`
  where it knows the digest). A missing expected value then blocks, so the
  binding cannot be lost to an empty expression or a renamed step output.
- **Where the expected values come from.** Only from these inputs: the
  workflow context (`github.sha`), protected configuration, or a step of the
  release workflow itself. Never from the evidence, and never from a file a
  pull request controls. Nothing a row says about itself, in its predicate or
  its `metadata`, can supply or replace an expected value.

| Evidence | Refusal reason |
| --- | --- |
| Row for another revision (stale or replayed) | `gate '<id>' at index <n> has commit_sha <sha>, not the expected release commit <sha> (expected-commit-sha)` |
| Row whose subject digest is for other bytes | `gate '<id>' at index <n> has subject digest <hex>, not the expected artifact digest <hex> (expected-artifact-digests)` |
| Row whose `input_hash` is for other bytes | `gate '<id>' at index <n> has input_hash <digest>, not the expected artifact digest <digest> (expected-artifact-digests)` |
| Listed gate with no row | `expected-artifact-digests names gate '<id>', but the evidence has no gate-result/v1 row for it` |
| `require-revision-binding` set, no expected revision | `expected-commit-sha is required by require-revision-binding, but no expected release commit was supplied` |
| `require-artifact-binding` set, no expected digests | `expected-artifact-digests is required by require-artifact-binding, but no expected artifact digest was supplied` |
| Expected revision is not a full commit SHA | `expected-commit-sha must be a full 40-character hex commit SHA` |
| Expected digests are not a valid mapping | `expected-artifact-digests must be a JSON object that maps at least one exact gate ID to a sha256:<64 hex> digest` |

Binding runs after authentication and before the policy decision, so
`verification-status` is `verified` and `decision` is `block`.

### Legacy v0.3.2 caller

Each gate prints one gate-result envelope (`--json`), and
`audit-harness emit-evidence --append-to` collects the envelopes into the
JSON-array bundle the v0.3.2 Action reads. `--append-to` validates every row, refuses
a duplicate row id, and writes atomically. Use `--output FILE` to write a single
Statement instead. `--out` is a deprecated alias of `--output`.

`--append-to` ships in `@intentsolutions/audit-harness` 1.5.1 and later. The
reference release workflow below installs 1.5.1 from npm and verifies the
tarball against its pinned sha512 before running it.

```yaml
# .github/workflows/ci.yml
name: ci
on:
  push:
    branches: [main]

jobs:
  rollout-decision:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: npm ci
      - run: |
          rm -f evidence/bundle.json
          npx audit-harness verify --json | npx audit-harness emit-evidence --append-to evidence/bundle.json
      - uses: jeremylongshore/intent-rollout-gate@v0.3.2
        id: gate
        with:
          bundle-path: evidence/bundle.json
          policy-json: |
            {
              "required_gates": ["audit-harness:ci:*"],
              "forbid_decisions": ["fail", "error"]
            }
      - run: echo "decision=${{ steps.gate.outputs.decision }}"
```

### Gate a tag release

Use the [reusable release gate](docs/release-gate.md) to authenticate signed
evidence uploaded by a producer in the same workflow run. It checks each row
against your protected signer policy and expected source commit before
reporting the rollout decision. The [caller example](docs/examples/release.yml)
shows the job dependency and inputs. Workflow revisions whose internal Action
pin is `06210a4611bc6fcb403f9869fcee67525c8d34f8` (v1.1.0) support scoped receipt
policies. Revisions whose internal pin is
`a04758ecbabf19d345193dfb83986c641f53c102` (v1.2.0) also pass the expected
source commit to the Action's own revision binding, accept an optional
`expected-artifact-digests` input, and accept `require_evaluated_dimensions`
in the release policy. Revisions whose internal pin is
`4a37d448ba30b02ac68b23032131df11c399cbb8` (v1.3.0) also read signed evidence
one row at a time with the Core 0.14.0 readers: a row this Action cannot
interpret is reported, never counted toward ship, and blocks.

For generic report promotion, make the report and its lineage evidence one
explicit hand-off. The report file is kept unsigned and local; the Evidence
Bundle row is the attested statement about those exact bytes:

```yaml
      - uses: jeremylongshore/intent-rollout-gate@4a37d448ba30b02ac68b23032131df11c399cbb8 # v1.3.0
        id: promotion
        with:
          bundle-path: evidence/signed-promotion-rows.json
          verification-policy-json: ${{ vars.ROLLOUT_VERIFICATION_POLICY_JSON }}
          policy-path: tests/promotion-policy.json
          report-path: evidence/generic-report.json
          # Required only for j-rig/suite-report/v1:
          # audit-manifest-path: evidence/eval-suite-audit.json
```

The promotion policy should require both `audit-harness:ci:report-lineage` and
the actual J-Rig skill row pattern `j-rig:local:*`. The J-Rig row must carry
`j-rig/skill-promotion/v1` metadata with an executed clean regression
comparison; a legacy row is rejected once the policy requires it. A skill-only
caller can omit `report-path` while keeping a policy that explicitly requires
only its skill gate. Omitting the input must never weaken a policy that
requires the lineage gate.

### Policy document shape

```json
{
  "required_gates": ["audit-harness:ci:*"],
  "forbid_decisions": ["fail", "error"],
  "advisory_blocks": false,
  "allow_unknown_gates": true,
  "forbid_providers": ["stub"],
  "require_ground_truth": true,
  "require_evaluated_dimensions": true
}
```

`required_gates` patterns match `gate_id` values; `*` is the only wildcard.
`require_evaluated_dimensions` (default `false`, from `v1.2.0`) decides whether
a required gate can be satisfied by a row that checked nothing. With `true`, a
required gate is satisfied only by passing rows that each evaluated at least
one coverage dimension. A `pass` whose `coverage.dimensions_evaluated` is empty
blocks with
`required gate '<pattern>' passed without evaluating any coverage dimension ('<gate id>')`.
With the field omitted or `false`, `pass` alone satisfies a required gate, as
in every earlier release. Set it to `true` in a production release policy: a
gate that ran and skipped everything is not evidence. The policy schema is
closed, so the v1.1.0 Action and earlier refuse a policy that carries this
field; add it when the caller pins `v1.2.0` or later. This repository's own
dogfood policy and the policies its release-gate self-test passes to
`release-gate-v1.yml` set it.
`forbid_providers` (default `["stub"]`) by default blocks a row whose
`predicate.metadata.provider` is listed, and `require_ground_truth` (default
`true`) by default blocks a row whose `predicate.metadata.ground_truth` is `false`, as
described in J-Rig's `STUB-PROVIDERS.md` § 3. Rows without those
fields, such as deterministic gates, are unaffected; accepting stub evidence
takes both `"forbid_providers": []` and `"require_ground_truth": false`.
These two switches apply to **every row** in the bundle. On the released
v1.0.0 Action, a release owner who treats provider and ground-truth annotations
as descriptive for an entire set of generic build/test receipts can use:

```json
{
  "required_gates": ["bench:ci:build", "bench:ci:test"],
  "allow_unknown_gates": false,
  "forbid_decisions": ["fail", "error"],
  "forbid_providers": [],
  "require_ground_truth": false
}
```

The exact gate IDs and `allow_unknown_gates: false` restrict this example to
its two generic receipt types. Keep the provider and ground-truth checks for
policies that admit J-Rig measurements and depend on their provenance.
Signer verification, subject binding, and required passing decisions still
apply to the two generic gates. Use a reviewed policy supplied independently
of the signed receipt.

On Action revisions bundling rollout-gate 2.3.0, a release owner can classify
individual generic gate-result IDs as descriptive in the protected rollout
policy. For example:

```json
{
  "required_gates": ["bench:ci:build", "j-rig:local:review"],
  "descriptive_metadata_gates": ["bench:ci:build"],
  "allow_unknown_gates": false
}
```

The list defaults to empty and accepts exact subject IDs. The release owner
must authorize the **single signer** in the protected verification policy to
produce every listed ID for this invocation. Keep separate invocations for
signers with different gate assignments. The raw compatibility helper blocks
any policy with a nonempty list. Only the listed
gate-result IDs skip the two metadata checks. Every other row, including
optional J-Rig measurements, keeps the owner's provider and ground-truth
checks. The signed Action still verifies every receipt, validates its schema,
checks required passing decisions, and applies its report-binding and required
skill-promotion checks where applicable. The immutable v1.0.0 Action rejects
the new field.

Defaults (everything except `required_gates` is optional) are the fail-closed
ones documented by
[`@intentsolutions/rollout-gate`](https://www.npmjs.com/package/@intentsolutions/rollout-gate).
Parsing a policy out of `tests/TESTING.md` directly stays deferred per
[DR-002 § 5](./000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md).

## Action v1 inputs

Supply trust JSON from protected workflow configuration, never the evidence or arbitrary
PR-head content. OIDC uses exact issuer and workflow certificate identity plus verified
public Sigstore TUF roots. Key mode uses an enrolled public PEM, keyHint, active status,
validity dates and explicit inclusion requirement. No private signing key is needed.

| Input | Required | Default | Purpose |
| --- | --- | --- | --- |
| `bundle-path` | yes | — | Signed artifact set `{ "format": "sigstore-dsse-rows/v1", "rows": [...] }`, at most16MiB/256independently signed rows. No unsigned fallback. |
| `verification-policy-json` | yes | — | Trusted incoming key or exact OIDC identity configuration, at most 64 KiB; missing/invalid trust blocks. |
| `report-path` | no | `''` | Optional exact J-Rig `unified-report/v1` or `suite-report/v1` JSON projection. When set, one passing `audit-harness:ci:report-lineage` row must match its bytes, subject digest, Grader identity, Run counts, sample-balance metadata, and schema. |
| `audit-manifest-path` | no | `''` | Required with `suite-report/v1` when `report-path` is set; binds the exact J-Rig audit-manifest bytes used by `report-lineage`. Invalid without `report-path` or with `unified-report/v1`. |
| `expected-commit-sha` | no | `''` | Full 40-character commit SHA of the release being decided, normally `${{ github.sha }}` from protected workflow configuration. When set, every gate-result/v1 row must carry exactly this `commit_sha`; a row for another or an abbreviated revision blocks. Empty keeps the previous behaviour, which does not bind evidence to a revision, unless `require-revision-binding` is set. |
| `require-revision-binding` | no | `'false'` | `'true'` in production release workflows: a missing `expected-commit-sha` blocks. Empty or `'false'` keeps it optional. Any other value is treated as `'true'` (fail closed). |
| `expected-artifact-digests` | no | `''` | JSON object, at most 64 KiB, mapping exact gate IDs to the `sha256:<64 hex>` digest each gate must have evaluated. Each listed gate needs at least one row, and each of its rows must carry the digest as its subject digest and its `input_hash`. Unlisted gates are not artifact-bound. Supply it from protected configuration or a trusted workflow step, never from evidence. |
| `require-artifact-binding` | no | `'false'` | `'true'` when the workflow knows the digest of what it releases: a missing `expected-artifact-digests` blocks. Same parsing as `require-revision-binding`. |
| `policy-path` | one of | `''` | Path to the rollout policy JSON document. Exactly one of `policy-path` / `policy-json` is required. |
| `policy-json` | one of | `''` | Inline rollout policy JSON string. Exactly one of `policy-path` / `policy-json` is required. |
| `fail-on-block` | no | `'true'` | `'true'`: a block decision fails the job. `'false'`: report-only. Anything other than an explicit `'false'` fails on block (fail closed). |
| `policy-file` | no | `''` | **Deprecated** alias for `policy-path` (v0.0.x name). The old `tests/TESTING.md` default is gone. |
| `predicate-uri` | no | `gate-result/v1` URI | **Reserved.** Only the stable v1 URI is supported; any other value blocks. |
| `rekor-url` | no | `https://rekor.sigstore.dev` | **Reserved.** Decision-row Rekor anchoring is reserved in v1.0.0 (DNSSEC + CAA pre-condition gates it); ignored. |
| `cosign-key` | no | `''` | **Reserved.** Decision-row signing is reserved in v1.0.0; setting it warns and performs no signing. |
| `dry-run` | no | `'false'` | **Deprecated** alias for `fail-on-block: 'false'` (v0.0.x name). |

## Outputs

| Output | Purpose |
| --- | --- |
| `verification-transparency` | `all-inclusion` when every authenticated row has verified inclusion; `contains-private-unanchored` when at least one row is privately signed without inclusion; `not-verified` before authentication. Also shown in the summary; independent of the verdict. |
| `verification-failure-class` | Set only when `verification-status` is `failed`: `trust-configuration`, `artifact-missing`, `artifact-format`, `signature-missing`, `untrusted-signer`, `signature-invalid`, `statement-unsupported`, `predicate-invalid`, `subject-binding`, `transparency` or `unclassified`. The block reason repeats it with the failing row index. Every class blocks; the class says which check refused the evidence and carries no key, certificate, path or identity detail. `artifact-missing` means the evidence file is absent; `artifact-format` means a file is present but is not a readable signed artifact set. With a keyed signer, a payload edited after signing and a signature by another key under the trusted hint are both `signature-invalid`. |
| `verification-status` | `verified` after every row authenticates; `failed` on trust/authentication/format failure; `not-verified` if earlier wiring validation stops execution. Independent of the policy verdict and report-only exit knobs. |
| `decision` | `allow` or `block`, verbatim from `@intentsolutions/rollout-gate` (`allow` ≙ ship, `block` ≙ no-ship in the pre-implementation vocabulary; `not-implemented` is retired). |
| `reasons` | JSON array string of every blocking reason — empty array exactly when `decision` is `allow`. |
| `summary` | Markdown decision summary (required-gate table + blocking rows + reasons). Also written to the job step summary. |
| `signed-decision-row-path` | Reserved — empty in v1.0.0; populated once decision-row signing lands (DR-002 § 6.3). |

## Development

```bash
pnpm install --frozen-lockfile
pnpm run check        # format:check (prettier) + typecheck + vitest unit tests
pnpm run build        # esbuild bundle src/main.ts → dist/index.js (node22.22 target; supported Node `^22.22.2 || ^24.15.0 || >=26.0.0`)
pnpm run dist:check   # rebuild + git diff --exit-code dist/
```

`dist/index.js` is **committed** (GitHub Actions convention) and CI fails any
PR whose dist is out of sync with `src/`. The runtime declared in `action.yml`
is `node24`; the v1 bundle targets Node 22.22 and requires
Node `^22.22.2 || ^24.15.0 || >=26.0.0`. This is an explicit runtime migration from the
published Node 20-compatible line, not a change to existing immutable artifacts.

**Thin-shell rule:** this repo must never re-implement gate semantics, policy
interpretation, or predicate evaluation. If decision behavior needs to change,
change it in `@intentsolutions/rollout-gate` (in the
[`j-rig-skill-binary-eval`](https://github.com/jeremylongshore/j-rig-skill-binary-eval)
monorepo) and bump the dependency here.

## Project status

| Milestone | Status |
| --- | --- |
| **M4—Substantive bootstrap** | DONE. Repo, design doc, no-op action stub. |
| **M5—Implementation** | **DONE (v0.1.0).** Runtime locked to TypeScript by [DR-002](./000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md); decision logic delegated to `@intentsolutions/rollout-gate@2.0.0`. Consumption contract frozen + production-Rekor signing of the committed `dist/` enabled at v0.2.0; release/provenance pipeline hardened at v0.3.0. |
| **M6—First adopter** | Audit Harness verified real signed J-Rig evidence in the [hosted pilot](https://github.com/jeremylongshore/intent-audit-harness/actions/runs/46767729995). Ordinary v0 callers migrate independently. |
| **Decision-row signing** | Pending. `rollout-decision/v1` signing + Rekor anchoring behind the DNSSEC + CAA pre-condition (DR-004 § 6.1, DR-002 § 6.3). |

## License

[Apache 2.0](./LICENSE)—see `LICENSE` and [NOTICE](./NOTICE) at repo root.

Aligns with the rest of the Intent Eval Platform ecosystem (`intent-eval-lab`, `intent-eval-core`, `audit-harness`, `j-rig-binary-eval`)—every repo ships under a single OSI-approved license with explicit patent-grant language.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Decision-logic changes belong upstream in `@intentsolutions/rollout-gate`, not here (thin-shell rule above).

## Security

See [SECURITY.md](./SECURITY.md). The Rollout Gate will emit signed in-toto attestations against an immutable predicate URI; security-relevant constraints (DNSSEC pre-condition for Rekor push, predicate URI immutability) bind here.

The Action repository's own signed dashboard evidence is documented in
[Canonical Dashboard Evidence](000-docs/012-AT-SPEC-canonical-dashboard-evidence-2026-10-12.md).
