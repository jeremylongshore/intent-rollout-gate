# Gate a release with signed evidence

The `release-gate-v1.yml` reusable workflow authenticates the caller's evidence with its pinned
Action, evaluates the release policy, and binds every authenticated
row to the expected source revision before exposing an allow decision.

## Call the workflow

1. In your release workflow, upload the independently signed input as an
   Actions artifact containing `signed-rows.json` at its root. Publish
   the numeric `artifact-id` from the upload as a job output. The verifier
   downloads that exact artifact from the same workflow run.
2. Keep the verification policy in protected caller configuration. For OIDC,
   enroll the specific workflow identity and issuer. For an independently
   managed signing key, enroll its public key, status and validity window.
   Take this policy and the expected revision from reviewed configuration
   independent of the evidence producer's output. The workflow accepts the
   policy value supplied by the caller. Protect its source through repository
   permissions and review.
3. Add the [release gate job](examples/release.yml) to the same workflow.
   Pin the reusable workflow to a reviewed commit containing the signed-only
   interface. The example pins workflow commit `66825d1b3bcff92dc8556bcd31c6de00cbe63ae7`.
   Its `descriptive_metadata_gates` support comes from
   Action commit `06210a4611bc6fcb403f9869fcee67525c8d34f8` (v1.1.0) inside the workflow. Earlier
   workflow revisions invoking the v1.0.0 Action reject this policy field.
   Workflow revisions whose internal Action pin is
   `a04758ecbabf19d345193dfb83986c641f53c102` (v1.2.0) add the Action's own
   revision binding, the optional `expected-artifact-digests` input and the
   `require_evaluated_dimensions` policy field. Revisions pinning
   `4a37d448ba30b02ac68b23032131df11c399cbb8` (v1.3.0) also read signed evidence one
   row at a time with the Core 0.14.0 readers. The example moves to such a
   revision once a release contains it; until then, pin a reviewed `main`
   commit that carries it if you need those.
4. Protect downstream deployment with a successful job dependency and
   `needs.release-gate.outputs.decision == 'allow'`.

| Input | Value |
| --- | --- |
| `signed-artifact-id` | Required. One immutable, positive numeric artifact ID from this run. |
| `verification-policy-json` | Required. Independent signer policy JSON. |
| `policy-path` | Required. Path to the rollout policy JSON in the caller checkout. |
| `expected-source-commit` | Optional. Exact lowercase 40-character commit from protected caller configuration for an independently versioned source. Defaults to the checked-out release commit, including peeled tags. |
| `expected-artifact-digests` | Optional, from v1.2.0 workflow revisions. JSON object from protected caller configuration mapping exact gate IDs to the `sha256:<64 hex>` digest each must have evaluated. When supplied, the Action requires artifact binding. A mismatch is a block decision, reported like a policy block under `fail-on-block: false`. Empty (the default) leaves rows unbound to an artifact digest. |
| `fail-on-block` | Defaults to true. Set false to inspect an authenticated policy block without failing the job. Authentication and source-binding failures still fail the job. |

The pinned [artifact downloader][download] lists artifacts in the runner's
current run and filters that list by ID. The workflow omits the token and
cross-run lookup parameters. An ID outside that list fails the download.

The outputs are `decision` (`allow` or `block`) and `reasons` (JSON array).
All rows must bind the same source commit. The signer policy and required
gate identities define who may attest the evaluation. The row format carries
the source commit without a separate source-repository field. The verifier
uses read-only checkout permissions and leaves the uploaded evidence
available under its original artifact ID.

## Release binding in the Action

From workflow revisions that pin the v1.2.0 Action, the workflow resolves the
expected source revision once (`expected-source-commit`, or the checked-out
release commit) and passes it to the Action as `expected-commit-sha` with
`require-revision-binding: 'true'`, so the released Action refuses a row for
another revision before the policy decision. The workflow's own step then
binds every authenticated row to the expected revision a second time, so the
binding does not rest on one implementation. `expected-artifact-digests`, when
the caller supplies it, is passed through with `require-artifact-binding:
'true'`. Callers that invoke the Action directly use these inputs:

| Action input | Effect |
| --- | --- |
| `expected-commit-sha` | Every gate-result/v1 row must carry exactly this full commit SHA. |
| `require-revision-binding` | `'true'`: a missing `expected-commit-sha` blocks. Set it in production release workflows. |
| `expected-artifact-digests` | JSON object mapping exact gate IDs to the `sha256:<64 hex>` digest each must have evaluated. Each listed gate needs a row, and each of its rows must carry the digest as its subject digest and its `input_hash`. |
| `require-artifact-binding` | `'true'`: a missing `expected-artifact-digests` blocks. |

Take the expected values from the workflow context (`github.sha`), protected
configuration or a step of the release workflow that digests the artifact it
is about to publish. Never take them from the evidence or from a file a pull
request controls. The [README](../README.md#bind-the-decision-to-the-release)
lists the exact refusal reasons, and the [dogfood workflow][dogfood] shows a
first-party caller that sets all four inputs and proves that another revision,
another artifact and a missing expected revision each block.

## Migrate an existing caller

The existing `release-gate.yml` delegates to the immutable v1.0.0 workflow,
which offers command assembly and an opt-in signed branch. Its [immutable adoption guide][legacy] describes the inputs
for callers pinned to that revision. The released v1.0.0 **Action** blocks unsigned evidence. The separate
`release-gate-v1.yml` entry requires signed evidence on every call.

Replace the old job's commands with a producer job that supplies signed rows.
Enroll its signer, configure the required gates, and pass the resulting
artifact ID. Both pinned and branch-tracking callers keep their original interface until
they explicitly select the new workflow path.

The [bounded adopter inventory][inventory] records direct uses and its scan
limits. Each downstream repository controls its own pin and evidence producer.
New adopters can select the signed-only path independently of legacy callers.

## Verify the integration

The [workflow self-test][test] calls the reusable workflow with pre-signed
synthetic rows and checks an allow, an allow with the artifact digest bound,
and a named missing-gate block. It also exercises rejected inputs, unsigned
evidence in report-only mode, a valid signature for a stale source commit,
and the pinned Action refusing authentic rows for another revision. It checks
that the workflow passes the resolved revision to the Action with
`require-revision-binding` set.

[download]: https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/src/download-artifact.ts#L67-L138
[legacy]: https://github.com/jeremylongshore/intent-rollout-gate/blob/cd711f9096781655166f9867dc83784063758ca5/docs/release-gate.md
[inventory]: ../000-docs/012a-RR-REFF-rollout-consumer-migration-inventory.json
[test]: ../.github/workflows/release-gate-self-test.yml
[dogfood]: ../.github/workflows/dogfood.yml
