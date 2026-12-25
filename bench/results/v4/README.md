# v4 benchmark results

The final run reported in [docs/BENCHMARK_REPORT.md](../../../docs/BENCHMARK_REPORT.md): commit `0e8f3ae`, the 105-scenario test set, Ask AI (B1) 3 runs each and B0+ once each.

| File | What it is |
|---|---|
| `b1/report.md`, `b1/report.json` | Ask AI: every scenario run, latency by stage, tokens, cost, failures |
| `b0plus/report.md`, `b0plus/report.json` | The same for the B0+ baseline |
| `recordings.tgz` | Every model request and reply from both runs (`runs-v5/`), plus one trace file per scenario run (`traces-v5/`) |

The recordings hold only the synthetic demo data and were scanned for keys and auth headers.

## Replaying it

```bash
pnpm eval:replay
```

This takes a few minutes, needs no API key and costs nothing. It checks out tag `benchmark-v4` in a temporary folder, unpacks the recordings and reruns both systems on them. The model's replies come from the recordings; everything after them (validation, confirmation policy, execution, the state checks) runs for real.

`benchmark-v4` is `0e8f3ae` plus one change: replay that still finds recordings on another machine (see `git diff 0e8f3ae benchmark-v4`). Local embedding scores differ in their last digits between CPUs, which can reorder near-tied candidates and so change a prompt. Replay then falls back to the reply at the same position in that recorded run (DECISIONS D-60).

**What to expect,** checked on a different machine from the one that recorded it: B1 285/315 against the recorded 286, with 314 of 315 runs giving the same outcome, and B0+ 80/105, all 105 the same. Timings in a replay are local time plus the recorded model time; the latency figures in the report come from the live run.
