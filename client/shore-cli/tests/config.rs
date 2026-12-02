#![cfg(test)]

mod support;

use serde_json::json;

use support::{asked, printed, sent};

#[test]
fn config_path_prints_the_folder_the_daemon_reads_its_config_from() {
    let (output, frames) = asked(
        json!({ "config_dir": "/srv/shore/config" }),
        &["config", "--path"],
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(printed(&output), "/srv/shore/config");
    assert_eq!(sent(&frames), [(Some("status"), Some(&json!({})))]);
}

fn configured() -> serde_json::Value {
    json!({
        "config": {
            "name": "ada",
            "chat": { "model": "opus", "max_tokens": 4096, "stop": null },
            "tags": ["a", 1, 2.5, true],
            "retries": 3,
        },
        "defaults": { "chat": { "max_tokens": 4096 }, "retries": 3 },
    })
}

#[test]
fn config_toml_prints_only_what_differs_from_the_defaults_with_values_before_tables() {
    let (output, frames) = asked(configured(), &["config", "--toml"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        sent(&frames).first().and_then(|(name, _)| *name),
        Some("config")
    );
    assert_eq!(
        printed(&output),
        [
            "name = \"ada\"",
            "tags = [",
            "    \"a\",",
            "    1,",
            "    2.5,",
            "    true,",
            "]",
            "",
            "[chat]",
            "model = \"opus\"",
        ]
        .join("\n")
    );
}

#[test]
fn config_toml_all_prints_the_defaults_too() {
    let (output, _frames) = asked(configured(), &["config", "--toml", "--all"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        [
            "name = \"ada\"",
            "retries = 3",
            "tags = [",
            "    \"a\",",
            "    1,",
            "    2.5,",
            "    true,",
            "]",
            "",
            "[chat]",
            "max_tokens = 4096",
            "model = \"opus\"",
        ]
        .join("\n")
    );
}

fn texts() -> serde_json::Value {
    let text = |name: &str,
                place: &str,
                owner: &str,
                required: bool,
                wording: Option<&str>,
                shipped: &str| {
        json!({ "name": name, "place": place, "owner": owner, "required": required, "wording": wording, "shipped": shipped, "file": null, "error": null, "values": [], "changed": false, "previous": null })
    };
    json!({ "texts": [
        {
            "name": "time", "place": "Before a user's message.", "owner": "yours", "required": false,
            "wording": "[now: {{now}}]\nand then", "shipped": "[{{now}}]", "file": "/srv/config/texts/time.md", "error": null,
            "values": [{ "name": "now", "about": "the time" }], "changed": false, "previous": null,
        },
        text("status", "The user's statuses.", "off", false, None, "[Their status: {{statuses}}]"),
        text("opened_by_you", "A user turn put first.", "shore", true, Some("[this conversation starts with your message]"), "[this conversation starts with your message]"),
        {
            "name": "label", "place": "The request for a label.", "owner": "yours", "required": true, "wording": null, "shipped": "Label this.",
            "file": "/srv/config/gone.md", "error": "text \"label\" could not be read at /srv/config/gone.md: no such file", "values": [],
            "changed": false, "previous": null,
        },
        text("cli_identity", "The CLI's first line.", "cli", false, Some("You are a Claude agent."), "You are a Claude agent."),
    ]})
}

#[test]
fn config_texts_lists_every_text_with_whose_wording_is_in_use_and_where_it_goes() {
    let (output, frames) = asked(texts(), &["config", "texts"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "time           yours      Before a user's message.\n  status         off        The user's statuses.\n  opened_by_you  Shore's    A user turn put first.\n  label          yours      The request for a label.\n  cli_identity   the CLI's  The CLI's first line."
    );
    assert_eq!(sent(&frames), [(Some("texts"), Some(&json!({})))]);
}

#[test]
fn config_texts_with_a_name_shows_the_wording_in_use_the_values_it_is_given_and_shores_beside_yours()
 {
    let (output, _frames) = asked(texts(), &["config", "texts", "time"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "── time · yours ────────────────────────────────────────────────────────────────\n  where    Before a user's message.\n  file     /srv/config/texts/time.md\n  {{now}}  the time\n\n  wording in use:\n    [now: {{now}}]\n    and then\n\n  Shore's wording:\n    [{{now}}]"
    );
    let (same, _same_asked) = asked(texts(), &["config", "texts", "opened_by_you"]);
    assert_eq!(
        printed(&same),
        "── opened_by_you · Shore's ─────────────────────────────────────────────────────\n  where   A user turn put first.\n  needed  yes, it can't be switched off\n\n  wording in use:\n    [this conversation starts with your message]"
    );
    let (broken, _broken_asked) = asked(texts(), &["config", "texts", "label"]);
    assert_eq!(
        printed(&broken),
        "── label · yours ───────────────────────────────────────────────────────────────\n  where   The request for a label.\n  file    /srv/config/gone.md\n  error   text \"label\" could not be read at /srv/config/gone.md: no such file\n  needed  yes, it can't be switched off\n\n  wording in use:\n    (none)\n\n  Shore's wording:\n    Label this."
    );
    let (off, _off_asked) = asked(texts(), &["config", "texts", "status"]);
    assert_eq!(
        printed(&off),
        "── status · off ────────────────────────────────────────────────────────────────\n  where  The user's statuses.\n\n  wording in use:\n    (none)\n\n  Shore's wording:\n    [Their status: {{statuses}}]"
    );
}

#[test]
fn config_texts_refuses_a_name_it_has_no_text_for_and_gives_the_list_as_json() {
    let (output, _frames) = asked(texts(), &["config", "texts", "nope"]);
    assert!(!output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stderr).trim(),
        "error: there is no text named \"nope\"; `shore config texts` lists them"
    );
    let (raw, _raw_asked) = asked(texts(), &["config", "texts", "--json"]);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&printed(&raw)).ok(),
        Some(texts())
    );
}

fn changed_texts() -> serde_json::Value {
    json!({ "texts": [
        {
            "name": "time", "place": "Before a user's message.", "owner": "shore", "required": false, "wording": "[{{now}}]",
            "shipped": "[{{now}}]", "file": null, "error": null, "values": [], "changed": false, "previous": null,
        },
        {
            "name": "wake", "place": "The end of a wake's opening.", "owner": "shore", "required": false, "wording": "Wake, please.",
            "shipped": "Wake, please.", "file": null, "error": null, "values": [], "changed": true, "previous": "Wake up.",
        },
        {
            "name": "wake_turn", "place": "Before a message sent from a wake.", "owner": "shore", "required": true, "wording": "[wake]",
            "shipped": "[wake]", "file": null, "error": null, "values": [], "changed": true, "previous": null,
        },
    ]})
}

#[test]
fn config_texts_marks_a_text_an_update_reworded_or_added_shows_the_wording_before_and_marks_them_seen_with_seen()
 {
    let (output, frames) = asked(changed_texts(), &["config", "texts"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "── changed in an update ────────────────────────────────────────────────────────\n  wake       Shore's, changed  The end of a wake's opening.\n  wake_turn  Shore's, new      Before a message sent from a wake.\n  `shore config texts --seen` marks them seen.\n\n── texts ───────────────────────────────────────────────────────────────────────\n  time  Shore's  Before a user's message."
    );
    assert_eq!(sent(&frames), [(Some("texts"), Some(&json!({})))]);
    let (detail, _detail_asked) = asked(changed_texts(), &["config", "texts", "wake"]);
    assert_eq!(
        printed(&detail),
        "── wake · Shore's, changed ─────────────────────────────────────────────────────\n  where  The end of a wake's opening.\n\n  wording in use:\n    Wake, please.\n\n  Shore's wording before an update changed it:\n    Wake up."
    );
    let (seen, seen_frames) = asked(texts(), &["config", "texts", "--seen"]);
    assert!(seen.status.success(), "{seen:?}");
    assert_eq!(sent(&seen_frames), [(Some("texts_seen"), Some(&json!({})))]);
    assert!(printed(&seen).starts_with("time           yours"));
}

fn reloaded(refreshed: bool) -> serde_json::Value {
    json!({
        "applied": true, "config_path": "/config/config.toml", "character": "ada",
        "changed_prompt_files": ["SOUL.md"], "prompts_refreshed": refreshed,
    })
}

#[test]
fn config_reload_without_a_terminal_leaves_edited_prompt_files_until_yes() {
    let (output, frames) = asked(reloaded(false), &["config", "reload"]);
    assert!(output.status.success(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains(
            "Prompt files were edited (SOUL.md); they aren't in use yet. Run again with --yes to use them."
        ),
        "{output:?}"
    );
    assert_eq!(
        printed(&output),
        "Configuration reloaded from /config/config.toml\nEdited prompt files not in use yet: SOUL.md (`shore config reload --yes` uses them; so does the next compaction)"
    );
    assert_eq!(
        sent(&frames),
        [
            (Some("config_reload"), Some(&json!({}))),
            (
                Some("config_reload"),
                Some(&json!({ "apply": true, "refresh_prompts": false }))
            ),
        ]
    );
    let (yes, yes_frames) = asked(reloaded(true), &["config", "reload", "--yes"]);
    assert_eq!(
        printed(&yes),
        "Configuration reloaded from /config/config.toml\nPrompt files now in use: SOUL.md (the next message misses the prompt cache)"
    );
    assert_eq!(
        sent(&yes_frames).get(1),
        Some(&(
            Some("config_reload"),
            Some(&json!({ "apply": true, "refresh_prompts": true }))
        ))
    );
}

#[test]
fn config_tools_lists_the_tools_and_the_subagents_they_belong_to() {
    let (output, frames) = asked(
        json!({
            "tools": [{ "tool": "read", "main": true, "subagents": ["librarian"] }],
            "subagents": [{ "name": "librarian", "enabled": true, "tools": ["read"], "model": null }],
            "mcp": [], "warnings": [],
        }),
        &["config", "tools"],
    );
    assert!(output.status.success(), "{output:?}");
    let shown = printed(&output);
    assert!(shown.contains("── subagents ─"), "{shown}");
    assert!(shown.contains("librarian"), "{shown}");
    assert_eq!(sent(&frames), [(Some("tools"), Some(&json!({})))]);
}

#[test]
fn model_lists_the_roles_in_use_in_the_words_people_read() {
    let (output, frames) = asked(
        json!({
            "roles": [
                { "role": "chat", "model": "anthropic:opus", "source": "character" },
                { "role": "wake", "model": "anthropic:haiku", "source": "inherits chat" },
                { "role": "sub-agents", "model": null, "source": null },
            ],
            "models": {}, "active": "anthropic:opus", "include_hidden": false,
            "favorites_only": false, "favorite_count": 0, "hidden_count": 0,
        }),
        &["model"],
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "── in use ──────────────────────────────────────────────────────────────────────\n  chat       anthropic:opus   character\n  wake       anthropic:haiku  inherits chat\n  subagents  (not set)\n\n── models ──────────────────────────────────────────────────────────────────────\n  (no models available)"
    );
    assert_eq!(sent(&frames), [(Some("list_models"), Some(&json!({})))]);
}

#[test]
fn model_setting_names_each_role_the_flag_that_targets_it_and_what_it_was_tuned_with() {
    let (output, frames) = asked(
        json!({
            "overview": true, "character": "ada", "inherited_count": 0,
            "roles": [
                { "role": "wake", "flag": "--wake", "model": "anthropic:claude-x", "source": "inherits chat", "inherited": true, "settings": [{ "key": "max_tool_rounds", "value": 2, "scope": "character" }], "error": null },
                { "role": "sub-agent: idle", "flag": "--subagent=idle", "model": "anthropic:claude-y", "source": null, "inherited": false, "settings": [], "error": "no model named claude-y" },
            ],
        }),
        &["model", "setting"],
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "── model settings · ada ────────────────────────────────────────────────────────\n  * wake  anthropic:claude-x\n    from    inherits chat\n    target  shore model setting --wake\n      max_tool_rounds  2  character\n\n  · subagent idle  anthropic:claude-y\n    target      shore model setting --subagent=idle\n    unresolved  no model named claude-y\n\n  add a target flag to see or set just one of these"
    );
    assert_eq!(
        sent(&frames),
        [(Some("model_settings"), Some(&json!({ "overview": true })))]
    );
}

fn words(output: &std::process::Output) -> Vec<String> {
    assert!(output.status.success(), "{output:?}");
    printed(output)
        .lines()
        .map(|line| {
            line.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .trim_end_matches('\u{2500}')
                .trim_end()
                .to_owned()
        })
        .collect()
}

#[test]
fn config_shows_what_differs_from_the_defaults() {
    let (output, frames) = asked(
        json!({ "config": { "name": "ada", "retries": 3 }, "defaults": { "retries": 3 } }),
        &["config"],
    );
    assert_eq!(
        words(&output),
        [
            "\u{2500}\u{2500} config",
            "name ada",
            "showing what differs from defaults \u{00b7} -a for everything",
        ]
    );
    assert_eq!(sent(&frames), [(Some("config"), Some(&json!({})))]);
}

#[test]
fn config_check_says_where_the_models_come_from() {
    let (output, frames) = asked(
        json!({
            "valid": true, "warnings": [], "info": [], "config_dir": "/cfg", "data_dir": "/data", "cache_dir": "/cache",
            "chat_models": 0, "providers": 2,
        }),
        &["config", "--check"],
    );
    assert_eq!(
        words(&output),
        [
            "\u{2500}\u{2500} config check",
            "config dir /cfg",
            "data dir /data",
            "models from 2 provider(s) by discovery",
            "",
            "no problems found",
        ]
    );
    assert_eq!(sent(&frames), [(Some("config_check"), Some(&json!({})))]);
}

#[test]
fn config_keys_lists_the_settable_keys_matching_the_filter() {
    let entry = |key: &str| json!({ "key": key, "kind": "string", "type": "string", "settable": true, "optional": true, "restart_required": false, "secret": false, "values": [] });
    let (output, frames) = asked(
        json!({
            "schema": [entry("chat.model"), entry("web.host")],
            "sources": { "chat_models": [], "tools": [], "subagents": [], "characters": [], "providers": [] },
        }),
        &["config", "keys", "chat"],
    );
    assert_eq!(
        words(&output).get(..2),
        Some(
            &[
                "\u{2500}\u{2500} config keys \u{00b7} chat".to_owned(),
                "chat.model string".to_owned(),
            ][..]
        )
    );
    assert_eq!(sent(&frames), [(Some("config_schema"), Some(&json!({})))]);
}

#[test]
fn config_reload_names_the_changes_that_wait_for_a_daemon_restart() {
    let reload = |restart: &serde_json::Value| {
        asked(
            json!({ "applied": true, "config_path": "/config/config.toml", "character": "ada", "changed_prompt_files": [], "restart_required": restart }),
            &["config", "reload"],
        )
        .0
    };
    assert_eq!(
        printed(&reload(&json!(["web.port", "web.host"]))),
        "Configuration reloaded from /config/config.toml\nRestart shore-daemon to apply startup-owned changes: web.port, web.host"
    );
    assert_eq!(
        printed(&reload(&json!([]))),
        "Configuration reloaded from /config/config.toml"
    );
}
