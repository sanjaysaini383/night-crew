# Building Night Crew with Tirion

Tirion must be the main coding tool for this project. The scaffold was generated on day one; the agent logic, tools and tests are built and improved with Tirion from here. Run these in order in a Tirion session opened in the repo root (`tirion`). Commit after each one so the history shows the work.

Before the first prompt: `tirion doctor` should show `provider - claude code ok` (Tirion builds through the Claude Code sign-in on this machine; see `user-settings.toml`), then `npm install && npm run smoke`.

## 1. Orientation
> Read README.md, docs/PLAN.md and src/. Run `npm test` and `npm run smoke`. Summarise how an issue travels from SonarQube to a merged PR, and list anything that looks unfinished or risky for an unattended 6-hour run.

## 2. Vortex and the headless contract
> Run `tirion help headless` and `tirion vortex --help`. Set up Vortex for the target repo with `tirion vortex setup` (SonarQube Cloud token on stdin) and confirm `tirion vortex status --json` says ready. Then check buildTirionArgs in src/tirion.ts against the real flags (--allow-network, --prompt-permission-mode, --access, --result-file, --build-base-model) and change the defaults if an unattended edit is refused. Update .env.example and the README; add a test for any new flag.

## 3. First real issue, end to end
> Using the .env in this repo, run `npx tsx src/night-shift.ts --hours 0.5 --max-issues 1` against the target repo. Fix whatever fails in prepare_branch, tirion_fix or verify_change. Keep the tools idempotent (safe to run twice). Do not weaken any check.

## 4. Smarter Scout
> In src/night-shift.ts the Scout falls back to deterministic ordering when the model answer is unusable. Add a SKIP_RULES env var (comma-separated SonarQube rule keys the crew must never touch) and a MAX_ATTEMPTS_PER_ISSUE env var (default 2) that marks an issue failed after that many Tirion attempts. Add tests in test/config.test.ts.

## 5. Retry on a failed gate
> When verify_change reports a SonarQube gate ERROR whose failing conditions are about new issues (not coverage), give Tirion one more attempt with the failing conditions in the prompt before holding the PR. Record each attempt under runs/<id>/issues/<key>/. Keep the "never merge past a failing gate" rule intact.

## 6. Better morning report
> Improve src/report.ts: add a "Next steps for you" section listing held PRs ordered by how easy they look, a per-issue timeline (started, Tirion time, gate result, decision), and the total time the crew spent waiting on SonarQube. Keep every number derived from state.json and events.jsonl. Update test/report.test.ts.

## 7. Dogfood SonarQube on this repo
> Open the SonarQube Cloud project for this repo, list the open issues on main, and fix them. Do not add suppressions or change the quality gate. Run `npm run typecheck && npm test` before finishing.

## 8. Pull-the-plug hardening
> Run `pwsh scripts/pull-the-plug.ps1 -Seconds 20` five times. If any run repeats a finished step or loses the queue, fix the checkpoint logic. Then add test/night-shift.test.ts that simulates a crash between workflow supersteps using a fake tool that throws once, and asserts that the resume does not re-run completed steps.

## 9. Windows service / scheduled run
> Add scripts/schedule-night.ps1 that registers a Windows scheduled task to run `npm run night` at 22:00 and docs for the cron equivalent on Linux (reference Omega cookbook recipe 41 for the nightly schedule pattern). Keep secrets in .env, not in the task definition.

## 10. Final pass before submission
> Read docs/SUBMISSION_CHECKLIST.md. Verify the README lists every AI tool used, the LICENSE is present, no secrets are committed (`git log -p | grep -i token`), the SonarQube gate is green on main, and runs/ holds the 6-hour run with MORNING_REPORT.md. Fix anything missing.

Keep the prompts and Tirion's answers: judges score how central Tirion was to the build, and the video should show at least one of these sessions.
