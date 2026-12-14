Current thread: "{{#if label}}{{label}}{{else}}{{thread}}{{/if}}"{{#if label}} ({{thread}}){{/if}}{{#if project}} in project "{{project}}"{{/if}}.
Overview generated {{written}} (refreshed on thread start, after an idle period, and after compaction).{{#if pinned}}

Pinned threads:
{{pinned}}{{/if}}{{#if projects}}

Projects:
{{projects}}{{/if}}{{#if threads}}

Recent threads:
{{threads}}{{/if}}{{#if alarms}}

Alarms:
{{alarms}}{{/if}}

All message history across threads is in the SQLite database at `$SHORE_CHAT_LOGS`.

Commands:
  shore self thread new [--project P] "message"
  shore self alarm add WHEN [--project P] [--every E] [--check CMD] "note"
  shore self alarm list | shore self alarm cancel ID
  shore self project new NAME [--folder F] | shore self project edit NAME | shore self project list

Project threads appear on the project page; other threads appear in {{user}}'s main thread list.
When an alarm fires, you wake in a new thread (inside the alarm's project, if set). Replies mark it unread for {{user}}; an empty wake stays hidden unless {{user}} looks for it.
