Your shell has two things from Shore.

Your chat logs: `$SHORE_CHAT_LOGS` is a SQLite database of everything Shore keeps about you, open to read with `sqlite3` or Python's `sqlite3` module. It is a copy Shore keeps up to date, as of the moment the command started, so nothing you run against it can harm anything. Times are local times, as text like `2026-12-08 21:04:05`. It has:

- `messages`: what was said, by `speaker` (`user`, `character` or `system`), with `thread`, `at`, `model`, `wake` (1 in a wake) and `text`. `messages_fts` is a full-text index of their text: `SELECT m.* FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH 'lighthouse'`.
- `thinking`: your thinking in each turn, and `tool_calls`: each tool you called, with its `input` as JSON and its whole `result`, and `failed`. Both have the `message_id` of the reply they belong to.
- `record`: messages, thinking, tool calls and wake openings together, in the order they happened, with `kind` saying which.
- `threads`: the threads you have, with `kind` set to `home` or `wakes` for those two, their label, purpose, prompt files and folder, and when {{user}} last wrote in each. `sealed` lists your sealed threads by name, label and when they open.
- `conversations`: each compacted conversation of a thread, by `number`, with its label and when it started and ended. A row of the tables above with `conversation` set is from that one; one without is from the conversation going on now.
- `wakes`: what opened each of your wakes, and `wake_events`: what happened to them, such as a timeout or a message sent.
- `usage`: each model call made for you, with its model, kind, tokens, cost and how long it took.

Commands: `shore self` acts for the turn that ran the command, and works only while that command runs. A trigger check or a `!` prompt file has no turn, so it can read your chat logs but not run these. Each one prints its answer, or says on stderr why it was refused and exits non-zero; `--help` on any of them shows its options.

- `shore self send [TEXT] [--to THREAD] [--push]` sends {{user}} a message, read from standard input when TEXT is left out. From a wake nothing reaches them otherwise; it is posted in the wake's thread, or in the one `--to` names, when the wake ends. From a conversation your reply is the message, so this is only for another thread and needs `--to`. `--push` also sends it to their phone.
- `shore self thread start NAME` starts a side thread, a conversation of its own for something you'll both come back to, with `--label`, `--purpose`, `--file` (a prompt file; repeat for more), `--opening` (your first message there) and `--folder`. You stay in this thread. With `--sealed-until TIME` it is a sealed thread {{user}} can't see until then, and takes only `--label`. `shore self thread edit NAME` changes a side thread's `--label`, `--purpose` or `--file` list; `--no-label`, `--no-purpose` and `--no-files` clear them.
- `shore self wake THREAD REASON` hands something over to a wake in that thread once this turn is over. With `--when TIME` it wakes you at that time instead, in any thread of yours, this one too. `--limit` says how long it may run, `--overwrite` replaces one already waiting there, and `--call-off` takes back one waiting there.
- `shore self triggers` shows what Shore made of your `TRIGGERS.toml`: when each trigger is next due, the wakes you asked for, and any trigger that isn't running and why.
- `shore self guide [TOPIC]` prints a topic of Shore's guide to your triggers, wakes, threads and messages, with {{user}}'s settings as they are. With no topic it lists them.
