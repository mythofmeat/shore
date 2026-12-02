#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::json;

use support::{asked, printed, sent};

fn lines(output: &Output) -> Vec<String> {
    assert!(output.status.success(), "{output:?}");
    printed(output)
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect()
}

#[test]
fn starting_a_wake_by_hand_says_so_and_passes_on_the_daemons_warning() {
    let (started, frames) = asked(
        json!({ "status": "queued", "character": "ada" }),
        &["debug", "wake_now"],
    );
    assert_eq!(lines(&started), ["Started a wake for ada."]);
    assert_eq!(sent(&frames), [(Some("wake_now"), Some(&json!({})))]);

    let (warned, _warned_frames) = asked(
        json!({ "status": "queued", "character": "ada", "warning": "ada is dormant, so the wake waits." }),
        &["debug", "wake_now"],
    );
    assert_eq!(
        lines(&warned),
        [
            "Started a wake for ada.",
            "ada is dormant, so the wake waits."
        ]
    );
}

#[test]
fn making_a_character_dormant_or_active_says_which_it_now_is() {
    let (dormant, dormant_frames) = asked(
        json!({ "status": "dormant", "character": "ada" }),
        &["debug", "set_dormant"],
    );
    assert_eq!(lines(&dormant), ["ada is now dormant."]);
    assert_eq!(
        sent(&dormant_frames),
        [(Some("set_dormant"), Some(&json!({})))]
    );

    let (active, active_frames) = asked(
        json!({ "status": "active", "character": "ada" }),
        &["debug", "set_active"],
    );
    assert_eq!(lines(&active), ["ada is now active."]);
    assert_eq!(
        sent(&active_frames),
        [(Some("set_active"), Some(&json!({})))]
    );
}

#[test]
fn activating_a_session_shows_the_keepalive_and_the_state_of_its_triggers() {
    let (first, _first_frames) = asked(
        json!({
            "character": "ada", "registered": true, "triggers": "Active",
            "keepalive": { "status": "resumed", "interval_secs": 270, "next_ping_at": "2026-11-12T00:04:00Z", "seconds_until_ping": 240 },
        }),
        &["debug", "session_activate"],
    );
    assert_eq!(
        lines(&first),
        [
            "Activated ada.",
            "Keepalive: already warm; next ping in 4m",
            "Triggers: active"
        ]
    );

    let (again, _again_frames) = asked(
        json!({
            "character": "ada", "registered": false, "triggers": "Dormant",
            "keepalive": { "status": "off" },
        }),
        &["debug", "session_activate"],
    );
    assert_eq!(
        lines(&again),
        [
            "ada was already active.",
            "Keepalive: off \u{2014} this character's model sets cache_keepalive = off",
            "Triggers: dormant"
        ]
    );

    let (unregistered, _unregistered_frames) = asked(
        json!({ "character": "ada", "registered": false, "triggers": null, "keepalive": { "status": "off" } }),
        &["debug", "session_activate"],
    );
    assert_eq!(
        lines(&unregistered).last().map(String::as_str),
        Some("Triggers: no state (registration failed)")
    );
}

#[test]
fn the_thread_list_marks_home_and_says_where_a_wake_runs() {
    let thread = |id: &str, compaction: bool| {
        json!({
            "id": id, "created_at": "2026-11-12T00:00:00Z", "compaction": compaction, "home": id == "main",
            "current": id == "main", "turns": 2,
        })
    };
    let (output, _frames) = asked(
        json!({
            "character": "ada", "threads": [thread("main", true), thread("side", false)],
            "home": "main", "current": "main",
        }),
        &["thread"],
    );
    assert_eq!(
        lines(&output).get(1..),
        Some(
            &[
                "* main home \u{00b7} 2 turns \u{00b7} compacts at limits".to_owned(),
                "side 2 turns \u{00b7} compacts when full".to_owned(),
                "a wake runs in home, unless its trigger names another thread".to_owned(),
            ][..]
        )
    );
}

