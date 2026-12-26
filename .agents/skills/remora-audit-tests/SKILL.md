---
name: remora-audit-tests
description: Audit sampled test protection through production paths, assertions, and distinct failure signals. Read-only by default, retaining coverage whose redundancy is uncertain.
---

# Audit test protection

Establish the target root and explicitly read `.remora/standards/engineering.md` and
`.remora/standards/testing.md`, plus applicable root/scoped instructions. Paths are
target-root relative. Follow those shared evidence and reporting rules with the host
agent. Missing resources mean an incomplete installation; do not fetch or invent
replacements.

## Bound the assessment

Resolve the requested behavior, subsystem, diff, or suite; exact revision and local
changes; and available run evidence. Select a meaningful sample and name unexamined
areas. Inspect config and commands as data before permitted execution. Do not import
application code passively or install test tooling.

## Establish protection and missing signals

For each sampled behavior, trace a plausible defect through the production path to an
observable assertion. Mark established, inferred, and missing links. Check setup/fakes
for reimplementation, assertions for relevant wrong outcomes, and consequential
boundary/error/cleanup behavior. Judge each test by the lowest fitting verification
pattern in `.remora/standards/testing.md` (integration, snapshot, property, contract,
or controlled fault) without treating mocks or snapshots as blanket defects.

Apply the testing standard's evidence levels. A green run does not prove a relevant
defect is caught. If explicitly authorized, run a named controlled fault in an isolated
disposable copy and compare test signals before/after; never mutate the active tree.
Automated mutation engines are optional recommendations only—never install or run one
during audit.

Compare similar tests by distinct transformations, wiring, persistence, error, or
lifecycle boundaries. Retain coverage whose redundancy is uncertain. Recommend
deletion only with evidence of preserved or obsolete protection, never from count,
overlap, or similar wording alone.

## Hand off findings without automatic edits

Audit is read-only by default: no test edits, generation, deletion, source edits, or
saved report. Explicit repair requests must recheck scope/ownership and preserve
identified protection; fault authorization is separate. Recommend the smallest useful
retention, stronger assertion, missing case, owning-layer shift, or lowest fitting
verification pattern with a concrete behavior and failure signal.

Report sample, evidence levels, exact locations, command outcomes, weaknesses versus
retained protection, and unexamined areas. No weakness found is valid; samples do not
prove suite completeness. Reading this file is fallback execution only.
