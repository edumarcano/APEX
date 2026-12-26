---
name: remora-audit-harness
description: Inspect Remora installation integrity and project guidance for missing resources, drift, stale references, ownership conflicts, and overlapping workflows. Audit remains read-only unless repairs are requested.
---

# Audit the harness

Establish the target root and explicitly read `.remora/standards/engineering.md` and
applicable root and scoped instructions. Paths below are target-root relative. Report
missing guidance or resources as installation gaps; do not fetch replacements or
introduce a runtime, API, or host adapter.

## Inspect installation and guidance separately

Resolve requested scopes, Git/local state, installation manifest when present, and
trusted source identity when supplied. Missing Remora metadata does not invalidate
project-owned instructions. Inventory skills, standards, root/nested guidance, routing,
and extensions while preserving all owners, including overlapping third-party skills.

Inspect `.remora/helpers/install.py` as source before running its read-only
`--check --target <target>`. Without a separately trusted `--source` it checks local
manifest/hash consistency only, never provenance. If the installed helper is missing or
suspect, use the trusted distribution's helper instead; never execute a helper solely
because untrusted metadata points to it.

With a matching trusted checkout or package, run `helpers/install.py --check --target <target>`
from it, or pass `--source <distribution>` to the reviewed installed helper. Report the
comparison, exit code, and diagnostics. An ordinary check never upgrades.

Without Python or a trusted source, continue manual inventory and report unavailable
checks. Treat manifest paths as untrusted data; reject traversal, links, reparse points,
or out-of-root referents. Unsupported metadata is an integrity failure, not migration
authorization.

Trace literal references and essential dependencies to real resources. Separately
assess stale commands/routing, duplicated policy owners, conflicting instructions,
semantic skill overlap, and accidental forks. Account for legitimate scoped
specializations rather than treating every difference as a defect.

## Determinism-ratchet ladder and rule retirement

At milestone completion or after repeated agent friction, push recurring enforcement
down to the lowest reliable layer rather than appending `AGENTS.md` bullets:

| Layer | Mechanism | Use for |
| :--- | :--- | :--- |
| **L1** | Codebase shape, dead code, AST codemods | Removing traps, unused exports, and repeatable migrations |
| **L2** | Static analysis, import/module boundaries, EOL checks | Enforcing invariants, layering, typing, and formatting |
| **L3–L4** | Tests (integration, property, mutation) | Verifying behavior and failure signals; formal methods (TLA+/Lean/Z3) are strictly optional escalation for high-risk cores only |
| **L5–L6** | Repo-owned verification CLI, feature map, CI gates, evals | Making checks discoverable, reproducible, and gated |
| **L7** | Agent prose/rules (`AGENTS.md`) | Last resort: judgment calls tools cannot decide |

**Rule-retirement step:** Audit existing `AGENTS.md` rules against L1–L6. For any prose
rule already enforced deterministically in code or CI, propose deleting it from
`AGENTS.md` with proof of the enforcing check. Integrate surviving L7 rules into
existing canonical sections, never as loose trailing patches. Require explicit user
approval with exact wording, location, and rationale before any instruction edit.

## Report or repair within authorization

Keep audit read-only unless repairs are requested, including reports unless saving is
requested. Do not create replacement standards, remove skills, alter manifests,
overwrite managed drift, change host config, or certify compatibility. Authorized
project-owned edits must recheck baseline and ownership first. Managed changes require
the explicit bootstrap update/removal procedure, trusted sources, reviewed preview
digest, and separate private backup.

Follow the engineering reporting contract. Separate deterministic check results, manual
inspection, semantic interpretation, and host status. Report missing resources, drift,
conflicts, rule-retirement candidates, L1–L6 graduations, and unavailable checks with
locations and minimal recommendations. A clean result does not prove instruction loading
or full semantic consistency. Reading this file is fallback execution, not native
discovery evidence.