#[test]
fn the_thread_list_marks_a_thread_on_hold_and_says_how_it_comes_back() {
    let (output, _frames) = asked(
        json!({
            "character": "ada",
            "threads": [
                {"id": "main", "created_at": "2026-11-21T00:00:00Z", "compaction": true, "home": true, "current": true, "turns": 2},
                {"id": "tale", "created_at": "2026-11-21T00:00:00Z", "compaction": false, "home": false, "current": false, "turns": 3, "on_hold": true},
            ],
            "home": "main", "current": "main",
        }),
        &["thread"],
    );
    assert_eq!(
        lines(&output).get(1..),
        Some(
            &[
                "* main home \u{00b7} 2 turns \u{00b7} compacts at limits".to_owned(),
                "tale 3 turns \u{00b7} compacts when full \u{00b7} on hold".to_owned(),
                "a wake runs in home, unless its trigger names another thread".to_owned(),
                "the character doesn't see a thread on hold; writing in it, or `shore thread resume`, brings it back"
                    .to_owned(),
            ][..]
        )
    );
}

#[test]
fn the_thread_list_marks_an_archived_thread_and_says_how_it_comes_back() {
    let (output, _frames) = asked(
        json!({
            "character": "ada",
            "threads": [
                {"id": "main", "created_at": "2026-11-21T00:00:00Z", "compaction": true, "home": true, "current": true, "turns": 2},
                {"id": "tale", "created_at": "2026-11-21T00:00:00Z", "compaction": false, "home": false, "current": false, "turns": 0, "last_active": "2026-11-26T10:00:00Z", "archived": "2026-11-27T10:00:00Z"},
            ],
            "home": "main", "current": "main",
        }),
        &["thread"],
    );
    assert_eq!(
        lines(&output).get(1..),
        Some(
            &[
                "* main home \u{00b7} 2 turns \u{00b7} compacts at limits".to_owned(),
                "tale 0 turns \u{00b7} compacts when full \u{00b7} archived".to_owned(),
                "a wake runs in home, unless its trigger names another thread".to_owned(),
                "an archived thread can be read but not written in; `shore thread unarchive` brings it back"
                    .to_owned(),
            ][..]
        )
    );
}

#[test]
fn a_thread_with_no_messages_anywhere_is_empty_and_one_compacted_down_to_nothing_has_no_turns() {
    let (output, _frames) = asked(
        json!({
            "character": "ada",
            "threads": [
                {"id": "main", "created_at": "2026-11-21T00:00:00Z", "compaction": true, "home": true, "current": true, "turns": 1, "last_active": "2026-11-26T10:00:00Z"},
                {"id": "fresh", "created_at": "2026-11-21T00:00:00Z", "compaction": false, "home": false, "current": false, "turns": 0},
                {"id": "kept", "created_at": "2026-11-21T00:00:00Z", "compaction": true, "home": false, "current": false, "turns": 0, "last_active": "2026-11-26T10:00:00Z"},
            ],
            "home": "main", "current": "main",
        }),
        &["thread"],
    );
    assert_eq!(
        lines(&output).get(1..4),
        Some(
            &[
                "* main home \u{00b7} 1 turn \u{00b7} compacts at limits".to_owned(),
                "fresh empty \u{00b7} compacts when full".to_owned(),
                "kept 0 turns \u{00b7} compacts at limits".to_owned(),
            ][..]
        )
    );
}

#[test]
fn the_thread_list_counts_each_threads_prompt_files_and_says_what_a_lock_keeps() {
    let thread = |id: &str, pins: &[&str], locked: bool| {
        json!({
            "id": id, "created_at": "2026-11-21T00:00:00Z", "compaction": id == "main", "home": id == "main",
            "current": id == "main", "turns": 2, "pins": pins, "locked": locked,
        })
    };
    let (output, _frames) = asked(
        json!({
            "character": "ada",
            "threads": [thread("main", &[], false), thread("tale", &["notes.md", "!date"], true), thread("lamp", &["!date"], false)],
            "home": "main", "current": "main",
        }),
        &["thread"],
    );
    assert_eq!(
        lines(&output).get(1..),
        Some(
            &[
                "* main home \u{00b7} 2 turns \u{00b7} compacts at limits".to_owned(),
                "tale 2 turns \u{00b7} compacts when full \u{00b7} 2 prompt files \u{00b7} locked"
                    .to_owned(),
                "lamp 2 turns \u{00b7} compacts when full \u{00b7} 1 prompt file".to_owned(),
                "a wake runs in home, unless its trigger names another thread".to_owned(),
                "a locked thread's label, purpose and prompt files change only when you change them"
                    .to_owned(),
            ][..]
        )
    );
}

