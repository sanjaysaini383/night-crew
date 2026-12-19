# Plan: Night Crew for the Night Shift hackathon

Deadline: **Tue 23 Dec 2026, 11:59 PM IST**. The 6-hour unattended run must start by the night of **21 Dec**.

## What we are building

A tech-debt night crew. Omega agents read open SonarQube issues on a target repo, plan each fix, hand the edit to Tirion, open a PR, wait for the SonarQube PR gate, and merge only when the gate is OK and the Reviewer agent approves. A morning report explains everything.

## Why this chore

It maps onto every judging criterion at the top tier:

| Criterion (pts) | How Night Crew hits it |
|---|---|
| Tirion + SonarQube (25) | Tirion is the only code editor; SonarQube issues are literally the work queue; the gate on this repo passes on real code. |
| Omega (25) | Four agents with distinct roles handing work to each other; `defineWorkflow` with per-superstep checkpoints; `CommandSubagentRunner` wraps Tirion; `FileTraceSink`; 6-hour run with a readable log. |
| Tools working together (20), tier "Best" | Omega agents read SonarQube results *and* hand every code change to Tirion *and* nothing merges until SonarQube passes it. This is also the tiebreaker. |
| Would a real team leave it running (20) | Nothing merges past a failing gate or a hesitant reviewer; held PRs carry a reason; the report is generated from data. |
| Demo video (10) | Script in SUBMISSION_CHECKLIST.md. |

## Day by day

- **Fri 19 Dec (today)**: scaffold (this), install Tirion, register, create public GitHub repo, connect SonarQube Cloud, pick target repo. Start building the agents with Tirion using `docs/TIRION_PROMPTS.md`.
- **Sat 20 Dec**: real end-to-end on the target repo with 1 to 2 issues. Fix whatever breaks in `tirion_fix` and `verify_change`. Run `pull-the-plug.ps1 -Real`.
- **Sun 21 Dec**: start the 6.5-hour shift at night. Commit the run folder in the morning.
- **Mon 22 Dec**: morning report polish, second run if the first was ugly, record the video, social posts.
- **Tue 23 Dec**: submit by the afternoon. Do not touch main after the gate is green.

## Target repo

Use a fork of a real, messy open-source JavaScript/TypeScript project (enough SonarQube findings for six hours of work), with its own SonarQube Cloud project. Do not use employer code. `TARGET_REPO_PATH` is the local clone; `SONAR_PROJECT_KEY` is its SonarQube key.

## Risks and fallbacks

- **Tirion headless flags**: `--prompt-permission-mode` and `--access` behaviour is to be confirmed on first run (`tirion --help`). `TIRION_PERMISSION_MODE` and `TIRION_EXTRA_ARGS` exist so the command line can change without code.
- **SonarQube PR analysis delay**: `verify_change` polls up to 15 minutes. If analysis is CI-based on the target, the GitHub Action must run on `pull_request`.
- **Model cost over 6 hours**: 4 agents per issue, short prompts. Cap with `MAX_ISSUES_PER_NIGHT`. A local model via `OMEGA_MODEL_BASE_URL` works for the agents (Tirion has its own provider setup).
- **Omega on Windows**: partial support officially, but the runtime, workflow checkpoints and subagent runner all work on this machine (verified). WSL Ubuntu is the fallback.
