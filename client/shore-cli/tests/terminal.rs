#![cfg(test)]
#![cfg(target_os = "linux")]

mod support;

use std::io::Write;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

use support::{StandIn, shore_in};

fn in_a_terminal(shore: &Command, typed: &str) -> Output {
    let line = std::iter::once(shore.get_program())
        .chain(shore.get_args())
        .map(|part| format!("'{}'", part.to_string_lossy()))
        .collect::<Vec<_>>()
        .join(" ");
    let mut script = Command::new("script");
    let _cleared = script.env_clear();
    for (key, set) in shore.get_envs() {
        if let Some(value) = set {
            let _set = script.env(key, value);
        }
    }
    let mut child = script
        .args(["-qec", &line, "/dev/null"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(typed.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn daemon(answer: fn(&Value) -> Value) -> StandIn {
    StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": answer(frame) }),
        ]
    })
}

fn asked_for(daemon: &StandIn) -> Vec<(Value, Value)> {
    daemon
        .frames()
        .iter()
        .filter(|frame| frame["type"] == "command")
        .map(|frame| (frame["name"].clone(), frame["args"].clone()))
        .collect()
}

fn shown(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n")
}

#[test]
fn editing_a_message_in_a_terminal_opens_its_text_in_the_editor_and_sends_what_was_saved() {
    let daemon = daemon(|frame| match frame["name"].as_str() {
        Some("get") => json!({
            "msg_id": "m_9", "role": "assistant", "content": "the summary", "timestamp": "2026-11-23T10:00:00Z",
            "content_blocks": [{ "type": "text", "text": "the old line" }],
        }),
        _ => json!({ "ref": "m_9", "edited": true }),
    });
    let home = tempfile::tempdir().unwrap();
    let mut shore = shore_in(home.path(), &daemon.addr);
    let _editor = shore
        .env("NO_COLOR", "1")
        .env("EDITOR", "sed -i s/old/new/")
        .args(["msg", "edit", "-1"]);
    let output = in_a_terminal(&shore, "");
    assert!(output.status.success(), "{output:?}");
    assert!(shown(&output).contains("Edited message -1"), "{output:?}");
    assert_eq!(
        asked_for(&daemon),
        [
            (json!("get"), json!({ "ref": "-1" })),
            (
                json!("edit"),
                json!({ "ref": "m_9", "content": "the new line" })
            ),
        ]
    );
}

#[test]
fn deleting_a_character_in_a_terminal_goes_ahead_only_when_its_name_is_typed() {
    let daemon =
        daemon(|_| json!({ "character": "ada", "deleted": true, "removed": [], "archive": null }));
    let home = tempfile::tempdir().unwrap();
    let mut shore = shore_in(home.path(), &daemon.addr);
    let _deleting = shore
        .env("NO_COLOR", "1")
        .args(["character", "delete", "ada"]);

    let mistyped = in_a_terminal(&shore, "adda\n");
    assert!(mistyped.status.success(), "{mistyped:?}");
    assert!(shown(&mistyped).contains("Left ada alone."), "{mistyped:?}");
    assert_eq!(asked_for(&daemon), []);

    let typed = in_a_terminal(&shore, "ada\n");
    assert!(typed.status.success(), "{typed:?}");
    assert!(
        shown(&typed).contains("Deleted character: ada"),
        "{typed:?}"
    );
    assert_eq!(
        asked_for(&daemon),
        [(
            json!("delete_character"),
            json!({ "character": "ada", "confirm": "ada" })
        )]
    );
}
