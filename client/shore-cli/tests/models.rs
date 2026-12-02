#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::json;

use support::{asked, printed, sent};

fn lines(output: &Output) -> Vec<String> {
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
fn model_info_lists_where_a_model_comes_from_and_how_much_it_holds() {
    let (output, frames) = asked(
        json!({
            "name": "opus", "qualified_name": "anthropic:opus", "category": "chat", "provider_key": "anthropic",
            "sdk": "anthropic", "model_id": "claude-opus-4", "api_key_env": "ANTHROPIC_API_KEY", "base_url": null,
            "max_context_tokens": 200_000, "max_output_tokens": 32_000, "temperature": null, "top_p": null,
            "reasoning_budget_tokens": null, "gemini_thinking_mode": null, "max_tool_rounds": null,
            "reasoning_effort": null, "cache_ttl": null, "cache_keepalive": null, "cache_keepalive_pings": null,
            "reasoning_replay": null, "zai_clear_reasoning": null, "supports_images": null, "openrouter_routing": null,
        }),
        &["model", "info", "opus"],
    );
    assert_eq!(
        lines(&output),
        [
            "\u{2500}\u{2500} anthropic:opus",
            "provider anthropic",
            "model id claude-opus-4",
            "sdk anthropic",
            "base url (unset)",
            "api key env ANTHROPIC_API_KEY",
            "context 200.0K",
            "max output 32.0K",
        ]
    );
    assert_eq!(
        sent(&frames),
        [(Some("model_info"), Some(&json!({ "name": "opus" })))]
    );
}

fn switched(cleared: &[&str]) -> serde_json::Value {
    json!({
        "target": "role", "active": "anthropic:claude-haiku-4-5-20251001", "qualified_name": "anthropic:haiku",
        "provider": "anthropic", "model_id": "claude-haiku-4-5-20251001", "changed": true, "role": "background",
        "config_key": "background.model", "cleared": cleared, "file": "/cfg/config.toml", "restart_required": [],
    })
}

#[test]
fn setting_the_wakes_model_says_which_role_changed_and_which_overrides_it_cleared() {
    let (output, frames) = asked(
        switched(&["wake", "dream", "recap"]),
        &["model", "use", "haiku", "--background"],
    );
    assert_eq!(
        lines(&output),
        [
            "Model for wakes set to: anthropic:claude-haiku-4-5",
            "cleared wake, dream and recap",
        ]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("switch_model"),
            Some(&json!({ "name": "haiku", "background_task": "all" }))
        )]
    );
    let (one, _one_frames) = asked(
        switched(&["wake"]),
        &["model", "use", "haiku", "--background"],
    );
    assert_eq!(
        lines(&one),
        [
            "Model for wakes set to: anthropic:claude-haiku-4-5",
            "cleared wake",
        ]
    );
    let (none, _none_frames) = asked(switched(&[]), &["model", "use", "haiku", "--background"]);
    assert_eq!(
        lines(&none),
        ["Model for wakes set to: anthropic:claude-haiku-4-5"]
    );
}

#[test]
fn favoriting_a_model_says_so() {
    let (output, frames) = asked(
        json!({ "qualified_name": "anthropic:opus", "provider": "anthropic", "model_id": "opus", "favorite": true, "changed": true, "favorites": ["anthropic:opus"] }),
        &["model", "fav", "opus"],
    );
    assert_eq!(lines(&output), ["Favorited anthropic:opus."]);
    assert_eq!(
        sent(&frames),
        [(
            Some("favorite_model"),
            Some(&json!({ "name": "opus", "favorite": true }))
        )]
    );
}

#[test]
fn resetting_the_model_says_what_it_is_now() {
    let (output, frames) = asked(
        json!({ "target": "character", "active": "anthropic:opus", "previous_provider": "anthropic", "previous_model_id": "haiku", "reset_to": "config" }),
        &["model", "--reset"],
    );
    assert_eq!(lines(&output), ["Model reset to: anthropic:opus"]);
    assert_eq!(sent(&frames), [(Some("reset_model"), Some(&json!({})))]);
}

fn setting(value: &serde_json::Value, more: &serde_json::Value) -> serde_json::Value {
    let mut changed = json!({
        "changed": true, "scope": "character", "model": "anthropic:opus", "provider": "anthropic",
        "model_id": "opus", "key": "temperature", "value": value,
    });
    if let (Some(fields), Some(extra)) = (changed.as_object_mut(), more.as_object()) {
        for (key, field) in extra {
            let _set = fields.insert(key.clone(), field.clone());
        }
    }
    changed
}

#[test]
fn setting_a_model_setting_says_its_scope_value_and_model_and_passes_on_a_warning() {
    let (set, frames) = asked(
        setting(&json!(0.8), &json!({})),
        &["model", "setting", "temperature", "0.8"],
    );
    assert_eq!(
        lines(&set),
        ["[character] temperature = 0.8 (anthropic:opus)"]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("set_model_setting"),
            Some(&json!({ "key": "temperature", "value": "0.8", "scope": "character" }))
        )]
    );
    let (cleared, _cleared_frames) = asked(
        setting(
            &serde_json::Value::Null,
            &json!({ "background_task": "all", "warning": "wakes use another model" }),
        ),
        &["model", "setting", "--reset", "temperature", "--background"],
    );
    assert_eq!(
        lines(&cleared),
        [
            "[character] temperature = (cleared) (wakes, anthropic:opus)",
            "warning: wakes use another model",
        ]
    );
    let (wake, _wake_frames) = asked(
        setting(&json!("low"), &json!({ "background_task": "wake" })),
        &["model", "setting", "temperature", "low", "--wake"],
    );
    assert_eq!(
        lines(&wake),
        ["[character] temperature = low (wake, anthropic:opus)"]
    );
}
