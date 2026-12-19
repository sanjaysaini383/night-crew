# runs/

One folder per night shift, named by run id (`2026-12-21T22-00-00Z-a1b2`). Each holds:

| File | What it is |
|---|---|
| `state.json` | The crew's checkpoint: the issue queue and where each issue is. Written atomically after every step. Restart with `npm run night:resume` and the crew continues from here. |
| `events.jsonl` | One JSON line per event: heartbeats, agent handoffs, Tirion calls, gate results. This is the unattended-run proof. |
| `night-shift.log` | The same events, human readable. |
| `omega-trace.jsonl` | Omega's own runtime trace for every agent step. |
| `issues/<key>/checkpoint.json` | The Omega workflow checkpoint for one issue, so a mid-issue crash resumes at the step it stopped on. |
| `issues/<key>/tirion.*.json` | What Tirion was asked and what it answered, per attempt. |
| `MORNING_REPORT.md` | What the crew did, what it merged, what it held, and what went wrong. |

Run folders are committed so judges can read the log without running anything.
Nothing in here should hold a secret: tokens are read from the environment and never logged.
