export function renderStarterConfig(): string {
  return `# Shore configuration. Set ANTHROPIC_API_KEY in the environment or .env.
# \`shore config --all\` lists every optional setting, defaults included, and
# \`shore config keys\` the type each one takes.
# Each folder in characters/ is a character; its workspace is characters/<name>/workspace.
# Additional TOML files in conf.d/ load automatically, in filename order.
# The first visit to the web UI, or the first \`shore sign-in\`, chooses the password.

[providers.anthropic]
api_key_env = "ANTHROPIC_API_KEY"
discover = true

[chat]
model = "anthropic:claude-opus-4-8"

[tools]
enabled = ["bash", "read"]

# The system prompt, in this order. A part is a file in this directory (file),
# a file in the character's workspace (workspace), or a part Shore writes (shore).
# A part with model = "<regular expression>" goes only to the models whose
# provider:model_id it matches, such as "claude-opus-5" or "^agy:".
[[prompt]]
workspace = "SOUL.md"

[[prompt]]
shore = "current_thread"

[[prompt]]
shore = "pinned_threads"

[[prompt]]
shore = "recent_threads"

[[prompt]]
shore = "project_list"

[[prompt]]
shore = "reminders"

[[prompt]]
shore = "project"

[[prompt]]
shore = "shell"

[[prompt]]
shore = "text_before_tools"

# An image costs one token per 28×28-pixel patch. A 4:3 photo costs 1,036 tokens
# at 1024×768, 2,352 at 1568×1176 and 3,888 at 2000×1500 (the default size);
# models before Claude 4.7 cap any image at 1,568. To send smaller copies:
# [images]
# max_tokens = 1600  # a 4:3 photo arrives at about 1270×952 (1,564 tokens)
# max_edge = 1024    # longest side in pixels; the stricter of the two wins
`;
}
