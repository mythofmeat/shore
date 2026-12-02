#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{StandIn, asked, printed, sent, shore_in};

fn raw(output: &Output) -> Value {
    assert!(output.status.success(), "{output:?}");
    serde_json::from_str(&printed(output)).unwrap_or_else(|error| panic!("{error}: {output:?}"))
}

fn said(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn an_error_from_the_daemon_is_reported_once_and_fails_the_command() {
    let daemon = StandIn::start(&["ada"], None, |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        vec![
            json!({ "type": "error", "rid": frame["rid"], "code": "not_found", "message": "no such thing" }),
        ]
    });
    let home = tempfile::tempdir().unwrap();
    let output = shore_in(home.path(), &daemon.addr)
        .arg("status")
        .output()
        .unwrap();
    assert!(!output.status.success(), "{output:?}");
    assert_eq!(said(&output), "server error [not_found]: no such thing\n");
    assert!(printed(&output).is_empty(), "{output:?}");
}

#[test]
fn a_character_the_daemon_is_not_serving_is_refused_before_anything_is_asked() {
    let (output, frames) = asked(json!({}), &["--character", "bo", "status"]);
    assert!(!output.status.success(), "{output:?}");
    assert_eq!(
        said(&output),
        "error: no character named \"bo\"; the daemon is serving \"ada\". Run `shore character` to list them.\n"
    );
    assert_eq!(sent(&frames), []);
}

fn status() -> Value {
    json!({
        "character": "ada", "keepalive_halts": [], "turn_count": 3, "active_model": null,
        "config_dir": "/config", "data_dir": "/data", "cache_dir": "/cache",
        "pending_deferred_edit_count": 0, "pending_deferred_edits": [],
        "tokens": { "input": 0, "output": 0, "cache_read": 0, "cache_write": 0 },
        "autonomy": null, "activity": null, "history_index": null, "sections": [],
    })
}

#[test]
fn status_json_prints_what_the_daemon_reported() {
    let (output, frames) = asked(status(), &["status", "--json"]);
    assert_eq!(raw(&output), status());
    assert_eq!(sent(&frames), [(Some("status"), Some(&json!({})))]);
}

#[test]
fn json_for_the_model_and_provider_listings_prints_what_the_daemon_sent() {
    let models = json!({
        "roles": [], "models": {}, "active": null, "include_hidden": false,
        "favorites_only": false, "favorite_count": 0, "hidden_count": 0,
    });
    let (listed, frames) = asked(models.clone(), &["model", "--json"]);
    assert_eq!(raw(&listed), models);
    assert_eq!(sent(&frames), [(Some("list_models"), Some(&json!({})))]);

    let providers = json!({ "providers": [] });
    let (shown, provider_frames) = asked(providers.clone(), &["provider", "--json"]);
    assert_eq!(raw(&shown), providers);
    assert_eq!(
        sent(&provider_frames),
        [(Some("list_providers"), Some(&json!({})))]
    );
}

fn provider() -> Value {
    json!({
        "name": "anthropic", "enabled": true, "sdk": "anthropic", "base_url": null, "discovery_enabled": true,
        "keys": [], "ignore_models": [], "subscription": false, "no_auth": false, "selection": "order",
        "pinned": null, "credentials": [],
        "cache": { "present": false, "models": 0, "visible": 0, "hidden": 0, "fetched_at": null },
    })
}

#[test]
fn json_asked_for_after_a_provider_s_name_prints_what_the_daemon_sent() {
    let (output, frames) = asked(provider(), &["provider", "anthropic", "--json"]);
    assert_eq!(raw(&output), provider());
    assert_eq!(
        sent(&frames),
        [(
            Some("provider_detail"),
            Some(&json!({ "provider": "anthropic" }))
        )]
    );
}

fn threads(chat_model: &Value) -> Value {
    let thread = |id: &str, model: &Value| json!({ "id": id, "created_at": "2026-11-12T00:00:00Z", "compaction": true, "chat_model": model, "home": id == "main", "current": id == "main" });
    json!({
        "character": "ada", "home": "main", "current": "main",
        "threads": [thread("main", &json!("anthropic:opus")), thread("lighthouse", chat_model)],
    })
}

