#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{StandIn, shore_in};

fn following(env: &[(&str, &str)]) -> (Output, Vec<Value>) {
    let daemon = StandIn::start(&["ada"], None, |_, frame| match frame["type"].as_str() {
        Some("hello") => vec![
            json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
        ],
        Some("follow") => vec![
            json!({ "type": "ping" }),
            json!({
                "type": "new_message", "revision": 1, "character": "ada", "msg_id": "m_9",
                "role": "assistant", "content": "Look at this.",
                "content_blocks": [{ "type": "text", "text": "Look at this." }],
                "timestamp": "2026-11-23T10:00:00Z",
                "images": [{ "path": "sea.png", "caption": "the sea", "data": "cG5nLWJ5dGVz" }],
            }),
            json!({ "type": "shutdown" }),
        ],
        _ => vec![json!({
            "type": "command_output", "name": frame["name"], "rid": frame["rid"],
            "data": {
                "messages": [], "cursor": 0, "next_before": 0, "has_more_before": false,
                "total_turns": 0, "segment": null, "previous_segment": null, "next_segment": null,
            },
        })],
    });
    let home = tempfile::tempdir().unwrap();
    let output = shore_in(home.path(), &daemon.addr)
        .envs(env.iter().copied())
        .args(["log", "--follow"])
        .output()
        .unwrap();
    let asked = daemon
        .frames()
        .iter()
        .filter_map(|frame| frame["type"].as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    (output, asked.into_iter().map(Value::from).collect())
}

#[test]
fn a_followed_reply_draws_its_picture_in_a_terminal_that_can_and_names_it_elsewhere() {
    let (kitty, asked) = following(&[("SHORE_IMAGES", "kitty")]);
    assert!(kitty.status.success(), "{kitty:?}");
    assert_eq!(
        asked,
        [json!("hello"), json!("follow"), json!("command")],
        "the events are followed before the page is fetched, so nothing between the two is lost"
    );
    let drawn = String::from_utf8_lossy(&kitty.stdout);
    assert!(drawn.contains("Look at this."), "{drawn}");
    assert!(
        drawn.contains("\u{1b}_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u{1b}\\"),
        "{drawn:?}"
    );
    assert!(!drawn.contains("[img:"), "{drawn}");

    let (plain, _) = following(&[]);
    assert!(plain.status.success(), "{plain:?}");
    let named = String::from_utf8_lossy(&plain.stdout);
    assert!(named.contains("[img: the sea]"), "{named}");
    assert!(!named.contains("\u{1b}_G"), "{named:?}");
}

fn said(role: &str, content: &str) -> Value {
    json!({
        "type": "new_message", "revision": 1, "msg_id": "m_1", "role": role, "content": content,
        "content_blocks": [{ "type": "text", "text": content }], "timestamp": "2026-11-23T10:00:00Z",
    })
}

fn ended(is_final: bool) -> Value {
    json!({
        "type": "stream_end", "content": "", "finish_reason": if is_final { "end_turn" } else { "tool_use" },
        "is_final": is_final,
        "metadata": { "model": "opus", "tokens": { "input": 1, "output": 2, "cache_read": 0, "cache_write": 0 }, "timing": { "total_ms": 0, "ttft_ms": 0 } },
    })
}

fn compacted(index: u64, delta: Value) -> Value {
    json!({
        "type": "history", "messages": [], "delta": delta,
        "previous_segment": {
            "index": index, "first_message_at": null, "last_message_at": null, "compacted_at": "2026-11-23T10:00:00Z",
            "turn_count": 4, "excluded": false, "label": null, "note": null, "memory_before": null, "memory_after": null,
        },
    })
}

fn events() -> Vec<Value> {
    vec![
        said("user", "From you."),
        said("system", "Quiet hours."),
        json!({ "type": "stream_start" }),
        json!({ "type": "phase", "phase": "thinking" }),
        json!({ "type": "stream_chunk", "content_type": "thinking", "text": "pondering" }),
        json!({ "type": "stream_chunk", "text": "Streamed words." }),
        said("assistant", "The reply, whole."),
        json!({ "type": "tool_call", "tool_id": "t1", "tool_name": "read", "input": { "path": "lamp.log" } }),
        json!({ "type": "tool_result", "tool_id": "t1", "tool_name": "read", "output": "lit" }),
        ended(false),
        said("assistant", "Between rounds."),
        json!({ "type": "stream_chunk", "text": "scout notes", "subagent": "scout" }),
        ended(true),
        said("assistant", "After the reply."),
        json!({ "type": "stream_start", "subagent": "scout" }),
        said("assistant", "A wake note."),
        compacted(3, Value::Null),
        compacted(5, json!({ "base_revision": 1, "after": null })),
        compacted(4, Value::Null),
        json!({ "type": "shutdown" }),
    ]
}

fn followed_with(args: &[&str]) -> String {
    let daemon = StandIn::start(&["ada"], None, |_, frame| match frame["type"].as_str() {
        Some("hello") => vec![
            json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
        ],
        Some("follow") => events(),
        _ => vec![json!({
            "type": "command_output", "name": frame["name"], "rid": frame["rid"],
            "data": {
                "messages": [], "cursor": 0, "next_before": 0, "has_more_before": false,
                "total_turns": 0, "segment": null, "next_segment": null,
                "previous_segment": {
                    "index": 3, "first_message_at": null, "last_message_at": null, "compacted_at": "2026-11-23T09:00:00Z",
                    "turn_count": 4, "excluded": false, "label": null, "note": null, "memory_before": null, "memory_after": null,
                },
            },
        })],
    });
    let home = tempfile::tempdir().unwrap();
    let output = shore_in(home.path(), &daemon.addr)
        .args(["log", "--follow"])
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let shown = String::from_utf8_lossy(&output.stdout).into_owned();
    let (_page, followed) = shown
        .split_once("(no messages in the current context yet)\n\n")
        .unwrap_or_default();
    followed.to_owned()
}

#[test]
fn following_shows_the_reply_as_it_streams_and_messages_only_once_it_is_done() {
    let shown = followed_with(&["--tools"]);
    let started = shown
        .lines()
        .zip(shown.lines().skip(1))
        .find(|(_, line)| *line == "(thinking...) Streamed words.")
        .map(|(before, _)| before)
        .unwrap_or_else(|| panic!("{shown}"));
    assert!(
        started.starts_with("ada [") && started.ends_with("]:"),
        "{shown}"
    );
    for part in [
        "you [10:00]:\nFrom you.\n",
        "system [10:00]:\nQuiet hours.\n",
        " \u{2502} \u{2192} read \u{b7} lamp.log\n \u{2502}   path: lamp.log\n \u{2502}\n \u{2502} \u{2713} result\n \u{2502}   lit\n",
        "[opus | in:1 out:2 cache_r:0 cache_w:0",
        "ada [10:00]:\nAfter the reply.\n",
        "ada [10:00]:\nA wake note.\n",
        "--- earlier messages are now segment 4 \u{b7} new context starts here ---\n",
    ] {
        assert!(shown.contains(part), "{part:?} in {shown}");
    }
    for left_out in [
        "pondering",
        "The reply, whole.",
        "Between rounds.",
        "scout notes",
        "segment 3",
        "segment 5",
    ] {
        assert!(!shown.contains(left_out), "{left_out:?} in {shown}");
    }
}

#[test]
fn following_one_role_shows_only_its_messages_and_only_the_characters_role_shows_the_stream() {
    let yours = followed_with(&["--tools", "--role", "user"]);
    assert_eq!(
        yours,
        "you [10:00]:\nFrom you.\n\n--- earlier messages are now segment 4 \u{b7} new context starts here ---\n\n"
    );
    let theirs = followed_with(&["--role", "assistant"]);
    assert!(theirs.contains("After the reply."), "{theirs}");
    assert!(theirs.contains("Streamed words."), "{theirs}");
    assert!(!theirs.contains("From you."), "{theirs}");
    assert!(!theirs.contains("Quiet hours."), "{theirs}");
    let system = followed_with(&["--role", "system"]);
    assert_eq!(
        system,
        "system [10:00]:\nQuiet hours.\n\n--- earlier messages are now segment 4 \u{b7} new context starts here ---\n\n"
    );
}