#[test]
fn a_thread_given_its_own_model_says_so_and_a_character_switch_under_it_says_the_thread_keeps_its_own()
 {
    let (own, frames) = asked(
        json!({
            "character": "ada", "home": "main", "current": "story",
            "threads": [{ "id": "story", "created_at": "2026-11-21T00:00:00Z", "compaction": false, "home": false, "current": true, "chat_model": "anthropic:haiku" }],
        }),
        &["-t", "story", "model", "use", "haiku"],
    );
    assert_eq!(
        lines(&own),
        ["Thread story now has its own model: anthropic:haiku"]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("thread_model"),
            Some(&json!({ "name": "story", "model": "haiku" }))
        )]
    );
    let (shadowed, _frames) = asked(
        json!({
            "target": "character", "active": "anthropic:opus", "qualified_name": "anthropic:opus", "provider": "anthropic",
            "model_id": "opus", "changed": true, "shadowed_by_thread": "story",
        }),
        &["model", "use", "opus"],
    );
    let said = lines(&shadowed);
    assert_eq!(
        said.last().map(String::as_str),
        Some("this thread (story) has its own model, so it keeps using that"),
        "{said:?}"
    );
}

#[test]
fn a_keepalive_ping_says_whether_it_read_the_cache_and_where_it_was_sent_from() {
    let (output, frames) = asked(
        json!({
            "status": "warm", "character": "ada", "source": "cached_last_request", "input_tokens": 12,
            "cache_read_tokens": 5000, "cache_creation_tokens": 0, "note": "the next ping is in 4m",
        }),
        &["debug", "keepalive-ping"],
    );
    assert_eq!(
        lines(&output),
        [
            "Ping for ada: warm \u{2014} read 5000 cached tokens.",
            "Sent from: cached_last_request",
            "the next ping is in 4m",
        ]
    );
    assert_eq!(
        sent(&frames),
        [(Some("keepalive_ping_now"), Some(&json!({})))]
    );
}

#[test]
fn a_tool_run_by_hand_shows_how_it_went_and_what_it_returned() {
    let (output, frames) = asked(
        json!({
            "tool": "read", "character": "ada", "kind": "builtin", "enabled": true, "input": { "path": "notes.md" },
            "ok": true, "rejected": false, "duration_ms": 3, "output": "the lamp", "truncated": false,
            "result_chars": 8, "raw": null, "calls": [],
        }),
        &["debug", "tool", "read", "path=notes.md"],
    );
    let shown = lines(&output);
    assert!(
        shown
            .first()
            .is_some_and(|line| line.starts_with("\u{2500}\u{2500} read \u{2500}")),
        "{shown:?}"
    );
    assert_eq!(
        shown.get(1..),
        Some(
            &[
                "ok in 3ms \u{2022} 8 chars".to_owned(),
                "the lamp".to_owned()
            ][..]
        )
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("run_tool"),
            Some(
                &json!({ "tool": "read", "input": {}, "pairs": { "path": "notes.md" }, "raw": false, "describe": false })
            )
        )]
    );
    let (described, _described_frames) = asked(
        json!({
            "mode": "tool_definition", "tool": "read", "kind": "builtin", "enabled": true,
            "description": "Read a file.", "input_schema": { "type": "object" },
        }),
        &["debug", "tool", "read", "--describe"],
    );
    let definition = lines(&described);
    let [heading, description, schema, open, field, close] = definition.as_slice() else {
        panic!("{definition:?}")
    };
    assert!(
        heading.starts_with("\u{2500}\u{2500} read (builtin) \u{2500}"),
        "{heading}"
    );
    assert_eq!(description, "Read a file.");
    assert!(
        schema.starts_with("\u{2500}\u{2500} input schema \u{2500}"),
        "{schema}"
    );
    assert_eq!([open, field, close], ["{", "\"type\": \"object\"", "}"]);
}
