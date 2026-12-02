#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{asked, asked_in, sent};

const DRAWN: &[(&str, &str)] = &[("FORCE_COLOR", "1"), ("NO_COLOR", "1")];

fn message(id: &str, role: &str, at: &str, content: &str, blocks: &Value) -> Value {
    json!({ "msg_id": id, "role": role, "content": content, "content_blocks": blocks, "timestamp": at })
}

fn conversation() -> Vec<Value> {
    let pictured = json!({
        "msg_id": "m_6", "role": "assistant", "content": "", "content_blocks": [], "timestamp": "2026-11-24T10:01:00Z",
        "images": [{ "path": "/pics/lamp.png", "caption": "" }, { "path": "sea.png", "caption": "the sea" }],
    });
    let musing = json!({
        "msg_id": "m_8", "role": "assistant", "content": "", "timestamp": "2026-11-24T10:03:00Z",
        "content_blocks": [{ "type": "thinking", "thinking": "only thoughts" }], "images": [],
    });
    vec![
        message(
            "m_1",
            "user",
            "2026-11-23T09:58:00Z",
            "Is the lamp lit?",
            &json!([{ "type": "text", "text": "Is the lamp lit?" }]),
        ),
        message(
            "m_2",
            "assistant",
            "2026-11-23T09:59:00Z",
            "",
            &json!([
                { "type": "text", "text": "" },
                { "type": "thinking", "thinking": "" },
                { "type": "thinking", "thinking": "Check the\nlog first." },
                { "type": "tool_use", "id": "t1", "name": "read", "input": { "path": "lamp.log" } },
            ]),
        ),
        message(
            "m_3",
            "user",
            "2026-11-23T09:59:30Z",
            "",
            &json!([{ "type": "tool_result", "tool_use_id": "t1", "content": "lit at dusk" }]),
        ),
        message(
            "m_4",
            "assistant",
            "2026-11-24T10:00:00Z",
            "It is lit.",
            &json!([
                { "type": "thinking", "thinking": "Lamp first." },
                { "type": "text", "text": "It is lit." },
                { "type": "tool_use", "id": "t2", "name": "note", "input": {} },
            ]),
        ),
        message(
            "m_5",
            "user",
            "2026-11-24T10:00:30Z",
            "Never mind the note.",
            &json!([
                { "type": "tool_result", "tool_use_id": "t2", "content": "no such note", "is_error": true },
                { "type": "text", "text": "Never mind the note." },
            ]),
        ),
        pictured,
        message(
            "m_7",
            "system",
            "2026-11-24T10:02:00Z",
            "Quiet hours begin.",
            &json!([]),
        ),
        musing,
    ]
}

fn page(messages: Vec<Value>, more_before: bool) -> Value {
    json!({
        "messages": messages, "cursor": 0, "next_before": 0, "has_more_before": more_before, "total_turns": 30,
        "segment": null, "previous_segment": null, "next_segment": null,
    })
}

