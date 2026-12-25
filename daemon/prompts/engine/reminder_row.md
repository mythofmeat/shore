- #{{id}} {{when}}{{#if every}}, every {{every}}{{/if}}{{#if project}}, {{project}}{{/if}}: {{note}}{{#if failed}}
  Check failed {{failed_at}}: {{failed}}{{/if}}{{#if wake_failed}}
  Came due, but waking you failed {{wake_failed_at}}, and is tried again at the time above: {{wake_failed}}{{/if}}
