#{{id}} {{when}}{{#if every}}, every {{every}}{{/if}}{{#if project}}, project {{project}}{{/if}}{{#if check}}, check `{{check}}`{{/if}}: {{note}}{{#if failed}}
    Check failed {{failed_at}}: {{failed}}{{/if}}{{#if wake_failed}}
    Came due, but waking you failed {{wake_failed_at}}; retrying at the time above: {{wake_failed}}{{/if}}
