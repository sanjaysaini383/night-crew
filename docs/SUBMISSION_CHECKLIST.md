# Submission checklist

Deadline: **Tue 23 Dec 2026, 11:59 PM IST**. Submit on the WeMakeDevs project page.

## Disqualifiers (all must be true)

- [ ] Every team member is registered on WeMakeDevs for Night Shift.
- [ ] Public GitHub repo, MIT license, README, **no secrets** (`git log -p | grep -iE "token|api_key|ghp_|squ_"` is empty).
- [ ] Built with Tirion (README says so; video shows a Tirion session; `docs/TIRION_PROMPTS.md`). Other AI tools listed in the README.
- [ ] Agents run on Omega (`@future-agi/omega-core` in package.json; workflow, agents and subagent runner in `src/`).
- [ ] SonarQube Cloud project for this repo is public, linked, **gate passing on main**, gate unchanged from Sonar Way.
- [ ] A run folder under `runs/` with **6+ hours** of `events.jsonl` heartbeats, created during the hackathon window, nobody touched it (no `run.signal`, no resumes caused by a human mid-run unless that *is* the pull-the-plug demo).
- [ ] Pull-the-plug evidence: a run folder with `run.resumed` and `issue.resumed` lines in `night-shift.log` and a `checkpoint.json` showing completed steps that were not repeated.
- [ ] Demo video **3 minutes or less**, showing Tirion, the agents running, and the pull-the-plug test.
- [ ] Feedback form on Tirion and Omega filled in at submission.
- [ ] `runs/<id>/MORNING_REPORT.md` committed (also the Best Morning Report bonus).

## Bonuses

- [ ] Post on X **and** LinkedIn before the deadline: say it is for the Night Shift hackathon, tag @SonarSource, @FutureAGI_, @WeMakeDevs (and the LinkedIn pages). Put both links in the submission.
- [ ] Star https://github.com/future-agi/omega (HomeView draw).

## Video script (2:45)

| Time | Shot | Say |
|---|---|---|
| 0:00 | SonarQube Cloud issues tab of the target repo | "This is the list nobody opens. Night Crew works it overnight." |
| 0:15 | Terminal: `npm run night`, scout lines, first issue starting | "Omega agents: Scout orders the issues, Planner writes the task." |
| 0:40 | Tirion session / `tirion.1.json` + the commit | "Every edit is made by Tirion, Sonar's coding agent, run headless by Omega." |
| 1:05 | PR on GitHub with SonarQube check, `gate.result` line | "The Gatekeeper opens a PR and waits for the SonarQube gate. Nothing merges past a red gate." |
| 1:25 | Reviewer decision + merge, and a held PR with the comment | "The Reviewer agent decides. Held PRs say why." |
| 1:45 | `pull-the-plug.ps1`: kill, checkpoint printout, resume, `issue.resumed` line | "Pull the plug. Restart. It resumes at the step it was on; finished work is not repeated." |
| 2:15 | `MORNING_REPORT.md`, scroll to "What went wrong" | "Morning report: merged, held, failed, honestly." |
| 2:35 | `events.jsonl` heartbeat count over 6 hours, SonarQube gate green on this repo | "Six hours unattended. Gate green. Built with Tirion, runs on Omega." |

## Submission fields

- Repo URL
- SonarQube Cloud project URL (this repo)
- Video URL
- Feedback form
- X post URL, LinkedIn post URL