fn stdout_of(output: &Output) -> String {
    assert!(output.status.success(), "{output:?}");
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn rule(head: &str) -> String {
    format!(
        "{head}{}",
        "\u{2500}".repeat(80_usize.saturating_sub(head.chars().count()))
    )
}

#[test]
fn the_plain_log_prints_each_message_under_its_speaker_with_reasoning_and_tools_when_asked() {
    let (output, frames) = asked(
        page(conversation(), false),
        &["log", "--reasoning", "--tools"],
    );
    assert_eq!(
        stdout_of(&output),
        [
            "--- current context \u{b7} 30 turns \u{b7} since Nov 23 09:58 ---",
            "",
            "you [09:58]:",
            "Is the lamp lit?",
            "",
            "ada [09:59]:",
            "[thinking] Check the\nlog first.",
            "[tool: read]",
            "  path: lamp.log",
            "",
            "you [09:59]:",
            "[result]",
            "  lit at dusk",
            "",
            "ada [10:00]:",
            "[thinking] Lamp first.",
            "It is lit.",
            "[tool: note]",
            "",
            "you [10:00]:",
            "[error]",
            "  no such note",
            "Never mind the note.",
            "",
            "ada [10:01]:",
            "",
            "system [10:02]:",
            "Quiet hours begin.",
            "",
            "ada [10:03]:",
            "[thinking] only thoughts",
            "",
            "",
        ]
        .join("\n")
    );
    assert_eq!(
        sent(&frames),
        [(Some("log"), Some(&json!({ "turns": 64 })))]
    );
}

#[test]
fn the_plain_log_leaves_out_reasoning_and_tools_and_the_messages_made_only_of_them() {
    let (output, _frames) = asked(page(conversation(), false), &["log"]);
    assert_eq!(
        stdout_of(&output),
        [
            "--- current context \u{b7} 30 turns \u{b7} since Nov 23 09:58 ---",
            "",
            "you [09:58]:",
            "Is the lamp lit?",
            "",
            "ada [10:00]:",
            "It is lit.",
            "",
            "you [10:00]:",
            "Never mind the note.",
            "",
            "ada [10:01]:",
            "",
            "system [10:02]:",
            "Quiet hours begin.",
            "",
            "",
        ]
        .join("\n")
    );
}

#[test]
fn the_drawn_log_rules_off_each_speaker_and_runs_reasoning_and_tools_down_a_channel() {
    let (output, _frames) = asked_in(
        DRAWN,
        page(conversation(), false),
        &["log", "--reasoning", "--tools"],
    );
    assert_eq!(
        stdout_of(&output),
        [
            rule("\u{2500}\u{2500} current context \u{b7} 30 turns \u{b7} since Nov 23 09:58 "),
            String::new(),
            rule("\u{2500}\u{2500} You \u{b7} 09:58 "),
            "Is the lamp lit?".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} 09:59 "),
            " \u{2502} \u{25cc} Thinking".to_owned(),
            " \u{2502}   Check the".to_owned(),
            " \u{2502}   log first.".to_owned(),
            " \u{2502}".to_owned(),
            " \u{2502} \u{2192} read \u{b7} lamp.log".to_owned(),
            " \u{2502}   path: lamp.log".to_owned(),
            String::new(),
            " \u{2502} \u{2713} result".to_owned(),
            " \u{2502}   lit at dusk".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} Nov 24 \u{b7} 10:00 "),
            " \u{2502} \u{25cc} Thinking".to_owned(),
            " \u{2502}   Lamp first.".to_owned(),
            String::new(),
            "It is lit.".to_owned(),
            String::new(),
            " \u{2502} \u{2192} note".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} You \u{b7} 10:00 "),
            " \u{2502} \u{2717} error".to_owned(),
            " \u{2502}   no such note".to_owned(),
            String::new(),
            "Never mind the note.".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} 10:01 "),
            "  \u{1f4ce} lamp.png".to_owned(),
            "  \u{1f4ce} the sea".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} system \u{b7} 10:02 "),
            "Quiet hours begin.".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} 10:03 "),
            " \u{2502} \u{25cc} Thinking".to_owned(),
            " \u{2502}   only thoughts".to_owned(),
            String::new(),
            String::new(),
        ]
        .join("\n")
    );
}

#[test]
fn the_drawn_log_without_reasoning_or_tools_shows_only_what_was_said() {
    let (output, _frames) = asked_in(DRAWN, page(conversation(), false), &["log"]);
    assert_eq!(
        stdout_of(&output),
        [
            rule("\u{2500}\u{2500} current context \u{b7} 30 turns \u{b7} since Nov 23 09:58 "),
            String::new(),
            rule("\u{2500}\u{2500} You \u{b7} 09:58 "),
            "Is the lamp lit?".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} Nov 24 \u{b7} 10:00 "),
            "It is lit.".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} You \u{b7} 10:00 "),
            "Never mind the note.".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} ada \u{b7} 10:01 "),
            "  \u{1f4ce} lamp.png".to_owned(),
            "  \u{1f4ce} the sea".to_owned(),
            String::new(),
            rule("\u{2500}\u{2500} system \u{b7} 10:02 "),
            "Quiet hours begin.".to_owned(),
            String::new(),
            String::new(),
        ]
        .join("\n")
    );
}

#[test]
fn a_log_cut_short_counts_the_turns_it_shows_and_drops_the_since() {
    let (output, _frames) = asked(page(conversation(), true), &["log"]);
    let shown = stdout_of(&output);
    assert!(
        shown.starts_with("--- current context \u{b7} 30 turns \u{b7} last 2 turns shown ---\n"),
        "{shown}"
    );
}

