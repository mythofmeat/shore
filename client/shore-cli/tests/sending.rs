#![cfg(test)]

mod support;

use std::io::Write;
use std::process::{Output, Stdio};

use serde_json::{Value, json};

use support::{StandIn, printed, shore_in};

fn ended() -> Value {
    json!({
        "type": "stream_end", "content": "", "finish_reason": "end_turn",
        "metadata": { "model": "opus", "tokens": { "input": 1, "output": 2, "cache_read": 0, "cache_write": 0 }, "timing": { "total_ms": 0, "ttft_ms": 0 } },
    })
}

fn piped(input: &str, args: &[&str], replies: fn(&Value) -> Vec<Value>) -> (Output, Vec<Value>) {
    let daemon = StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        replies(frame)
    });
    let home = tempfile::tempdir().unwrap();
    let mut child = shore_in(home.path(), &daemon.addr)
        .env("EDITOR", "true")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let frames = daemon
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] != "hello")
        .collect();
    (output, frames)
}

fn kinds(frames: &[Value]) -> Vec<(Value, Value)> {
    frames
        .iter()
        .map(|frame| {
            (
                frame["type"].clone(),
                frame
                    .get("text")
                    .or_else(|| frame.get("args"))
                    .cloned()
                    .unwrap_or(Value::Null),
            )
        })
        .collect()
}

#[test]
fn a_message_piped_in_is_sent_and_the_reply_streams_back() {
    let (output, frames) = piped("  the lamp is out \n", &["msg", "send"], |_| {
        vec![
            json!({ "type": "stream_start" }),
            json!({ "type": "stream_chunk", "text": "Lighting it now." }),
            ended(),
        ]
    });
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        kinds(&frames),
        [(json!("message"), json!("the lamp is out"))]
    );
    assert!(
        printed(&output).starts_with("Lighting it now.\n[opus | in:1 out:2"),
        "{output:?}"
    );
}

#[test]
fn a_subagent_s_work_in_a_reply_is_bracketed_by_its_name() {
    let (output, _frames) = piped("", &["msg", "send", "find", "the", "map"], |_| {
        vec![
            json!({ "type": "stream_start" }),
            json!({ "type": "stream_chunk", "text": "Let me ask." }),
            json!({ "type": "stream_chunk", "text": "looking", "subagent": "scout" }),
            json!({ "type": "stream_chunk", "text": "Found it.\n" }),
            ended(),
        ]
    });
    assert!(output.status.success(), "{output:?}");
    let shown = printed(&output);
    let begun = shown
        .find(" \u{2502} \u{bb} scout (subagent)\n")
        .unwrap_or_else(|| panic!("{shown}"));
    let done = shown
        .find(" \u{2502} \u{bb} scout done\n")
        .unwrap_or_else(|| panic!("{shown}"));
    let after = shown.find("Found it.").unwrap_or_else(|| panic!("{shown}"));
    assert!(
        shown.find("Let me ask.") < Some(begun) && begun < done && done < after,
        "{shown}"
    );
}

#[test]
fn a_replacement_piped_into_msg_edit_is_sent_as_the_new_text() {
    let (output, frames) = piped("new words\n", &["msg", "edit", "-1"], |frame| {
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": { "ref": "m_9", "edited": true } }),
        ]
    });
    assert!(output.status.success(), "{output:?}");
    assert_eq!(printed(&output), "Edited message -1");
    assert_eq!(
        kinds(&frames),
        [(
            json!("command"),
            json!({ "ref": "-1", "content": "new words" })
        )]
    );
}
