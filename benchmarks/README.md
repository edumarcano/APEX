# Local model benchmark v1

Compare local model performance and tool use on one Windows machine.
[Suite v1](cases.json) uses synthetic project and Calendar data. The Agent
loop receives registered read-only schemas. The fixture dispatcher checks
argument schemas and returns fixed answers without calling live connectors.
It cannot verify project permissions, scope enforcement or whether the model
chose the right item ID. Exclude these scores from the Ember cloud comparison.

Keep v0 results separate. They used weather, reminder and Formula 1 tools
that APEX has retired. Rerun both models on v1 for a matched comparison.

## Run it

From the repository root:

```powershell
uv run python scripts/benchmark_local_models.py `
  --models gemma-4-E2B-Q4_K_M.gguf `
  --context 16384 `
  --reasoning none `
  --repetitions 3
```

To compare every registered llama.cpp context preset for a model:

```powershell
uv run python scripts/benchmark_local_models.py `
  --models gemma-4-E2B-Q4_K_M.gguf `
  --all-contexts
```

Repeat `--reasoning` to compare `none` and `focused` without reloading the same
runtime alias:

```powershell
uv run python scripts/benchmark_local_models.py `
  --models gemma-4-E2B-Q4_K_M.gguf `
  --context 16384 `
  --reasoning none `
  --reasoning focused
```

## One-off llama.cpp candidates

A candidate uses an existing machine-local llama.cpp preset alias and does not
become an APEX Agent:

```powershell
uv run python scripts/benchmark_local_models.py `
  --llama-candidate gemma-4-E4B-Q4_K_M.gguf `
  --runtime-alias benchmark-gemma-e4b-16k `
  --context 16384 `
  --reasoning none
```

The alias must already appear in the configured llama.cpp router's `/models`
list. The candidate is represented by an in-memory profile only; it is not
added to the Agent catalog, Cortex, settings, or the Agent naming taxonomy.

## Runtime and metrics

The utility uses APEX's existing provider-neutral local coordinator and
provider adapters. It claims the local execution slot, refuses to touch an
unknown externally loaded model, unloads known models before changing context
or provider, and verifies the runtime state after every unload. If unload or
residency cannot be verified, the command stops rather than moving to another
model. Reasoning changes reuse a resident alias because they do not change the
runtime model configuration.

The command refuses to run while `/api/v1/health/live` reports a running APEX
process, and a lock file prevents concurrent benchmark commands. After a model
is verified unloaded, the benchmark gives the host a short cooldown and then
polls the next configuration's normal APEX resource gate for up to 30 seconds.
The next model does not start until that gate is open for two consecutive
samples. If resources do not recover in time, that configuration is reported as
`resource_blocked` instead of as a model failure, and the command returns a
non-zero exit status. This prevents Windows commit and memory cleanup from a
previous model from making a later model look like it failed to load.

When llama.cpp reports a context window, the requested context must match;
unavailable reporting emits a warning. The benchmark lock is removed on normal
exit; if the process is forcibly terminated, remove
`benchmarks/.benchmark.lock` manually before retrying.

Each configuration receives one warmup request that is excluded from measured
performance results. The performance prompts record latency, normalized token
counts, and effective token rates when the provider returns usage data. These
rates use total provider wall time and are not native generation throughput.
Resource records use available physical RAM, Windows commit charge when
available, and provider-process working set/private memory when the process can
be identified. System memory deltas are the preferred cross-model comparison;
process values are supplementary.

The tool cases cover answering without tools, ignoring irrelevant tools,
single and multiple reads, conflicting schedules and recovery after a failed
read. Scoring checks required answer phrases, so review answers manually for
factual accuracy.

The report gives separate rates for task success, tool selection, schema validity,
multi-tool completion, unnecessary tool calls, and failures. There is no
LLM-as-judge or weighted overall score.

The benchmark measures selected local models as APEX configures them, including
the APEX Agent identity instruction; it is not a neutral underlying-model test.

## Results

By default the command writes a timestamped JSON result and a Markdown summary
under `benchmarks/results/`. Those files are gitignored because measurements
are machine-specific and are not a committed leaderboard or benchmark history.

## Lynx cloud comparison

[Suite lynx-3](lynx_cases.json) compares Muse Ember 1.1 and GLM 5.3 Flash
at Low effort. It runs seven workflows three times per model, alternating
which model goes first. Each task gets fresh in-memory stores, synthetic
projects and a disposable settings directory. The benchmark uses the
conversation routes. Ember must pass all 21 tasks to meet the reliability
threshold. Results from lynx-2 cover different tasks and cannot be compared
directly.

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
