# CLAUDE.md—intent-rollout-gate

Guidance for Claude Code when working in `/home/jeremy/000-projects/intent-eval-platform/intent-rollout-gate/`.

## What this repo is

A GitHub Action that consumes an [Evidence Bundle](https://github.com/jeremylongshore/intent-eval-lab/tree/main/specs/evidence-bundle) and emits a ship / no-ship / advisory decision for the consuming repository's CI pipeline. One of the **five** repos in the Intent Eval Platform convergence (the kernel `intent-eval-core` is the source-of-truth the other four consume).

| Sister repo                                                                             | Role                                                                                                           |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [`intent-eval-core`](https://github.com/jeremylongshore/intent-eval-core)               | Canonical contracts kernel — the 14 canonical entities + `gate-result/v1` predicate schema every repo consumes |
| [`intent-eval-lab`](https://github.com/jeremylongshore/intent-eval-lab)                 | Methodology + Evidence Bundle SPEC + Intentional Mapping taxonomy + OTel RFC                                   |
| [`intent-audit-harness`](https://github.com/jeremylongshore/intent-audit-harness)       | Static gates (escape-scan, harness-hash, CRAP, arch, bias, gherkin-lint)—emits Evidence Bundle rows            |
| [`j-rig-skill-binary-eval`](https://github.com/jeremylongshore/j-rig-skill-binary-eval) | 7-layer behavioral judgment harness—emits Evidence Bundle rows                                                 |
| **`intent-rollout-gate`** _(this)_                                                      | **Consumes the Evidence Bundle, decides ship/no-ship**                                                         |

The convergence couples at the schema layer (the `gate-result/v1` predicate URI), not via package consolidation. Each repo has its own `.git`, its own license, its own release cycle.

## Where the source-of-truth design lives

- **System brief § 8 + § 9**—the design narrative for what this action does and how it sits in the journey: [`intent-eval-lab/000-docs/007-DR-BRIEF-intent-eval-platform-system-brief-2026-05-11.html`](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/007-DR-BRIEF-intent-eval-platform-system-brief-2026-05-11.html).
- **Evidence Bundle SPEC**—what this action consumes: [`intent-eval-lab/specs/evidence-bundle/v0.1.0-draft/SPEC.md`](https://github.com/jeremylongshore/intent-eval-lab/blob/main/specs/evidence-bundle/v0.1.0-draft/SPEC.md). R14–R16 are the policy-consumption contract this action implements.
- **Architecture design doc (in-repo)**—`000-docs/001-DR-DESIGN-rollout-gate-architecture-2026-05-12.md`. Names the deferred decisions, especially the runtime language choice.
- **Build journey master plan**—local-only at `~/.claude/plans/se-the-council-bubbly-frog.md` (maintainer-side). Public mirror via the convergence umbrella issue [`intent-eval-lab#4`](https://github.com/jeremylongshore/intent-eval-lab/issues/4).
- **ISEDC Decision Records**—Phase B council records in [`intent-eval-lab/000-docs/004-AT-DECR-…`](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/004-AT-DECR-isedc-council-record-2026-05-10.md), 005, and 006. The CISO binding constraints in DR-004 § 6 apply directly to this repo (predicate URI immutability, DNSSEC pre-condition for Rekor push).

## Project status—milestone gates

| Milestone                       | Status                                                                                                                                                                                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M4**—substantive bootstrap    | DONE. Repo exists; design doc landed.                                                                                                                                                                                                                                                               |
| **M5**—implementation           | **DONE (current line v1.3.0; v0.1.0 was the experimental MVP, v0.2.0 froze the consumption contract).** Runtime locked to TypeScript by DR-002 (`000-docs/004-AT-DECR-runtime-language-typescript-2026-06-10.md`); decision logic delegated to the published `@intentsolutions/rollout-gate@2.5.0`. |
| **M6**—first downstream adopter | Audit Harness verified a real signed J-Rig row in [run 46767729995](https://github.com/jeremylongshore/intent-audit-harness/actions/runs/46767729995). Ordinary v0 callers migrate independently.                                                                                                                                                                                                                     |
| **Decision-row signing**        | NOT STARTED. `rollout-decision/v1` emit + sign + Rekor anchor behind the DNSSEC + CAA pre-condition (DR-004 § 6.1).                                                                                                                                                                                 |

**THIN SHELL rule (Blueprint A, DR-018 § 9.2):** this repo must never contain decision logic. `decideAuthenticated()` / `decide()` / `parsePolicy()` and all gate semantics live in the published `@intentsolutions/rollout-gate` package (j-rig monorepo). If decision behavior must change, change it upstream and bump the dependency here. PRs re-implementing gate semantics locally are out of order.

**One exception to "no logic":** the shell reads each consumed `gate-result/v1` predicate body with the kernel's per-row reader `readGateResultV1Row` (`@intentsolutions/core` 0.14.0) as an ADVISORY check (`countKernelInvalidPredicates`) — a malformed body surfaces a `core.warning` but never blocks; the decision stays 100% delegated.

**Per-row readers for evidence someone else signed, writer schemas for what this repo emits.** `src/verification/verify-row.ts` reads each authenticated `gate-result/v1` predicate with `readGateResultV1Row` and hands on the reader's `row`, not the signed original: every known field and cross-field invariant is enforced (`malformed` → `predicate-invalid`, which refuses the whole set exactly as before), and a field a later kernel revision adds is dropped before the binding checks and the delegated decision. `payloadBytes` stays the exact signed bytes. Two kinds of authenticated row are kept as signed and not interpreted there (RFC 017 § 8): a `not_valid` row (a closed member holds a value this kernel does not know) and a well-formed Statement of another predicate type. `src/run.ts` then reads the whole bundle with `readEvidenceBundlePayload` (`readUncoveredRows`), reports each such row by index and member path (never the unknown value), and removes it before the binding checks and the delegated decision: it is not covered and never counts toward ship, the other rows are still evaluated, and the run blocks, as the delegated package blocks any row it cannot read. Whether an unreadable row could ever be ignored is a policy question for `@intentsolutions/rollout-gate`, not this shell; do not loosen it here. The advisory `skill-refiner-pass/v1` type keeps its own handling. Never pass an unparsed or not-valid predicate downstream, and never move an emitter (`scripts/dogfood-bundle.mjs`, `ci/emit-evidence.ts`, `ci/assemble-manifest.ts`) to a reader. `tests/reader-schema.test.ts` and `tests/per-row-reader.test.ts` hold both sides.

The optional `report-path` input is also wiring, not decision logic. It binds
exact generic-report bytes to one passing `audit-harness:ci:report-lineage` row
and checks the producer's selected Grader, Run-count, sample-balance, schema,
and subject-digest metadata before delegation. Suite reports additionally bind
the exact audit-manifest bytes through `audit-manifest-path`. It must never interpret
thresholds or regression algebra locally.

Release binding is wiring too. `expected-commit-sha` and
`expected-artifact-digests` hold authenticated rows to the revision and the
artifact digests the caller states, and `require-revision-binding` /
`require-artifact-binding` make a missing expected value a refusal. The
expected values come only from those protected inputs, never from a row or its
metadata. This repo's own dogfood workflow sets all four.

A required gate must not count as satisfied when it evaluated nothing. That
rule is the policy field `require_evaluated_dimensions` in
`@intentsolutions/rollout-gate` 2.4.0 (default `false` through 2.x). Every
first-party production policy here sets it to `true`
(`tests/fixtures/dogfood-policy.json`, and the `scoped-policy.json` and
`missing-gate-policy.json` fixtures that the self-test passes to
`release-gate-v1.yml`, which pins the v1.2.0 Action); do not remove it, and
add it to any new first-party policy. `tests/fixtures/release-gate/policy.json`
does not carry it: the legacy `release-gate.yml` delegates it to the immutable
v1.0.0 workflow, whose Action's closed policy schema refuses the field.

`release-gate-v1.yml` passes the resolved expected source commit to the Action
(`expected-commit-sha` with `require-revision-binding: 'true'`) and keeps its
own shell binding step after the Action. Keep both.

When a required policy pattern matches a `j-rig:local:*` row, the shell also
checks the additive `j-rig/skill-promotion/v1` producer contract: run and
snapshot identity, selected Grader, clean thresholds, and an executed
no-regression comparison. Missing, legacy, advisory, stale, or inconsistent
promotion evidence blocks before delegation. A local row that is not required
by policy remains under the published package's existing unknown-row behavior.

## Build & test commands

```bash
pnpm install --frozen-lockfile
pnpm run check        # prettier --check + tsc --noEmit typecheck + vitest unit tests
pnpm run build        # esbuild bundle src/main.ts → dist/index.js (node22.22 target; v1 enforcing Action)
pnpm run dist:check   # rebuild + git diff --exit-code dist/
```

`dist/index.js` is **committed** (GitHub Actions convention). Any change to `src/` or the dependency lockfile requires re-running `pnpm run build` and committing the updated `dist/` in the same commit — the CI dist-sync job fails stale bundles. `action.yml` declares `runs.using: node24`; the v1 Action requires Node `^22.22.2 || ^24.15.0 || >=26.0.0` because the pinned verifier no longer supports Node20. Use the v0 line for the legacy Node 20-compatible runtime. CI additionally runs `pnpm exec audit-harness verify` (hash-pinned harness integrity) before the format/typecheck/test steps — edits under harness scope must be followed by `pnpm exec audit-harness init` and a committed `.harness-hash`.

## CISO + compliance bindings (carried from ISEDC DR-004)

These are **non-negotiable constraints**, not stylistic preferences. Every implementation PR must respect them.

1. **Predicate URI immutability.** This action emits a _new_ in-toto row at `https://evals.intentsolutions.io/rollout-decision/v1` to attest the rollout decision itself. The exact URI string is permanent once any row referencing it is signed and pushed to Rekor. Never reformat, never namespace-rename, never shorten. Breaking changes mint `/v2`.
2. **DNSSEC and CAA for publication.** DR-004 § 6.1 requires verified DNSSEC and pinned CAA for `evals.intentsolutions.io` before a production Rekor write. Tag publication signs the Action's release evidence for the dashboard. Signing the committed distribution is a separate manual operation on an existing release. A signing dry-run uses an ephemeral local identity. The Action's `signed-decision-row-path` stays empty while outgoing rollout decision signing is deferred.
3. **`labs.intentsolutions.io` is reserved-don't-touch.** Predicate URIs and OTel attribute namespaces live at `evals.intentsolutions.io` only. `labs.` may host blog content, methodology pages, RFC published-version pages—but NEVER an in-toto predicate URI, OTel attribute namespace, or attestation predicate identifier. Once the first signed attestation lands in Rekor referencing an `evals.` URI, that namespace is permanent; `labs.` must stay clear of attestation surface to preserve DNS / brand-surface isolation.
4. **No partner-name leakage.** Per the partner-consent discipline in `intent-eval-lab/CLAUDE.md` § "Brand-name policy", do not name partner engagements (Kobiton, Polygon, Nixtla, Lit Protocol, Mudit Gupta) in any specs, READMEs, GitHub issues, or test fixtures absent written consent. `grep -ri "Kobiton\|Polygon\|Nixtla\|Lit Protocol\|Mudit Gupta" .` must return zero hits at all times.
5. **Credential redaction in error messages.** When the action surfaces a verification failure, the error must redact any path / OIDC subject / Fulcio cert content that could leak into a public PR-comment surface. The credential-redaction test ships in `tests/run.test.ts` (carried from ISEDC PASS/FAIL gate for j-rig provider adapters; the same posture applies here) and must stay green.

## Testing SOP

Per the global Intent Solutions Testing SOP, this repo installs [`@intentsolutions/audit-harness`](https://github.com/jeremylongshore/audit-harness) as a dev dependency (the runtime is locked to TypeScript per DR-002). CI runs it from `.github/workflows/ci.yml` (`pnpm exec audit-harness verify`). The repo ships no git pre-commit hook (no husky or lefthook config), so run `pnpm exec audit-harness verify` yourself before you push a change under harness scope. Enforcement travels with the code—never reference `~/.claude/` paths.

## AI code review — none active, CI is the merge gate

The required CI checks are the only merge gate. Never block a merge waiting for an AI review.

- **MiniMax code review is retired** (owner decision, 2026-12-10). Its workflow
  (`.github/workflows/minimax-review.yml`) was deleted from this repo, and no MiniMax
  comments or checks appear on pull requests. The leftover repo variable
  `ENABLE_MINIMAX_REVIEW=false` does nothing. Do not add a MiniMax review lane back
  without a new owner decision.
- **Greptile**: the `.greptile/` config (`config.json`, `rules.md`, `files.json`) is kept so
  the App works if it is installed. It is not observed reviewing; read its review if one
  appears.
- **Gemini Code Assist** is sunset. `.gemini/` configs are kept but inert.

Branch protection on `main` requires these checks: `Typecheck + tests + dist-sync`,
`Smoke — run the action against fixtures`, `Lint action.yml`, `actionlint`,
`markdownlint-cli2`, `lychee`, `typos`. Maintainers merge with the `safe-merge` guard
(`safe-merge jeremylongshore/intent-rollout-gate <PR> --squash`), which refuses unless every
required check passed on the exact head commit. Do not merge with `gh pr merge`.

## Beads workflow

This repository is one member of the six-repo Intent Eval Platform workspace.
The tracked `.beads/redirect` resolves the supported workspace layout to
`~/000-projects/.beads/`, the canonical umbrella Dolt store. This repo no
longer opens its former `IRG` member database; its `issues.jsonl`, backups, and
Git history remain recovery artifacts. Verify with `bd where` and `bd info`,
use `bd-sync` for bead↔GitHub↔Plane changes, and do not run `bd init` here.

Workflow:

```bash
bd update <id> --claim                 # claim work
# … do the work …
bd-sync close <id> -r "evidence"       # close with substantive evidence (commit SHA, test output, decision-doc link)
```

`bd sync` is the retired pre-Dolt command; do not use it.

> The auto-injected "Beads Issue Tracker / Session Completion" block below is generic boilerplate. For IEP, state changes mirror via `bd-sync close`/`bd-sync note` (three-layer bead↔GH↔Plane), NOT raw `bd close` or `bd dolt push`. See the umbrella `~/000-projects/intent-eval-platform/CLAUDE.md` § "Task tracking".

## Conventions

- **Doc filing**: `000-docs/NNN-CC-CODE-description.md` per the Doc Filing Standard. The `doc-filing` check (`.github/workflows/doc-filing.yml`) fails a pull request that adds a non-compliant document. The legacy names listed in `000-docs/.filing-baseline.json` are frozen as they are; that list only shrinks. A new document's description is at most four words, and a date suffix counts toward them.
- **Branches**: `feat/<short-description>`, `fix/<short-description>`, `docs/<short-description>`. M5 implementation branches: `feat/m5-<runtime>-<scope>`.
- **Commits**: descriptive subject; body explains _why_; signed-off footer is auto-applied via the maintainer's `attribution.commit` setting.
- **PRs**: include link to the related Evidence Bundle SPEC clause and / or the architecture doc section being implemented. PR body explains _what_ changed and _what tests prove it_.
- **No Anthropic / Claude / Co-Authored-By lines anywhere.** Per global CLAUDE.md.

## Operational rules

1. **Never bump the predicate URI casually.** Read Evidence Bundle SPEC R17 + R18 before any change to a URI string.
2. **Never push a signed attestation to Rekor in a test environment.** Rekor entries are permanent; test signing must use a non-public Rekor instance or `rekor-url=""` (signing-only mode).
3. **Test fixtures use synthetic gate IDs only.** No real `audit-harness` or `j-rig-binary-eval` partner-engagement gate IDs in fixtures. Use `synth-gate-1`, `synth-gate-2`, etc.
4. **The action FAILS CLOSED as of v0.1.0**—a `block` decision fails the job unless `fail-on-block: 'false'` (or legacy `dry-run: 'true'`). The v0.0.x always-exit-0 stub contract is retired; do not reintroduce silent passes.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->

## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking—do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge—do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:

   ```bash
   git pull --rebase
   bd dolt push
   git push
   git status  # MUST show "up to date with origin"
   ```

5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**

- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->
