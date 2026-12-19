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

## Models

- **Tirion**: builds through the `claude_code` provider (the Claude Code Team sign-in on this machine), model `claude-sonnet-5-5`, saved in `%LOCALAPPDATA%\Tirion\config\user-settings.toml`. Verified headless on 19 Dec; subscription-covered.
- **Omega agents** (Scout, Planner, Reviewer, Reporter): need `OMEGA_MODEL` plus a key in `.env`. Cheapest start: a Gemini API key (free tier) with `OMEGA_MODEL=gemini:<model>`. Alternatives: `anthropic:<model>` with an API key, or a local OpenAI-compatible server via `OMEGA_MODEL_BASE_URL`.

## Risks and fallbacks

- **Tirion headless flags** (confirmed on Tirion 0.5.0.983): the default `--prompt-permission-mode allow-and-record` approves ordinary requests once but denies network without `--allow-network`, which the crew passes by default. `--result-file` carries the JSON result; timeout exits 143. There is no `--model` flag: use `--build-base-model` via `TIRION_EXTRA_ARGS`. `--access auto` is worth trying if Tirion refuses edits unattended.
- **Vortex**: `tirion vortex setup --cloud <region> --organization <org> --project <key> < token.txt` in the target repo makes Tirion run SonarQube analysis on its own changes before it finishes (Verify and Solve phases). Do this before the first real run; it is the strongest possible answer to "how well you used Tirion and SonarQube".
- **Windows idle sleep**: `tirion doctor` warns the PC may sleep after an hour. Before the 6-hour run, set the power plan to never sleep on AC (Settings > System > Power > Screen and sleep), and keep the laptop plugged in.
- **SonarQube PR analysis delay**: `verify_change` polls up to 15 minutes. If analysis is CI-based on the target, the GitHub Action must run on `pull_request`.
- **Model cost over 6 hours**: 4 agents per issue, short prompts. Cap with `MAX_ISSUES_PER_NIGHT`. A local model via `OMEGA_MODEL_BASE_URL` works for the agents (Tirion has its own provider setup).
- **Omega on Windows**: partial support officially, but the runtime, workflow checkpoints and subagent runner all work on this machine (verified). WSL Ubuntu is the fallback.