#[test]
fn one_message_is_shown_drawn_or_plain_or_as_its_words_alone() {
    let reply = message(
        "m_4",
        "assistant",
        "2026-11-24T10:00:00Z",
        "It is lit.\n\nThen dark.",
        &json!([
            { "type": "thinking", "thinking": "Lamp first." },
            { "type": "text", "text": "It is lit." },
            { "type": "text", "text": "" },
            { "type": "text", "text": "Then dark." },
        ]),
    );
    let (drawn, frames) = asked_in(DRAWN, reply.clone(), &["log", "-1"]);
    assert_eq!(
        stdout_of(&drawn),
        [
            rule("\u{2500}\u{2500} ada \u{b7} 10:00 "),
            "It is lit.".to_owned(),
            "Then dark.".to_owned(),
            String::new(),
            String::new(),
        ]
        .join("\n")
    );
    assert_eq!(
        sent(&frames),
        [(Some("get"), Some(&json!({ "ref": "-1" })))]
    );

    let (plain, plain_frames) = asked(reply.clone(), &["log", "-1", "--role", "assistant"]);
    assert_eq!(
        stdout_of(&plain),
        "ada [10:00]:\nIt is lit.\nThen dark.\n\n"
    );
    assert_eq!(
        sent(&plain_frames),
        [(
            Some("get"),
            Some(&json!({ "ref": "-1", "role": "assistant" }))
        )]
    );

    let (words, _words_frames) = asked(reply, &["log", "-1", "--content"]);
    assert_eq!(stdout_of(&words), "It is lit.\nThen dark.\n");
}

#[test]
fn the_words_alone_of_a_message_without_blocks_are_its_content_and_nothing_when_it_has_none() {
    let said = |content: &str| {
        let (output, _frames) = asked(
            message("m_7", "system", "2026-11-24T10:02:00Z", content, &json!([])),
            &["log", "m_7", "--content"],
        );
        stdout_of(&output)
    };
    assert_eq!(said("Quiet hours begin."), "Quiet hours begin.\n");
    assert_eq!(said(""), "");
}

fn segment(index: u64, label: Option<&str>, first: &str, last: &str) -> Value {
    json!({
        "index": index, "first_message_at": first, "last_message_at": last, "compacted_at": "2019-11-04T00:00:00Z",
        "turn_count": 30, "excluded": true, "label": label, "note": null, "memory_before": null, "memory_after": null,
    })
}

#[test]
fn a_drawn_segment_is_framed_by_where_it_sits_among_the_others() {
    let (output, _frames) = asked_in(
        DRAWN,
        json!({
            "messages": [], "cursor": 0, "next_before": 0, "has_more_before": false, "total_turns": 30,
            "segment": segment(3, Some("storm"), "2019-11-01T08:00:00Z", "2019-11-03T09:00:00Z"),
            "previous_segment": segment(2, None, "2019-10-01T08:00:00Z", "2019-10-01T09:00:00Z"),
            "next_segment": segment(4, Some("calm"), "2019-11-05T08:00:00Z", "2019-11-05T09:00:00Z"),
        }),
        &["log", "--segment", "3"],
    );
    assert_eq!(
        stdout_of(&output),
        [
            rule("\u{2500}\u{2500} segment 3 \"storm\" \u{b7} Nov 1 2019 \u{2013} Nov 3 2019 \u{b7} 30 turns \u{b7} excluded from search "),
            "before this: segment 2 \u{b7} shore log --segment 2".to_owned(),
            String::new(),
            "(no messages in this segment)".to_owned(),
            String::new(),
            "after this: segment 4 \"calm\" \u{b7} shore log --segment 4".to_owned(),
            String::new(),
        ]
        .join("\n")
    );
}

#[test]
fn an_empty_current_context_says_so_and_names_the_segment_before_it_with_its_day() {
    let (output, _frames) = asked(
        json!({
            "messages": [], "cursor": 0, "next_before": 0, "has_more_before": false, "total_turns": 0,
            "segment": null, "next_segment": null,
            "previous_segment": segment(2, None, "2019-10-01T08:00:00Z", "2019-10-01T09:00:00Z"),
        }),
        &["log"],
    );
    assert_eq!(
        stdout_of(&output),
        [
            "--- current context \u{b7} 0 turns ---",
            "--- before this: segment 2 \u{b7} Oct 1 2019 \u{b7} 30 turns \u{b7} shore log --segment 2 ---",
            "",
            "(no messages in the current context yet)",
            "",
            "",
        ]
        .join("\n")
    );
}
