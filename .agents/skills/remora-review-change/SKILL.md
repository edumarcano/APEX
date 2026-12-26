---
name: remora-review-change
description: Review a named implementation, diff, or revision range using independent split-axis analysis with consequence-based blocking. Read-only review never applies repairs.
---

# Review the declared change

Establish the target root and explicitly read `.remora/standards/engineering.md`,
plus applicable root and scoped instructions. Paths are target-root relative. Report
missing resources as incomplete installation; do not fetch replacements or modify
Remora. Use the host agent without a separate API or runtime.

## Resolve the review surface

Identify the named implementation or exact base/head range, relevant requirements, and
whether staged, unstaged, and untracked changes are included. Do not guess a branch or
release; ask if surface identity/base is materially ambiguous. Evaluate strictly from
`BASE..HEAD` or the working diff plus verbatim acceptance criteria (excluding builder
reasoning history), and record a surface fingerprint (`git write-tree` or diff digest)
for freshness tracking. Account for renames, deletions, and applicable scoped
instructions beyond edited lines.

## Execute split-axis review

Read actual code and affected callers/contracts, not only summaries or hunks. Evaluate
two strictly independent axes:

### Axis 1: Specification and requirement fulfillment
- **Outcome:** Did the change satisfy all stated acceptance criteria and non-goals?
- **Contracts & edges:** Are public interfaces, boundaries, and errors handled cleanly?
- **Scope:** Are changes limited to authorized boundaries with no unrelated edits?

### Axis 2: Engineering standards, architecture and anti-slop
- **Architecture & security:** Sound data structures, types, error boundaries, and
  module seams; no injections, traversal, or secret exposure.
- **Model the domain:** Explicit states or lookup tables instead of boolean soup.
- **Proportional simplicity (anti-slop):** No speculative abstractions, dead code,
  redundant wrappers, or comments that restate code.
- **Workarounds & suppressions:** Flag workaround comments (`# HACK:`, `# XXX:`) and
  unexplained suppressions (`# type: ignore`, `# noqa` without justification). Default
  **Non-blocking** unless masking a demonstrated **Blocking** defect.
- **Test assurance:** Read `.remora/standards/testing.md`. Check for meaningful
  assertions and artifact proof. Compare modified tests against base-revision tests
  to detect weakened assertions or deleted coverage.
- **Paid & external boundaries:** Protected or explicitly declared unverified.

## Consequence-based blocking criteria

Severity depends on **demonstrated consequences**, not which axis found the issue:

| Severity | Definition & Examples | Review Action |
| :--- | :--- | :--- |
| **Blocking** | Demonstrated correctness defect, unmet requirement, silent data corruption, security flaw, leak, deadlock, or breaking regression on either axis. | **Blocks approval.** Cite exact evidence and failure mode. |
| **Non-blocking (Advisory)** | Maintainability concerns, style/naming nits, unexplained suppressions or workaround comments not hiding a real bug, or optional graduation ideas. | **Does not block approval.** Report as optional observations. |

Never manufacture blockers. Every blocking finding needs concrete evidence: a
reproduction trace, failing input, or violated requirement.

## Report findings and boundaries

Review is read-only: never edit source, tests, guidance, or docs, save reports unless
requested, or auto-invoke implementation. A plan does not expand review authorization.

Group findings under Axis 1 and Axis 2, labeled **Blocking** or **Non-blocking**:
- Record the `git write-tree` or diff digest; if post-review edits change files,
  re-verify only the modified scope rather than restarting from scratch.
- Give exact file location, trigger, evidence, and consequence.
- Optionally add 1–2 **Non-blocking** observations proposing to graduate a recurring
  pattern from prose to an L1–L6 deterministic check.
- Conclude with a verdict: **Blocked**, **Approved with observations**, or **Approved**.

No findings is valid and does not imply exhaustive proof.
