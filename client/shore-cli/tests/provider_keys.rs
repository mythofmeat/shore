#![cfg(test)]

mod support;

use std::io::Write as _;
use std::process::{Output, Stdio};

use serde_json::{Value, json};

use support::{StandIn, sent, shore_in};

fn credential(standing: &str, env: Option<&str>) -> Value {
    json!({
        "name": "env", "kind": "env", "enabled": true, "standing": standing, "detail": null, "hint": null,
        "env": env, "checked_at": null, "pinned": false, "in_use": false, "warn_on_fallback": false,
        "limit": null, "usage": null,
    })
}

fn provider(name: &str, kind: &str, credentials: &[Value]) -> Value {
    json!({
        "name": name, "enabled": true, "sdk": "openai", "base_url": null, "discovery_enabled": false,
        "keys": [], "ignore_models": [], "subscription": false, "no_auth": false, "selection": "order",
        "pinned": null, "credential_kind": kind, "credentials": credentials,
        "cache": { "present": false, "models": 0, "visible": 0, "hidden": 0, "fetched_at": null },
    })
}

fn daemon(kind: &'static str, credentials: Vec<Value>) -> StandIn {
    StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        let name = frame["name"].as_str().unwrap_or_default();
        let shown = provider(
            support::at(frame, &["args", "provider"])
                .as_str()
                .or_else(|| support::at(frame, &["args", "name"]).as_str())
                .unwrap_or_default(),
            kind,
            &credentials,
        );
        let data = match name {
            "provider_detail" => shown,
            "start_sign_in" => json!({
                "provider": "claude_agent", "credential": "work-1", "url": "https://sign.example/auth",
                "expires_at": "2026-12-02T00:10:00Z", "message": "Open this link to sign in",
            }),
            "cancel_sign_in" => {
                json!({ "provider": "claude_agent", "credential": "work-1", "message": "Stopped." })
            }
            "remove_provider" => {
                json!({ "provider": "openrouter", "keys_removed": 0, "limits_removed": 0, "file": "/cfg/providers.toml" })
            }
            _ => json!({ "provider": shown, "message": "Saved.", "file": "/cfg/providers.toml" }),
        };
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": data }),
        ]
    })
}

fn run(daemon: &StandIn, args: &[&str], typed: Option<&str>) -> (Output, Vec<Value>) {
    let home = tempfile::tempdir().unwrap();
    let mut command = shore_in(home.path(), &daemon.addr);
    let _args = command.args(args);
    let output = match typed {
        Some(text) => {
            let mut child = command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(text.as_bytes())
                .unwrap();
            child.wait_with_output().unwrap()
        }
        None => command.stdin(Stdio::null()).output().unwrap(),
    };
    let frames = daemon
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] != "hello")
        .collect();
    (output, frames)
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn a_piped_key_is_added_without_asking_whether_the_provider_signs_in() {
    let stand_in = daemon("api_key", Vec::new());
    let (added, frames) = run(
        &stand_in,
        &["provider", "openrouter", "auth", "--add", "work", "--stdin"],
        Some("  sk-piped  \n"),
    );
    assert!(added.status.success(), "{added:?}");
    assert_eq!(
        sent(&frames),
        [(
            Some("add_credential"),
            Some(&json!({ "provider": "openrouter", "name": "work", "secret": "sk-piped" }))
        )]
    );

    let empty = daemon("api_key", Vec::new());
    let (refused, nothing) = run(
        &empty,
        &["provider", "openrouter", "auth", "--add", "work", "--stdin"],
        Some(" \n"),
    );
    assert!(!refused.status.success(), "{refused:?}");
    assert_eq!(
        stderr(&refused),
        "error: nothing came in on standard input\n"
    );
    assert_eq!(sent(&nothing), []);
}

#[test]
fn a_key_to_be_typed_with_no_terminal_to_type_it_on_is_refused() {
    let stand_in = daemon("api_key", Vec::new());
    let (refused, frames) = run(
        &stand_in,
        &["provider", "openrouter", "auth", "--add", "work"],
        None,
    );
    assert!(!refused.status.success(), "{refused:?}");
    assert_eq!(
        stderr(&refused),
        "error: there's no terminal to ask for the key on; pipe it in with --stdin, or point at an environment variable with --env\n"
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("provider_detail"),
            Some(&json!({ "provider": "openrouter" }))
        )]
    );
}

#[test]
fn adding_a_key_to_a_provider_that_signs_in_signs_in_with_the_pasted_code() {
    let stand_in = daemon("login", Vec::new());
    let (signed, frames) = run(
        &stand_in,
        &["provider", "claude_agent", "auth", "--add", "work"],
        Some(" the-code \n"),
    );
    assert!(signed.status.success(), "{signed:?}");
    assert_eq!(
        stderr(&signed),
        "Open this link to sign in:\n\nhttps://sign.example/auth\n\nPaste the code here: "
    );
    assert_eq!(
        sent(&frames),
        [
            (
                Some("provider_detail"),
                Some(&json!({ "provider": "claude_agent" }))
            ),
            (
                Some("start_sign_in"),
                Some(&json!({ "provider": "claude_agent", "credential": "work", "add": true }))
            ),
            (
                Some("finish_sign_in"),
                Some(
                    &json!({ "provider": "claude_agent", "credential": "work-1", "code": "the-code" })
                )
            ),
        ]
    );
}

