# Night Crew

**AI agents that pay down your SonarQube tech debt while you sleep, and never merge past a failing gate.**

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). Coding agent: [Tirion](https://www.tirioncode.com/) (Sonar). Agent runtime: [Omega](https://github.com/future-agi/omega) (Future AGI). Gate: [SonarQube Cloud](https://sonarcloud.io).

## The chore

Every repo has a SonarQube tab full of issues nobody opens: useless assignments, null dereferences, functions with a cognitive complexity of 23. They are real, they are small, and they never make it into a sprint.

Night Crew takes that list at 10 pm and hands you pull requests at 7 am. Each one was planned by an agent, written by Tirion, tested, scanned by SonarQube on the PR, and reviewed by another agent. Anything the gate or the reviewer did not like is left open with a note explaining why. The morning report tells you what merged, what is waiting, and what broke.

## How the crew works

```
SonarQube issues ──> Scout ──> queue (state.json, checkpointed)
                                  │
                   for each issue │  (one Omega workflow run per issue, checkpointed every step)
                                  ▼
   Planner (Omega agent) ─ writes the task ─> Tirion (headless) edits the code ─> commit
                                  │
                   Gatekeeper tools: run tests ─> push ─> open PR ─> wait for SonarQube PR gate
                                  │
   Reviewer (Omega agent) ─ reads fix summary + tests + gate ─> {merge | hold}
                                  │
   merge_or_hold: merges ONLY if gate == OK and reviewer == merge; otherwise comments and labels needs-human
                                  │
   Reporter (Omega agent) ─ narrative on top of the generated tables ─> runs/<id>/MORNING_REPORT.md
```

| Role | What it is | What it does |
|---|---|---|
| **Scout** | Omega agent | Reads open issues from the SonarQube API, orders them (bugs first, then severity, then effort), skips the ones a human should own. |
| **Planner** | Omega agent | Turns one issue into a precise, bounded task for the coding agent. |
| **Tirion** | Sonar's coding agent, run headless by Omega's `CommandSubagentRunner` | The only thing that edits code. |
| **Gatekeeper** | Omega tools (`verify_change`, `merge_or_hold`) | Tests, PR, SonarQube quality gate on the PR, merge or hold. Nothing merges past a failing gate. |
| **Reviewer** | Omega agent | Reads the evidence and decides merge or hold, with a reason a human can act on. |
| **Reporter** | Omega agent | Writes the morning report narrative. The numbers come from the checkpoint, not the model. |

The per-issue graph is defined in [`src/workflow.ts`](src/workflow.ts). `npm run export:workflow` writes it to `omega.workflow.json` and `docs/workflow.mmd` for `omega workflow validate` and Studio.

## Trusting what it did while nobody was watching

- **Checkpointed twice.** The crew's own queue lives in `runs/<id>/state.json`, written atomically after every change. Each issue's Omega workflow is checkpointed after every superstep to `runs/<id>/issues/<key>/checkpoint.json`. Kill the process at any moment and `npm run night:resume` continues from the step that was running. Finished steps are not repeated: a commit that exists is not re-made, a PR that exists is reused, a merged PR stays merged.
- **Every tool is idempotent.** Branch creation, commit, push, PR, merge: all safe to run twice.
- **Logged for the whole night.** `events.jsonl` gets a heartbeat every minute plus every handoff, Tirion call, gate poll and decision. `omega-trace.jsonl` is Omega's own trace of every agent step.
- **No secrets on disk.** Tokens come from the environment and the logger redacts anything that looks like one.
- **The report cannot lie.** Tables are rendered from `state.json` and `events.jsonl`; the Reporter agent only adds prose.

## Quick start

Prerequisites: Node 22.18+, git, a [Tirion](https://www.tirioncode.com/docs/) install, and `npm i -g @future-agi/omega` (optional, for `omega doctor` and Studio).

```bash
git clone <this repo> && cd night-crew
npm install
npm run smoke          # offline: fixture issues, echo model, no Tirion, no network. About 10 seconds.
```

For a real night:

1. Copy `.env.example` to `.env` and fill it in. You need a SonarQube Cloud token, the target project's key, a local clone of the target repo, a GitHub token for it, and a model (`OMEGA_MODEL=anthropic:claude-sonnet-4-6` with `ANTHROPIC_API_KEY`, or a local server via `OMEGA_MODEL_BASE_URL`).
2. Give Tirion a model. If Claude Code is signed in on the machine, Tirion can build through that plan with no API key: its `claude_code` provider profile is selected in `%LOCALAPPDATA%\Tirion\config\user-settings.toml` (`[model_profiles.build]` with `provider_profile = "claude_code"`), and `tirion doctor` shows it. Otherwise run `tirion auth login --setup`. Then, in the target repo, run `tirion vortex setup --cloud <region> --organization <org> --project <key> < token.txt` so Tirion checks its own edits against SonarQube (Vortex) before the crew even opens the PR.
3. Give the Omega agents a model: `OMEGA_MODEL=vendor:model` with that vendor's key in `.env` (for example `gemini:<model>` with `GEMINI_API_KEY`, `anthropic:<model>` with `ANTHROPIC_API_KEY`), or a local OpenAI-compatible server via `OMEGA_MODEL_BASE_URL`.
4. Start the shift and go to bed:
   ```bash
   npm run night
   ```
5. In the morning read `runs/<id>/MORNING_REPORT.md`.

Flags: `--hours 6.5`, `--max-issues 40`, `--dry-run`, `--resume [runId]`, `--report-only [runId]`.

## Pull-the-plug test

```powershell
pwsh scripts/pull-the-plug.ps1            # Windows
```
```bash
scripts/pull-the-plug.sh                  # macOS / Linux / WSL
```

Both start a shift, hard-kill it mid-issue (`taskkill /F` or `SIGKILL`, no graceful shutdown), print the checkpoint as it was at the moment of death, restart with `--resume`, and grep the log for the `issue.resumed` line that names the step it continued from.

## Reading a run

See [`runs/README.md`](runs/README.md). Real night shifts are committed so the 6-hour log can be read without running anything. Dry runs (`runs/dry-*`) are not.

## Repository layout

```
src/night-shift.ts   the main loop: scout, work the queue until the deadline, report
src/workflow.ts      the per-issue Omega workflow (plan -> branch -> fix -> verify -> review -> decide)
src/agents.ts        Scout, Planner, Reviewer, Reporter
src/tools.ts         prepare_branch, tirion_fix, verify_change, merge_or_hold (+ dry-run fixtures)
src/tirion.ts        headless Tirion via Omega's CommandSubagentRunner, result-json parsing
src/sonar.ts         SonarQube Cloud API: issues, quality gate, polling
src/github.ts        PRs: open, comment, label, merge
src/git.ts           branch, commit, push on the target repo
src/checkpoint.ts    atomic run state (the queue)
src/log.ts           events.jsonl + night-shift.log with secret redaction
src/report.ts        morning report renderer + reviewer decision parser
scripts/             pull-the-plug tests, workflow export
runs/                one folder per night (real runs committed)
docs/                plan, Tirion prompts, submission checklist
```

## SonarQube Cloud on this repo

This repository is itself analysed by SonarQube Cloud (`sonar-project.properties`, `.github/workflows/sonar.yml`). The quality gate is the default Sonar Way and has not been changed.

## AI tools used

Keep this section accurate; it is part of the submission.

- **Claude Code**: wrote the initial scaffold and this first working version (19 Dec 2026): project setup, the Omega wiring, tools, tests and docs.
- **Tirion** (Sonar's coding agent): all development after the scaffold. `docs/TIRION_PROMPTS.md` lists the sessions in order; add to it as you go.
- **Omega** `@future-agi/omega-core` 1.5.0: runtime, workflow checkpoints, CLI subagent runner, trace sink.

## License

MIT. See [LICENSE](LICENSE).
