[Reminder #{{id}} for {{now}} (set {{set}}{{#if from}} in "{{from}}"{{/if}}{{#if every}}, repeating every {{every}}{{/if}}{{#if changed}}, changed {{changed}}{{#if by_user}} by {{user}}{{/if}}{{/if}}).{{#if late}} It is now {{late}}; waking you failed until now{{#if problem}} ({{problem}}){{/if}}.{{/if}}{{#if failed}}]

[Check command `{{check}}` failed: {{failed}}
The note was written before the check ran, so what it says may not have happened. Note:]{{else}} Note:]{{/if}}

{{note}}{{#if output}}

[Check command output:]
{{output}}{{/if}}

[This is a new wake thread{{#if project}} in project "{{project}}"{{/if}}, not a message from {{user}}. Replies mark it unread for {{user}}; an empty wake stays hidden unless {{user}} looks for it.]
