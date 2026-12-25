# Lynx cloud comparison

[Suite lynx-4](lynx_cases.json) compares Muse Ember 1.1 and GLM 5.3 Flash
at Low effort. It runs seven workflows three times per model, alternating
which model goes first. Each task gets fresh in-memory stores, synthetic
projects and a disposable settings directory. The benchmark uses the
conversation routes. Ember must pass all 21 tasks to meet the reliability
threshold. The runner checks the five cached project read signatures against the
schemas sent to OpenRouter. Keep lynx-2 and lynx-3 results under their
original versions. Changes to workflows and tools prevent direct comparisons.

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
