#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{asked, printed, sent};

fn lines(output: &Output) -> Vec<String> {
    assert!(output.status.success(), "{output:?}");
    printed(output)
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect()
}

#[test]
fn editing_a_message_names_it_as_it_was_asked_for() {
    let (output, frames) = asked(
        json!({ "ref": "m_42", "edited": true }),
        &["msg", "edit", "last", "two", "words"],
    );
    assert_eq!(lines(&output), ["Edited message last"]);
    assert_eq!(
        sent(&frames),
        [(
            Some("edit"),
            Some(&json!({ "ref": "last", "content": "two words" }))
        )]
    );
}

#[test]
fn deleting_messages_names_the_one_or_counts_the_many() {
    let (one, frames) = asked(json!({ "deleted": ["m_42"] }), &["msg", "delete", "last"]);
    assert_eq!(lines(&one), ["Deleted message last"]);
    assert_eq!(
        sent(&frames),
        [(Some("delete"), Some(&json!({ "refs": ["last"] })))]
    );
    let (many, _many_frames) = asked(
        json!({ "deleted": ["m_41", "m_42"] }),
        &["msg", "delete", "-1", "-2"],
    );
    assert_eq!(lines(&many), ["Deleted 2 messages: -1, -2"]);
}

fn selected(content: &str) -> Value {
    json!({ "ref": "m_42", "alt_index": 1, "position": 2, "alt_count": 3, "content": content })
}

#[test]
fn choosing_an_alternate_says_which_and_previews_its_first_line() {
    let (output, frames) = asked(
        selected("\n   \n  The lamp is lit.  \nMore."),
        &["msg", "alt", "2"],
    );
    assert_eq!(
        lines(&output),
        ["Selected alternate 2/3 for last", "The lamp is lit."]
    );
    assert_eq!(
        sent(&frames),
        [(Some("alt"), Some(&json!({ "position": 2 })))]
    );
    let long = "word ".repeat(40);
    let (cut, _cut_frames) = asked(selected(&long), &["msg", "alt", "2"]);
    assert_eq!(
        lines(&cut).get(1),
        Some(&format!("{} \u{2026}", ["word"; 32].join(" ")))
    );
    let (blank, _blank_frames) = asked(selected(" \n "), &["msg", "alt", "2"]);
    assert_eq!(lines(&blank), ["Selected alternate 2/3 for last"]);
}

fn alternative(position: u64, active: bool, content: &str) -> Value {
    json!({ "index": position, "position": position, "active": active, "content": content, "images": [], "timestamp": "2026-11-20T09:00:00Z" })
}

#[test]
fn the_alternates_are_listed_with_the_chosen_one_marked_and_long_ones_cut_short() {
    let long = "word ".repeat(200);
    let (output, frames) = asked(
        json!({
            "ref": "m_42", "alt_index": 0, "position": 1, "alt_count": 2,
            "alternatives": [alternative(1, true, "The lamp\n  is lit."), alternative(2, false, &long)],
        }),
        &["msg", "alt"],
    );
    let shown = lines(&output);
    let [heading, chosen, other] = shown.as_slice() else {
        panic!("{shown:?}")
    };
    assert!(
        heading.starts_with("\u{2500}\u{2500} Alternates (last) \u{2500}"),
        "{heading}"
    );
    assert_eq!(chosen, "* 1/2 The lamp is lit.");
    assert!(
        other.starts_with("2/2 word word word") && other.ends_with("word..."),
        "{other}"
    );
    assert!(other.len() < long.len(), "{other}");
    assert_eq!(
        sent(&frames),
        [(Some("list_alternatives"), Some(&json!({})))]
    );
    let (none, _none_frames) = asked(
        json!({ "ref": "m_42", "alt_index": null, "position": null, "alt_count": 0, "alternatives": [] }),
        &["msg", "alt"],
    );
    assert_eq!(lines(&none), ["No alternate responses for last."]);
}

#[test]
fn a_system_instruction_says_it_was_injected() {
    let (output, frames) = asked(
        json!({ "injected": true }),
        &["msg", "send", "--system", "be", "brief"],
    );
    assert_eq!(lines(&output), ["System instruction injected."]);
    assert_eq!(
        sent(&frames),
        [(Some("inject_system"), Some(&json!({ "text": "be brief" })))]
    );
}
