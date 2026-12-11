# Handover: issue 1014, scheduled things (trial build)

Pick up the paused work on issue #1014 (triggers become scheduled things). Read this whole note, then tell the user in plain words what you would do first and roughly how much work it is, and wait for their yes.

This folder is committed to the draft PR's branch only so the work can move to another machine. It is not part of the build. Remove it before anything from this branch goes into a real pull request.

## Read first

- This note.
- The description of draft PR #1020 (`gh pr view 1020`). It lists what the build has, the nine calls the user has not decided, where each check stands, the known gaps in the tests, what the build leaves out, and its known limits.
- The plan page: https://claude.ai/artifact/Wdp7zAvCxZvBA6VQiZPXWm (slug `effcd5fb-38c3-408d-a61b-b1f075451dc6`, ninth version live, version id `1796930451-89b4`). It is private to the user. Open it with the artifacts connector (`read_artifact`). If this session has no such connector, say so and ask the user; don't try to fetch it from the web.

## Setup in a fresh clone

```
git switch feat/1014-schedules-and-wakes-trial
cd daemon
bun install --frozen-lockfile
bun run generate
bunx playwright install chromium   # only for the real-browser test and the pictures
```

## What exists

- **The design.** The plan page proposes a revised design for #1014 and asks the user to decide nine calls. They have not answered. Until they do, #1014 as written is the decided design.
- **The trial build.** Draft PR #1020, branch `feat/1014-schedules-and-wakes-trial`: eight commits on v4.81.3 (`e0bfea20`), one for each part of the revised design, each built once to see what it takes. Not for merge, not reviewed. The commit that added this folder comes after them.
- **This folder, `.handover-1014/`:**
  - `step5/break_daemon.py` and `step5/break_browser.py` with their logs: the deliberate breaks of the Wakes page. Each breaks one place in the code, runs the page's tests, and records whether any test failed. Run them from the `daemon` folder. `--check` only confirms every break still applies. Names given as arguments run only those breaks.
  - `step7/break.py`: the 92 deliberate breaks of the rule for what Shore can't read.
  - `shots/`: `serve.ts` starts a real daemon with invented data and a scripted model, `session.mjs` takes the page's pictures, `session2.mjs` adds four more and has never been run, `crop.mjs` puts three of them side by side. `out/` has the pictures taken so far. Run them with `node .handover-1014/shots/session.mjs` from the repository root.
  - `failing-on-the-build.txt`: the 105 tests that fail in Shore's whole suite on this build, by name. The same 105 fail on the first six commits.
  - `lint-on-the-build.txt`: the linter's findings on the build.

## Not here, and why

- **The plan page's sources and the scripts that build it, and the page's private-name check.** They hold the user's private names and figures from the user's own instance, and this repository is public. They stay on the user's machine. The check reads the user's live instance, so it can only run there.
- The eight patches the commits were made from: they are the commits.
- The two whole-suite result files: reduced to `failing-on-the-build.txt`.

## Where it stopped

- All eight parts are built and their own tests pass.
- Shore's whole suite on the full build: 6,924 tests, 105 fail, the same 105 by name as on the first six commits. Each asserts something the build removes or changes.
- The deliberate breaks of the Wakes page were cut off at 86 of 472 (41 of 190 in the daemon, 45 of 282 in the browser). Seven went unnoticed and have no test yet; the PR lists them. `break_daemon.py` has a fault: it counts a run with "0 fail" as noticed. It should count a break as noticed only when the test run fails, as `break_browser.py` already does (a non-zero exit).
- The plan page was not updated. Nothing from the last two parts, the can't-read rule and the Wakes page, is on it.

## What is left, in order

Each numbered item is its own stretch. Before starting one, tell the user what it is and how big, and wait for their yes.

1. Finish the Wakes page's deliberate breaks: fix the script's fault, run the remaining breaks of both scripts in the background (about an hour of machine time on the user's computer), report how many went unnoticed, then write tests for them and run those breaks again.
2. Run the 92 breaks of the can't-read rule once on the final build.
3. Take the four extra pictures with `session2.mjs`: an opened schedule, the pause menu, the pause dialog, and a record that was rewritten from outside.
4. Write and publish the tenth version of the plan page: the can't-read rule as built and its limits, the Wakes page as built with the real pictures in place of the drawings, what the page drew that was not built, the faults that using the page for real turned up, and how the build stands against each of the repository's checks. The private-name check must run before publishing, and it can only run on the user's machine: ask the user how they want to do this step.
5. Only if the user accepts the design: turn the trial into real pull requests. That means removing the 449 comments, rewriting the 105 older tests, the new names, the parts the PR lists as left out, and this folder.

## Rules

- **Usage.** This work already cost the user a lot of their weekly allowance. Stop at each milestone and report. Don't widen the work by yourself. Prefer the cheap check that settles a question over the exhaustive one. If the user says pause, stop the background jobs at once.
- **Status notes** stand alone in plain words: the job, how many parts, which are done, what is left, how long. No working labels such as step numbers or file names without saying what they are.
- **GitHub.** Don't edit issue #1014, don't mark PR #1020 ready, and don't merge it, unless the user says so. The repository is public: nothing about the user's own instance and no private names in any issue, PR, commit or file, this folder included.
- **CI.** Every commit pushed to this branch carries `[skip ci]` in its message. The build is known not to pass the checks, and a run would start up to ten mutation jobs for nothing.
- **Tests.** Run browser-component tests under `timeout -s KILL 150`, and never pass a DOM element to `expect`. Run the whole suite gently, in the background: `nice -n 19 ionice -c3 bun test --max-concurrency=1`. No local mutation runs: CI does them, and `scripts/mutate.ts` runs the whole gate on any argument it doesn't know, `--help` included.

## Traps found on the way

- A failing `toEqual` whose received value holds a happy-dom element makes `bun test` spin at full CPU forever while it prints the element. Compare text or booleans.
- Five older test files import the trigger parser the build removes and can't load. Their tests are not in the 6,924.
- Bun skips a timed-out test's cleanup, and `installWireCapture` does nothing while another is installed, so `wire_capture.test.ts` (15) and `claude_agent_injections.test.ts` (2) fail in a full run only.
- A whole-suite run with `SHORE_LOG_LEVEL=error` fails 8 unrelated tests that read warnings. Run it with the default.
- Tests of the lines the character is told must set `app.chat.display_name`, or the lines use `$USER`. A budget in a test needs `app.usage.timezone = "utc"`, a `pause_wakes` budget and a spend row in `<data>/shore.db`.
- An asked wake is started in a test with `runtime.autonomy.requestWake(character, { name: "", from, ... }, false)`.
- A stand-in script that waits in a loop must give up by itself: a killed or timed-out test leaves it running. `pkill -f` with a plain pattern also matches the shell that runs it, so put one letter of the pattern in brackets.
- A worktree needs its own `bun install` and `bun run generate`.
