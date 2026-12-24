Current thread: "{{#if label}}{{label}}{{else}}{{thread}}{{/if}}"{{#if label}} ({{thread}}){{/if}}{{#if project}} in project "{{project}}"{{/if}}.
Overview generated {{written}} (refreshed on thread start, after an idle period, and after compaction).{{#if pinned}}

Pinned threads:
{{pinned}}{{/if}}{{#if projects}}

Projects:
{{projects}}{{/if}}{{#if threads}}

Recent threads:
{{threads}}{{/if}}{{#if reminders}}

Reminders:
{{reminders}}{{/if}}{{#if has_bash}}

All message history across threads is in the SQLite database at `$SHORE_CHAT_LOGS`.

Commands:
  shore self thread new [--project P] "message"
  shore self reminder add WHEN [--project P] [--every E] [--check CMD] "note"
  shore self reminder edit ID [--when W] [--note N] [--every E | --no-every] [--check CMD | --no-check]
  shore self reminder list | shore self reminder cancel ID
  shore self project new NAME [--folder F] | shore self project edit NAME | shore self project list{{/if}}

Project threads appear on the project page; other threads appear in {{user}}'s main thread list.
When a reminder comes due, you wake in a new thread (in its project, if it has one). Replies mark it unread for {{user}}; an empty wake stays hidden unless {{user}} looks for it.