#[test]
fn a_sign_in_given_no_code_is_cancelled_and_changes_nothing() {
    let stand_in = daemon("login", Vec::new());
    let (stopped, frames) = run(
        &stand_in,
        &["provider", "claude_agent", "auth", "main", "--login"],
        Some("\n"),
    );
    assert!(!stopped.status.success(), "{stopped:?}");
    assert!(
        stderr(&stopped)
            .ends_with("Paste the code here: error: stopped signing in; nothing changed\n"),
        "{stopped:?}"
    );
    assert_eq!(
        sent(&frames),
        [
            (
                Some("start_sign_in"),
                Some(&json!({ "provider": "claude_agent", "credential": "main" }))
            ),
            (
                Some("cancel_sign_in"),
                Some(&json!({ "provider": "claude_agent", "credential": "work-1" }))
            ),
        ]
    );
}

#[test]
fn removing_a_provider_without_yes_or_a_terminal_to_ask_on_changes_nothing() {
    let stand_in = daemon("api_key", Vec::new());
    let (refused, frames) = run(&stand_in, &["provider", "openrouter", "remove"], None);
    assert!(!refused.status.success(), "{refused:?}");
    assert_eq!(
        stderr(&refused),
        "error: Remove provider openrouter, its stored keys and their limits? This can't be undone; re-run with --yes to go ahead.\n"
    );
    assert_eq!(sent(&frames), []);
}

#[test]
fn adding_a_provider_says_where_its_key_comes_from_or_how_to_add_one() {
    let found = daemon(
        "api_key",
        vec![credential("works", Some("OPENROUTER_API_KEY"))],
    );
    let (env, _env_frames) = run(&found, &["provider", "add", "openrouter"], None);
    assert!(env.status.success(), "{env:?}");
    assert!(
        stdout(&env).ends_with(
            "\nIt reads $OPENROUTER_API_KEY from the daemon's environment. Add another key with `shore provider openrouter auth --add`.\n"
        ),
        "{env:?}"
    );

    let missing = daemon(
        "api_key",
        vec![credential("missing", Some("OPENROUTER_API_KEY"))],
    );
    let (none, frames) = run(&missing, &["provider", "add", "openrouter"], None);
    assert!(none.status.success(), "{none:?}");
    assert!(
        stdout(&none).ends_with(
            "\nAdd its key with `shore provider openrouter auth --add`, or pipe one in with --stdin.\n"
        ),
        "{none:?}"
    );
    assert_eq!(
        sent(&frames),
        [(Some("add_provider"), Some(&json!({ "name": "openrouter" })))]
    );

    let piped = daemon("api_key", Vec::new());
    let (added, piped_frames) = run(
        &piped,
        &["provider", "add", "openrouter", "--stdin"],
        Some("sk-piped\n"),
    );
    assert!(added.status.success(), "{added:?}");
    assert_eq!(
        sent(&piped_frames),
        [
            (Some("add_provider"), Some(&json!({ "name": "openrouter" }))),
            (
                Some("add_credential"),
                Some(&json!({ "provider": "openrouter", "secret": "sk-piped" }))
            ),
        ]
    );
}

#[cfg(target_os = "linux")]
fn on_a_terminal(
    daemon: &StandIn,
    args: &[&str],
    (waits_for, question): (&str, &str),
    keys: &[u8],
) -> Vec<Value> {
    let home = tempfile::tempdir().unwrap();
    let mut command = shore_in(home.path(), &daemon.addr);
    let _args = command.args(args);
    let mut terminal = support::Terminal::run(command);
    let asked = terminal.answer(waits_for, keys);
    assert!(asked.contains(question), "{asked:?}");
    let (status, shown) = terminal.finish();
    assert!(status.success(), "{shown:?}");
    daemon
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] != "hello")
        .collect()
}

#[cfg(target_os = "linux")]
#[test]
fn on_a_terminal_the_key_is_asked_for_by_name_and_typed_in() {
    let named = daemon("api_key", Vec::new());
    let typed = on_a_terminal(
        &named,
        &["provider", "openrouter", "auth", "--add", "work"],
        (
            "(not shown as you type): ",
            "openrouter key work (not shown as you type): ",
        ),
        b"sk-typed\r",
    );
    assert_eq!(
        sent(&typed),
        [
            (
                Some("provider_detail"),
                Some(&json!({ "provider": "openrouter" }))
            ),
            (
                Some("add_credential"),
                Some(&json!({ "provider": "openrouter", "name": "work", "secret": "sk-typed" }))
            ),
        ]
    );

    let fresh = daemon("api_key", Vec::new());
    let first = on_a_terminal(
        &fresh,
        &["provider", "add", "openrouter"],
        (
            "(not shown as you type): ",
            "\r\nopenrouter API key (not shown as you type): ",
        ),
        b"sk-first\r",
    );
    assert_eq!(
        sent(&first),
        [
            (Some("add_provider"), Some(&json!({ "name": "openrouter" }))),
            (
                Some("add_credential"),
                Some(&json!({ "provider": "openrouter", "secret": "sk-first" }))
            ),
        ]
    );
}

#[cfg(target_os = "linux")]
#[test]
fn on_a_terminal_a_removal_goes_ahead_only_on_yes() {
    let agreed = daemon("api_key", Vec::new());
    let removed = on_a_terminal(
        &agreed,
        &["provider", "openrouter", "remove"],
        (
            "[y/N]",
            "Remove provider openrouter, its stored keys and their limits? [y/N]",
        ),
        b"y\n",
    );
    assert_eq!(
        sent(&removed),
        [(
            Some("remove_provider"),
            Some(&json!({ "provider": "openrouter" }))
        )]
    );

    let declined = daemon("api_key", Vec::new());
    let kept = on_a_terminal(
        &declined,
        &["provider", "openrouter", "remove"],
        (
            "[y/N]",
            "Remove provider openrouter, its stored keys and their limits? [y/N]",
        ),
        b"n\n",
    );
    assert_eq!(sent(&kept), []);
}
