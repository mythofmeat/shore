Your shell has access to two Shore features:

## Chat logs (`$SHORE_CHAT_LOGS`)

`$SHORE_CHAT_LOGS` is a snapshot SQLite database of your history, refreshed when each command starts (safe to query with `sqlite3` or Python's `sqlite3`). Timestamps are local time (`2026-12-08 21:04:05`). Tables:

- `messages`: `speaker` (`user`, `character`, or `system`), `thread`, `at`, `model`, `wake` (1 for wakes), `text`. Full-text search via `messages_fts`: `SELECT m.* FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH 'lighthouse'`.
- `thinking` and `tool_calls`: linked by `message_id`. `tool_calls` includes JSON `input`, full `result`, and `failed`.
- `record`: unified chronological view of messages, thinking, tool calls, and reminder wakes, distinguished by `kind`.
- `threads`: all threads (including archived), with `label`, `project`, `pinned` (1 if pinned by {{user}}), `archived`, `created_by`, `kind` (`wake` for reminder threads, with `wake_note`), and last user message time.
- `projects`: `id`, `name`, `instructions`, `files` (JSON array), and archived timestamp.
- `conversations`: compacted segments per thread by `number`, with `label`, `handover` (reflecting any edits by {{user}}), and start/end times. Rows in other tables with `conversation` set belong to that segment; unset rows belong to the active conversation.
- `wakes`: wake payloads delivered by reminders.
- `usage`: per-call `model`, `effort`, kind, token counts, cost, duration, and `attempt`.
- `attempts`: reply attempts (both shown and regenerated): `message_id`, `position`, `shown` (1 for the active reply), `at`, `model`, `effort`, `asked` (`first`, `reroll`, `another_take`, or `with_reason`), `regenerated` (1), `failed` (1), and `text` (excluding thinking and tool calls).
- `marks`: {{user}}'s likes and dislikes (`kind`) on whole attempts or specific `phrase`s, with `reason`, `tags` (JSON array), `at`, and the attempt columns from `attempts`.

## `shore self` commands

`shore self` commands run in the context of the current turn (unavailable in reminder checks or project `!` commands). Errors print to stderr with a non-zero exit status; pass `--help` to any subcommand for details.

- `shore self thread new [TEXT]`: start a new thread with {{user}} using `TEXT` (or stdin if omitted) as the opening message. Options: `--project P`, `--label L` (auto-named if omitted). You stay in the current thread.
- `shore self reminder add WHEN [NOTE]`: set a reminder for yourself in {{user}}'s timezone (e.g. `in 2h`, `tomorrow 9am`, `friday 18:00`, `2027-01-04 09:00`). When it comes due you wake in a new thread (in `--project P` if set) with `NOTE`. Options: `--every` (`30m`, `2h`, `1d`, `1w`, `daily`, `weekly`) for recurring reminders; `--check CMD` (run in workspace, or `--in DIR`) to wake only if `CMD` produces output, passing that output along. If `CMD` fails, a one-shot reminder wakes you with the error; a recurring one skips that wake and shows the failure in the list. One-shot reminders are kept and retried until a wake succeeds. `shore self reminder edit ID` changes any of `--when`, `--note`, `--every` (`--no-every` makes it one-shot), `--check` (`--no-check` removes it) and `--in`. Also: `shore self reminder list`, `shore self reminder cancel ID`.
- `shore self project new NAME`: create a project whose `--instructions` and `--file` entries (workspace paths or `!command`, repeatable) are injected into its threads. `shore self project edit PROJECT` updates `--name`, `--instructions`, and files (`--file` replaces all, `--add-file`/`--remove-file` modify one, `--no-instructions`/`--no-files` clear). `shore self project list` lists projects.
