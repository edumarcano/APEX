# Test assurance

Explain what must go wrong for a test to fail and why it matters. Trace a meaningful
sample from requirement, through a plausible defect and production path, to an
observable assertion and failure signal. Mark each link established, inferred, or
missing; name the sample and omissions.

## Artifact proof and evidence levels

Keep evidence levels separate:
- Static inspection supports a hypothesis only.
- Passing tests confirm execution in that environment, not user-facing behavior.
- Coverage measures lines touched, not assertion strength.
- Completion requires **empirical artifact proof**: run the real interface (CLI, HTTP
  response, output file) and inspect observable outputs and exit status.

Prefer extending a repo-owned verification CLI with a concise feature map so checks
stay discoverable and deterministic across agents and CI.

### Paid and external API boundaries
Never silently trigger live third-party services, cloud deployments, or paid APIs.
When a change touches one:
1. Mark the boundary **unverified**.
2. State why (cost, rate limits, side effects).
3. Request explicit approval or give copy-pasteable manual verification commands with
   expected outputs.

## Verification patterns and boundaries

Select the lowest pattern that reliably detects the relevant defect:

| Pattern | Best for | Watch-outs |
| :--- | :--- | :--- |
| **Integration / E2E** | Real wiring, CLI/HTTP contracts, persistence | Keep fixtures minimal; avoid brittle timing |
| **Snapshot / golden** | Stable serialized outputs or schema contracts | Do not rubber-stamp diffs or lock volatile internals |
| **Property / fuzz** | Numeric, parser, or state-machine invariants | Seed runs deterministically for reproducible failures |
| **Contract / differential** | Cross-implementation or refactor parity | Assert observable behavior, not private helpers |
| **Mutation / controlled fault** | Verifying failure signals on critical logic | Authorized disposable copy only; engines strictly optional |

Check boundary, error, synchronization, and cleanup paths. Similar tests may guard
distinct transformations, wiring, persistence, or lifecycle seams; overlapping lines
do not prove redundancy. Retain uncertain coverage. A deletion recommendation must
name the lost protection and evidence it is preserved or obsolete. Never weaken
expectations to match a defect.

## Defect reproduction and repairs

Repairs require **reproduction-first**: show the failing behavior via test or command
before editing production code, then verify passing afterward. Disclose if either
step is unavailable.

If reproduction is genuinely blocked (unmocked UI, missing hardware, missing
credentials), follow the **explicit fallback protocol**:
1. Declare the exact reproduction gap.
2. State the root-cause hypothesis grounded in source inspection.
3. Propose the repair and test plan for user review *before* editing code.

Auditing never authorizes test edits, deletion, generation, or fault injection.
Deliberate faults require explicit authorization and a disposable copy/worktree, never
the active tree. Automated mutation engines are strictly optional target-repo
recommendations, never bundled or installed during audit. No changes needed is valid.
