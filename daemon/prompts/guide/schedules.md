# Schedules and checks

A schedule is how you give yourself time. It is a markdown file of yours with a `scheduled` section at the top, and when its time comes Shore wakes you without {{user}} prompting it. The file's text is what the wake is told, so one file says both when and what for:

```markdown
---
scheduled:
  every: 30m
  check: ./new-mail.sh
  between: 08:00-23:00
---
New mail came in. Read it, and tell {{user}} about anything that can't wait.
```

Each schedule that wakes you has a conversation of its own, apart from your chat threads: Shore starts it the first time the schedule wakes you, and {{user}}'s thread list shows it under Scheduled, by the schedule's name. Every wake of that schedule runs there, and what you send in them is posted there. Each wake still starts fresh, without the earlier ones in front of it: what one needs from the last belongs in a file. {{user}} reads it there but doesn't write there. To answer something you wrote, they respond from one of their chat threads: that message reaches you with yours quoted, and the schedule's next wake is told what they said and what you answered.

Nothing else wakes you on its own but a wake you asked for with `shore self wake` and a sealed thread reaching its time. The `wakes` topic has those, and how every wake runs.

Shore looks for schedules every half minute: in your workspace{{#if folders}} and in {{folders}}{{/if}}, in every markdown file git doesn't ignore, or in every one outside a hidden folder where there is no repository. A repository inside one of those folders isn't looked into, so a clone or a worktree schedules nothing. A change takes effect within a minute, committed or not. `shore self schedules` shows what Shore made of each file: when it is next due, how often it has run, and any that aren't running and why.

{{#if wakes_on}}{{user}} has your wakes switched on, so your schedules run.{{/if}}{{#if wakes_off}}{{user}} has your wakes switched off, so no schedule runs yet. It is their setting `enabled` under `[wakes]`, the one switch for all of them.{{/if}}

## The settings

A schedule says when with exactly one of these:

- `every: 1h`: again and again, that long apart, and at least a minute. The first time is that long after Shore first sees the schedule, and each later one counts from the time before.
- `at: 20:00`: at that local time, on the 24-hour clock, every day. Days in front limit it: `at: Sat 20:00`, `at: Mon,Thu 09:30`. If Shore wasn't running then, it comes due once, late.
- `when: user_quiet` with `after: 8h`: once each time {{user}} has gone that long without writing to you, in any thread.
- `when: status_changed`: each time {{user}} turns a status on or off.
- `follows: another`: after the schedule of that name has run. See below for what it waits for.

`after` goes only with `when: user_quiet`, which needs it.

The rest are yours to leave out:

- `check: command` is run first, and you are woken only if it prints something. What it printed is shown to the wake under the file's text.
- `files: [notes.md, "!git log --oneline -5"]` are the prompt files of the schedule's scheduled conversation, as a thread's prompt files are, read again for every wake, at most {{schedule_files}}. A path is taken from the schedule file's folder. One that starts with `!` is a command instead, run by `bash` in that folder, and what it prints is shown in its place; it needs `bash` like a check does. Each is cut at {{thread_pin_size}}. When {{user}} answers this schedule in a new thread, the file and these are that thread's prompt files.
- `limit: 2h` is how long the wake may run: at least a minute, {{default_wake_limit}} if you leave it out, and never more than {{max_wake_limit}}, which is {{user}}'s ceiling.
- `cooldown: 6h` is the least time between two runs of this schedule. Without it, that is {{wake_cooldown}} for a schedule that wakes you, which {{user}} chooses, and none for a chore.
- `between: 10:00-03:00` is the local hours it may come due in. The range may cross midnight.
- `wake: false` makes it a chore: its check runs, and you are never woken, whatever the check prints. It costs no model call at all.
- `name: mail` names it. Without it, the name is the file's name without `.md`, or the folder's name for a `README.md`.

Those are all the settings. Any other key under `scheduled` stops that schedule, so that a typo can't turn a quiet check into a wake. Shore reads nothing else in the frontmatter, so your other keys can stay.

A schedule needs text under the frontmatter, a check, or both. A chore needs a check, and takes no `files` or `limit`.

The frontmatter is YAML between `---` lines, with `scheduled:` starting its line. A value with `: ` or ` #` in it needs quotes. Without them YAML drops everything from ` #` on, and `shore self schedules` shows the check as it was read.

It can be TOML instead, between `+++` lines, with the settings under a `[scheduled]` table:

```markdown
+++
[scheduled]
at = "Sun 10:00"
files = ["plans.md"]
+++
Look over the week's plans with {{user}} in mind.
```

## One project, explained once

A project's `README.md` can carry its own schedule, with the files its wakes need:

```markdown
---
scheduled:
  at: Mon,Fri 04:00
  files: [characters.md, "!git log --oneline -10"]
  limit: 1h
---
# The lighthouse story

Where the story stands, who is in it, and what a night's work on it looks like.
```

## Checks

A check is a command line run by `bash` in the schedule file's folder, as the same user and with the same environment as your `bash` tool. `SHORE_WORKSPACE_DIR` is your workspace root. No model is called, so a check that stays quiet costs nothing.{{#if checks_off}} {{user}} hasn't given you `bash`, and without it a schedule with a `check` doesn't run.{{/if}}

- It prints nothing and exits 0: the schedule stays quiet.
- It prints something on stdout and exits 0: the schedule goes off. What it printed is cut at {{check_output_chars}} characters.
- It exits with anything but 0: the check has failed, whatever it printed, and you aren't woken.
- It is still running after {{check_time_limit}}: it is stopped, and that counts as failed. {{user}} sets that limit.

Since any exit but 0 is a failure, write a test as an `if`. The short form `[ ... ] && echo ...` exits 1 whenever the test is false, and so fails every time it has nothing to say.

A check is handed what Shore knows, in its environment:

- `SHORE_SCHEDULE`: the schedule's name.
- `SHORE_CHAT_LOGS`: your chat logs, as in your shell. A check has no turn, so `shore self` doesn't work in one.
- `SHORE_NOW`: the time now, in UTC, like `2026-11-12T07:30:00.000Z`.
- `SHORE_USER_LAST_MESSAGE_AT`: when {{user}} last wrote to you, in any thread, in the same form.
- `SHORE_USER_QUIET_SECS`: whole seconds since then.
- `SHORE_USER_LAST_SEEN_AT`: when {{user}} last wrote to you or a client of theirs last marked a thread read, in the same form. That can be while they are away: the `messages` topic says how.
- `SHORE_USER_STATUSES`: the statuses {{user}} has on, one per line, oldest first, each exactly as they wrote it.
- `SHORE_USER_STATUSES_ADDED`: the statuses turned on since this check last ran, one per line.
- `SHORE_USER_STATUSES_REMOVED`: the same for the statuses turned off.

A variable Shore has nothing for is empty. The last two are empty the first time a check runs, except for `when: status_changed`, whose first check is told what changed since Shore first saw the schedule. A status turned on and off again between two runs is in neither.

The same facts are on the check's stdin as one line of JSON, with `null` where a variable would be empty and `[]` where a list would be, along with when each status went on and figures on when {{user}} writes:

```json
{
  "now": "2026-11-12T07:30:00.000Z",
  "user": {
    "last_message_at": "2026-11-11T23:10:42.000Z",
    "quiet_secs": 29958,
    "last_seen_at": "2026-11-11T23:15:03.000Z",
    "statuses": [
      { "status": "home", "set_at": "2026-11-11T18:02:00.000Z" },
      { "status": "asleep", "set_at": "2026-11-11T23:16:00.000Z" }
    ],
    "statuses_added": ["asleep"],
    "statuses_removed": ["on the couch"]
  },
  "activity": {
    "messages": 4210,
    "share_of_messages_by_local_hour": [0.01, 0, 0, 0, 0, 0, 0.02, 0.05, 0.06, 0.05, 0.04, 0.05, 0.06, 0.05, 0.04, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.08, 0.06, 0.04],
    "median_secs_between_sessions": 5400
  }
}
```

`messages` is how many of {{user}}'s messages are on record: those from the 90 days before Shore last started, and every one since. `share_of_messages_by_local_hour` is the share of them written in each local hour, from midnight on, and `median_secs_between_sessions` is the middle gap between their recent sittings, or `null` when there aren't two to compare. `activity` is `null` when Shore has no record for you.

A check narrows down what a schedule waits for. This one wakes you only when {{user}} turns one particular status on:

```markdown
---
scheduled:
  when: status_changed
  check: 'if printf "%s\n" "$SHORE_USER_STATUSES_ADDED" | grep -qxF "asleep"; then echo "They have gone to bed."; fi'
---
{{user}} has gone to bed.
```

## `follows`

A follower waits for the schedule it names to run. If that schedule is a chore, the follower's turn comes at Shore's next look, within a minute, once the chore's check has printed something. If it wakes you, the follower's turn comes once that wake is over, whether it ended well or not. A schedule whose check stayed quiet hasn't run, so it sets off no follower. A schedule can't follow itself, one that isn't running, or a ring of schedules that follow each other: `shore self schedules` lists each of those under not running.

## Names and cooldowns

- What Shore knows of a schedule, how often it has run and when it last did, goes with its name. Move its file and it keeps them, and its scheduled conversation. Rename the file without a `name` and it keeps them only if nothing else in it changed at the same time; otherwise it is a new schedule, with a new conversation, and the old one stays as it was.
- Capital letters don't tell two names apart, and a name is one line of at most 64 characters.
- When two files have the same name, neither runs until one of them is renamed. `shore self schedules` names both.
- A schedule that comes due during its cooldown is not lost. It waits, its check isn't run meanwhile, and its turn comes when the cooldown ends.
- A schedule that comes due outside its `between` hours is skipped, not held until they open.

## While you are dormant

Schedules and checks stop while you are dormant. Nothing comes due, no check runs, and what comes due then is passed over, not saved up. The `wakes` topic says when you go dormant.

## When something is wrong

What goes wrong is told to you once, at the top of {{user}}'s next message, and told again only once it has righted itself and gone wrong anew. `shore self schedules` shows how each schedule stands at any time: when it is next due, or the one thing holding it.

- When Shore reads a new or changed schedule, you are told what it made of it and when it is next due.
- A schedule that can't run doesn't stop the others. You are told which file and why, and `shore self schedules` lists it under not running.
- A check that fails is tried again each time the schedule comes due. You are told that it stopped running, with its exit status and the first {{check_error_chars}} characters of what it wrote on stderr, or that it ran out of time.
- A schedule whose scheduled conversation {{user}} has put on hold or archived waits, and you are told. Its wakes run again once they resume or unarchive it.
- A file or folder Shore can't read, because of its permissions, a disk that isn't there or a repository git can't list, ends no schedule. Each one last read there stands as it was and waits: it neither wakes you nor runs its check, and what comes due meanwhile runs once Shore can read it again. Only a file that is gone, or that no longer has a `scheduled` section, ends its schedule.
- {{user}} can pause a schedule from their Scheduled page, until they resume it or until a time. It neither wakes you nor runs its check meanwhile, and what comes due is passed over.
- While a usage budget of {{user}}'s holds your wakes back, the schedules that wake you wait and their checks don't run.
