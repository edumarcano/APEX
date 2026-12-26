---
name: remora-remediate-project
description: Orchestrate repository onboarding and cleanup across grounding, documentation sanitization, test protection, and scoped debt remediation through checkpointed review gates.
---

# Remediate a repository

Establish the target root and explicitly read `.remora/standards/engineering.md`,
`.remora/standards/documentation.md`, and `.remora/standards/testing.md`, plus
applicable root and scoped instructions. Paths are target-root relative. Report missing
resources as incomplete installation without inventing replacements. Use native host
tools with no separate runtime or daemon.

This workflow **orchestrates Remora's specialist skills** through four gated phases;
it does not duplicate their procedures. Obtain explicit authorization before mutating
files and stop at each **Review Gate**.

## Read-only initial assessment and punch list

Perform safe, read-only reconnaissance across four axes:

| Axis | Focus | Specialist Procedure |
| :--- | :--- | :--- |
| **1. Grounding** | Instructions, routing, verified commands | `.agents/skills/remora-audit-harness/SKILL.md` |
| **2. Documentation** | Ownership, refactoring threshold, anti-slop | `.agents/skills/remora-audit-documentation/SKILL.md` |
| **3. Test Protection** | Protection chains, failure signals, boundaries | `.agents/skills/remora-audit-tests/SKILL.md` |
| **4. Technical Debt** | Defect backlog, dead code/unused exports, missing module/import boundaries, regressions | `.agents/skills/remora-review-change/SKILL.md` |

Return a prioritized Remediation Punch List in chat without modifying files. Request
authorization to begin Phase 1.

## Phase 1: Grounding and orientation

Follow `.agents/skills/remora-audit-harness/SKILL.md`:

1. **Authorization:** Confirm approval for proposed instruction updates.
2. **Procedure:**
   - Verify build, test, and lint commands locally; separate verified runs from config.
   - Remove discoverable trivia, tutorials, and rules already enforced deterministically.
   - Record concise non-goals, reproduction rules, and boundaries referencing
     `.remora/standards/engineering.md` and installed skills.
3. **Review Gate 1:** Show the proposed `AGENTS.md` diff and local verification results.
   Confirm unrelated instructions remain intact; obtain approval before Phase 2.

## Phase 2: Documentation sanitization

Follow `.agents/skills/remora-audit-documentation/SKILL.md`:

1. **Authorization:** Agree on target documents or range.
2. **Procedure:**
   - Enforce single canonical ownership per topic.
   - Apply the refactoring threshold in `.remora/standards/documentation.md`: surgical
     patches for small updates, clean-room rewrites when caveats pile up, dated notes
     relocated to `docs/decisions.md`.
   - Strip preambles and fluff; use Markdown tables for structured lists of 3+ items.
3. **Review Gate 2:** Run local Markdown link/format checks and present the diff. Obtain
   approval before Phase 3.

## Phase 3: Test protection audit

Follow `.agents/skills/remora-audit-tests/SKILL.md`:

1. **Authorization:** Audit stays read-only by default. Deliberate fault injection
   requires separate authorization in an isolated disposable copy.
2. **Procedure:**
   - Sample production paths to separate artifact proof from proxies.
   - Flag brittle mocks, tautological assertions, and untested failure paths.
   - Verify external/paid API boundaries stay isolated with manual steps documented.
   - Confirm regression tests emit distinct failure signals.
3. **Review Gate 3:** Present the Test Protection Gap Report and obtain authorization
   before Phase 4.

## Phase 4: Scoped technical debt and defect remediation

Delegate approved gaps to Remora's implementation and review skills:

1. **Packets:** Split approved debt and test gaps into small, independent packets using
   `.agents/skills/remora-plan-change/SKILL.md`.
2. **Execution:**
   - Follow `.agents/skills/remora-implement-plan/SKILL.md` for planned improvements
     and missing tests. Prefer AST/structural codemods over regex find-and-replace
     for multi-file refactors or dead-code removal.
   - Follow `.agents/skills/remora-fix-regression/SKILL.md` for defects, verifying
     failing reproduction before editing production code.
   - Never weaken or delete existing assertions without proof of obsolete contracts.
3. **Review Gate 4:** Run split-axis review via
   `.agents/skills/remora-review-change/SKILL.md` for each packet. Inspect the diff and
   confirm all local checks pass.

## Operational boundaries

- **Preserve unrelated content:** Leave unrelated code, tests, docs, and skills intact.
- **No unmonitored batching:** Always stop at Review Gates 1–4.
- **Conflict resolution:** Surface spec-vs-code contradictions instead of silently
  changing either side.
- **Handoff:** Finish with a concise report and clean Git working state.
