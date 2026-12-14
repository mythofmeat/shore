[Alarm #{{id}} went off at {{now}}. You set it {{set}}{{#if from}} in "{{from}}"{{/if}}{{#if every}}, to go off every {{every}}{{/if}}.{{#if late}} It's {{late}} now: Shore couldn't wake you sooner{{#if problem}} ({{problem}}){{/if}}.{{/if}}{{#if failed}}]

[Its check, `{{check}}`, failed: {{failed}}
The note was written before the check ran, so what it says may not have happened. The note:]{{else}} Its note:]{{/if}}

{{note}}{{#if output}}

[Its check printed:]
{{output}}{{/if}}

[This is a new thread of your own{{#if project}}, in the project {{project}}{{/if}}, not a message from {{user}}. Write here and it's marked new for them. Write nothing and they won't see it unless they go looking.]
