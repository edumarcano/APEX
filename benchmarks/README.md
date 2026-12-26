# Lynx cloud comparison

[Suite lynx-5](lynx_cases.json) compares Muse Ember 1.1 and GLM 5.3 Flash
at Low effort. It alternates model order across 13 workflows and three
repetitions. Ember must pass all 39 tasks to meet the reliability threshold.
Keep results from lynx-2, lynx-3 and lynx-4 under their original versions.
The tasks changed, so scores across versions are not comparable.

| Scenario | Evidence |
| --- | --- |
| Choosing a project and catching up across projects | Beacon stays in focus while Cedar has the recent repository activity. |
| Catching up on Beacon and working through a blocker | Desk order, waiting reason, pins, merged work and releases inform the next step. |
| Looking up saved work | Library results distinguish open PRs, conflicting pins and a truncated pin that needs a detail read. |
| Inspecting an attachment | A selected pin disambiguates duplicate titles. A PR has metadata but no description to quote. |
| Continuing a conversation | Short follow-ups use completed turns, including expanded shortcut instructions. A proposed pin stays unapplied. |

Each task uses scoped conversation HTTP routes and fresh in-memory SQLite
stores. The runner checks the five cached read schemas, effective prompts,
follow-up history, saved attachment sources and unchanged project cache.
Only the model stream is scripted during rehearsal.

Run the offline rehearsal from the repository root.

```powershell
uv run python scripts/benchmark_flash_models.py --compare-ember --dry-run
```

Use `--models meta/muse-ember-1.1` or `--models z-ai/glm-5.3-flash` in
place of `--compare-ember` for a single-model diagnostic. Offline results
check the runner only. The estimate uses serialized request bytes and
maximum output allowances. Actual usage depends on the model and route.

Live mode incurs charges. Verify the exclusive Google Vertex key rule
for Ember in OpenRouter first. The benchmark expects ordinary OpenRouter
billing for GLM and BYOK for Ember. With separate spending authorization,
use the remaining approved gross budget, up to one dollar per invocation.
The next reservation may exceed the remaining budget before the suite finishes.

```powershell
uv run python scripts/benchmark_flash_models.py --compare-ember --live --max-usd 1
```

Live mode rehearses first. Each JSON line reports one task or checkpoint.
The final line gives the comparison and budget. The runner checks each
generation against the [OpenRouter generation record](https://openrouter.ai/docs/api/api-reference/generations/get-generation).
It stops on incomplete accounting and keeps a reservation for uncertain
charges. Subtract both confirmed spend and unresolved reservations before
any restart. The ledger covers one invocation. Save sanitized results in
`benchmarks/results/`. Keep generation IDs, prompts and tool output private.

Automated fact checks are preliminary. Add `--review` on an interactive
terminal to inspect each synthetic answer before promotion. Only the verdict goes into the JSON report. Keep terminal
recording off during review. Elapsed time excludes generation lookups. Wall time includes them.
Verify Google credit application in Cloud Billing. A zero OpenRouter fee
alone cannot establish credit use. Incomplete runs cannot promote a model.