#[test]
fn a_model_used_in_a_named_thread_is_pinned_to_that_thread() {
    let (pinned, frames) = asked(
        threads(&json!("openrouter:glm")),
        &["--thread", "lighthouse", "model", "use", "openrouter:glm"],
    );
    assert!(pinned.status.success(), "{pinned:?}");
    assert_eq!(
        printed(&pinned),
        "Thread lighthouse now has its own model: openrouter:glm"
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("thread_model"),
            Some(&json!({ "name": "lighthouse", "model": "openrouter:glm" }))
        )]
    );

    let (unpinned, _unpinned_frames) = asked(
        threads(&Value::Null),
        &["--thread", "lighthouse", "model", "reset"],
    );
    assert_eq!(
        printed(&unpinned),
        "Thread lighthouse now uses the character's model"
    );

    let (raw_pin, raw_frames) = asked(
        threads(&Value::Null),
        &["--thread", "lighthouse", "model", "--reset", "--json"],
    );
    assert_eq!(raw(&raw_pin), threads(&Value::Null));
    assert_eq!(
        sent(&raw_frames),
        [(Some("thread_model"), Some(&json!({ "name": "lighthouse" })))]
    );
}

fn efforts(lighthouse: &Value) -> Value {
    let thread = |id: &str, effort: &Value| json!({ "id": id, "created_at": "2026-11-12T00:00:00Z", "compaction": true, "reasoning_effort": effort, "home": id == "main", "current": id == "main" });
    json!({
        "character": "ada", "home": "main", "current": "main",
        "threads": [thread("main", &json!("low")), thread("lighthouse", lighthouse)],
    })
}

#[test]
fn a_reasoning_effort_set_in_a_named_thread_is_kept_for_that_thread() {
    let (kept, frames) = asked(
        efforts(&json!("high")),
        &[
            "--thread",
            "lighthouse",
            "model",
            "setting",
            "reasoning_effort",
            "high",
        ],
    );
    assert!(kept.status.success(), "{kept:?}");
    assert_eq!(
        printed(&kept),
        "Thread lighthouse now has its own reasoning effort: high"
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("thread_effort"),
            Some(&json!({ "name": "lighthouse", "effort": "high" }))
        )]
    );

    let (cleared, cleared_frames) = asked(
        efforts(&Value::Null),
        &[
            "--thread",
            "lighthouse",
            "model",
            "setting",
            "reasoning_effort",
            "--reset",
        ],
    );
    assert_eq!(
        printed(&cleared),
        "Thread lighthouse now uses the character's reasoning effort"
    );
    assert_eq!(
        sent(&cleared_frames),
        [(
            Some("thread_effort"),
            Some(&json!({ "name": "lighthouse" }))
        )]
    );

    let (raw_effort, _raw_frames) = asked(
        efforts(&json!("low")),
        &[
            "--thread",
            "lighthouse",
            "model",
            "setting",
            "reasoning_effort",
            "low",
            "--json",
        ],
    );
    assert_eq!(raw(&raw_effort), efforts(&json!("low")));
}

#[test]
fn the_config_path_is_the_local_config_folder_when_no_daemon_says_otherwise() {
    let home = tempfile::tempdir().unwrap();
    let local = home.path().join("config").display().to_string();
    let unused = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = unused.local_addr().unwrap().to_string();
    drop(unused);
    let unreachable = shore_in(home.path(), &addr)
        .args(["config", "--path"])
        .output()
        .unwrap();
    assert!(unreachable.status.success(), "{unreachable:?}");
    assert_eq!(printed(&unreachable), local);
    assert_eq!(
        said(&unreachable),
        "(no daemon running \u{2014} showing local config dir)\n"
    );

    let daemon = StandIn::start(&["ada"], None, |_, frame| {
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": {} }),
        ]
    });
    let silent = shore_in(home.path(), &daemon.addr)
        .args(["config", "--path"])
        .output()
        .unwrap();
    assert!(silent.status.success(), "{silent:?}");
    assert_eq!(printed(&silent), local);
}

#[test]
fn trace_alone_lists_what_it_can_show_without_asking_the_daemon_anything() {
    let (output, frames) = asked(json!({}), &["trace"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        [
            format!("\u{2500}\u{2500} trace {}", "\u{2500}".repeat(71)),
            "  what the daemon did behind the conversation".to_owned(),
            String::new(),
            "  trace calls     raw model call payloads".to_owned(),
            "  trace wakes     what each wake thought and did".to_owned(),
            "  trace events    the wake timeline: fired, dormant, woke".to_owned(),
            "  trace errors    errors hit since start, and key fallbacks".to_owned(),
            "  trace subagent  stored subagent runs and their tools".to_owned(),
        ]
        .join("\n")
    );
    assert_eq!(sent(&frames), []);
}
