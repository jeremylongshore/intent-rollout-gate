# Gate a release with signed evidence

The reusable workflow authenticates the caller's evidence with the released
v1.0.0 Action, evaluates the release policy, and binds every authenticated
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
   independent of the evidence producer's output.
3. Add the [release gate job](examples/release.yml) to the same workflow.
   Pin the reusable workflow to a reviewed commit containing the signed-only
   interface. The separate Action pin inside it is
   `cd711f9096781655166f9867dc83784063758ca5` (v1.0.0).
4. Protect downstream deployment with a successful job dependency and
   `needs.release-gate.outputs.decision == 'allow'`.

| Input | Value |
| --- | --- |
| `signed-artifact-id` | Required. One immutable, positive numeric artifact ID from this run. |
| `verification-policy-json` | Required. Independent signer policy JSON. |
| `policy-path` | Required. Path to the rollout policy JSON in the caller checkout. |
| `expected-source-commit` | Optional. Exact lowercase 40-character commit from protected caller configuration for an independently versioned source. Defaults to the checked-out release commit, including peeled tags. |
| `fail-on-block` | Defaults to true. Set false to inspect an authenticated policy block without failing the job. Authentication and source-binding failures still fail the job. |

The outputs are `decision` (`allow` or `block`) and `reasons` (JSON array).
All rows must bind the same source commit. The signer policy and required
gate identities define who may attest the evaluation. The row format carries
the source commit without a separate source-repository field. The verifier
uses read-only checkout permissions and leaves the uploaded evidence
available under its original artifact ID.

## Migrate an existing caller

The workflow frozen in v1.0.0 still offers command assembly and an opt-in
signed branch. Its [immutable adoption guide][legacy] describes the inputs
for callers pinned to that revision. The v1.0.0 **Action** verifies signed
rows exclusively. The next reusable workflow revision makes signed evidence
mandatory and removes command collection, toolchain setup, and bundle upload.

Replace the old job's commands with a producer job that supplies signed rows.
Enroll its signer, configure the required gates, and pass the resulting
artifact ID. Callers pinned to earlier workflow SHAs can migrate on their
own schedule. Callers tracking a branch must supply the new inputs before
adopting this workflow revision.

The [bounded adopter inventory][inventory] records direct uses and its scan
limits. Each downstream repository controls its own pin and evidence producer.
Updating this reusable workflow changes Gate's own default-branch consumer.

## Verify the integration

The [workflow self-test][test] calls the reusable workflow with pre-signed
synthetic rows and checks both an allow and a named missing-gate block. It
also exercises rejected inputs, unsigned evidence in report-only mode, and a
valid signature for a stale source commit.

[legacy]: https://github.com/jeremylongshore/intent-rollout-gate/blob/cd711f9096781655166f9867dc83784063758ca5/docs/release-gate.md
[inventory]: ../000-docs/012a-RR-REFF-rollout-consumer-migration-inventory.json
[test]: ../.github/workflows/release-gate-self-test.yml
