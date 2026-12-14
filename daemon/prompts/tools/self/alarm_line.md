#{{id}} {{when}}{{#if every}}, every {{every}}{{/if}}{{#if project}}, in {{project}}{{/if}}{{#if check}}, check `{{check}}`{{/if}}: {{note}}{{#if failed}}
    Its check failed {{failed_at}}: {{failed}}{{/if}}{{#if wake_failed}}
    It went off, but waking you failed {{wake_failed_at}}, and is tried again at the time above: {{wake_failed}}{{/if}}
