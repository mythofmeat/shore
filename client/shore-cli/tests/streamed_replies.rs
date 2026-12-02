#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{StandIn, shore_in};

fn replying(args: &[&str], frames: Vec<Value>) -> Output {
    let daemon = StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        frames
            .iter()
            .map(|reply| {
                let mut numbered = reply.clone();
                if let Some(fields) = numbered.as_object_mut() {
                    let _rid = fields.insert("rid".to_owned(), json!("r1"));
                }
                numbered
            })
            .collect()
    });
    let home = tempfile::tempdir().unwrap();
    shore_in(home.path(), &daemon.addr)
        .args(args)
        .output()
        .unwrap()
}

fn following(env: &[(&str, &str)], flags: &[&str], frames: Vec<Value>) -> Output {
    let daemon = StandIn::start(&["ada"], None, move |_, frame| {
        match frame["type"].as_str() {
            Some("hello") => vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ],
            Some("follow") => frames.clone(),
            _ => vec![json!({
                "type": "command_output", "name": frame["name"], "rid": frame["rid"],
                "data": {
                    "messages": [], "cursor": 0, "next_before": 0, "has_more_before": false,
                    "total_turns": 0, "segment": null, "previous_segment": null, "next_segment": null,
                },
            })],
        }
    });
    let home = tempfile::tempdir().unwrap();
    shore_in(home.path(), &daemon.addr)
        .envs(env.iter().copied())
        .args(["log", "--follow"])
        .args(flags)
        .output()
        .unwrap()
}

fn end(finish_reason: &str) -> Value {
    json!({
        "type": "stream_end", "content": "", "finish_reason": finish_reason,
        "metadata": { "tokens": { "input": 1200, "output": 34, "cache_read": 1000, "cache_write": 5 }, "timing": { "total_ms": 2500, "ttft_ms": 400 }, "model": "claude-opus-4-20250514" },
    })
}

fn chunk(text: &str, content_type: &str) -> Value {
    json!({ "type": "stream_chunk", "text": text, "content_type": content_type })
}

fn tool_call(id: &str, name: &str, input: Value) -> Value {
    json!({ "type": "tool_call", "tool_id": id, "tool_name": name, "input": input })
}

fn tool_result(id: &str, name: &str, output: &str, is_error: bool) -> Value {
    json!({ "type": "tool_result", "tool_id": id, "tool_name": name, "output": output, "is_error": is_error })
}

fn by_subagent(mut frame: Value) -> Value {
    if let Some(fields) = frame.as_object_mut() {
        let _named = fields.insert("subagent".to_owned(), json!("researcher"));
    }
    frame
}

fn printed(output: &Output) -> String {
    assert!(output.status.success(), "{output:?}");
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn lines(lines: &[&str]) -> String {
    lines.iter().map(|line| format!("{line}\n")).collect()
}

const METADATA: &str =
    "[claude-opus-4 | in:1200 out:34 cache_r:1000 cache_w:5 | ttft:400ms total:2.5s]";

#[test]
fn a_reply_streams_its_text_reasoning_and_tool_calls_as_separate_blocks() {
    let output = replying(
        &["msg", "send", "hi"],
        vec![
            json!({ "type": "stream_start", "regen": false }),
            chunk("Hello", "text"),
            chunk("one\ntw", "thinking"),
            chunk("o\nthree\n", "thinking"),
            chunk("four", "thinking"),
            tool_call("t1", "read_file", json!({ "path": "notes.md" })),
            tool_call("t2", "list", json!({})),
            tool_result("t2", "list", "nothing", true),
            tool_result("t1", "read_file", "line one\nline two", false),
            end("tool_use"),
            chunk("five", "thinking"),
            chunk("Done.", "text"),
            end("end_turn"),
        ],
    );
    assert_eq!(
        printed(&output),
        lines(&[
            "Hello",
            "",
            " \u{2502} \u{25cc} Thinking",
            " \u{2502}   one",
            " \u{2502}   two",
            " \u{2502}   three",
            " \u{2502}   four",
            " \u{2502}",
            " \u{2502} \u{2192} read_file \u{00b7} notes.md",
            " \u{2502}   path: notes.md",
            " \u{2502}",
            " \u{2502} \u{2192} list",
            " \u{2502}",
            " \u{2502} \u{2717} error",
            " \u{2502}   nothing",
            " \u{2502}",
            " \u{2502} \u{2713} result",
            " \u{2502}   line one",
            " \u{2502}   line two",
            " \u{2502}",
            " \u{2502} \u{25cc} Thinking",
            " \u{2502}   five",
            "",
            "Done.",
            METADATA,
            "",
        ])
    );
}

#[test]
fn a_reply_that_opens_with_reasoning_starts_without_a_gap_and_a_regenerated_one_says_so() {
    let output = replying(
        &["msg", "regen"],
        vec![
            json!({ "type": "stream_start", "regen": true }),
            chunk("Again.", "thinking"),
            chunk("", "thinking"),
            chunk("Fine.\n", "text"),
            chunk("Really.", "thinking"),
            end("end_turn"),
        ],
    );
    assert_eq!(
        printed(&output),
        lines(&[
            "(regenerating...)  \u{2502} \u{25cc} Thinking",
            " \u{2502}   Again.",
            "",
            "Fine.",
            "",
            " \u{2502} \u{25cc} Thinking",
            " \u{2502}   Really.",
            "",
            METADATA,
            "",
        ])
    );
}

#[test]
fn a_subagent_s_reasoning_and_tools_are_shown_between_a_start_and_a_done_line() {
    let output = replying(
        &["msg", "send", "hi"],
        vec![
            chunk("Let me ask.", "text"),
            by_subagent(chunk("Looking\ninto it", "thinking")),
            by_subagent(chunk("", "text")),
            by_subagent(tool_call("t3", "search", json!({ "query": "tides" }))),
            by_subagent(tool_result("t3", "search", "high at noon", false)),
            by_subagent(end("end_turn")),
            tool_call("t4", "note", json!({})),
            end("max_tokens"),
        ],
    );
    assert_eq!(
        printed(&output),
        lines(&[
            "Let me ask.",
            "",
            " \u{2502} \u{00bb} researcher (subagent)",
            " \u{2502}   Looking",
            " \u{2502}   into it",
            " \u{2502}",
            " \u{2502} \u{2192} search \u{00b7} tides",
            " \u{2502}   query: tides",
            " \u{2502}",
            " \u{2502} \u{2713} result",
            " \u{2502}   high at noon",
            " \u{2502}",
            " \u{2502} \u{00bb} researcher done",
            " \u{2502}",
            " \u{2502} \u{2192} note",
            "",
            METADATA,
            "[reply truncated: it reached the max_tokens ceiling and stops mid-sentence]",
            "",
        ])
    );
}

#[test]
fn what_the_daemon_is_doing_and_the_pictures_it_sends_are_shown_inline() {
    let output = replying(
        &["msg", "send", "hi"],
        vec![
            json!({ "type": "phase", "phase": "thinking" }),
            json!({ "type": "phase", "phase": "tool" }),
            json!({ "type": "send_image", "path": "sea.png", "caption": "the sea" }),
            chunk("Here.", "text"),
            end("length"),
        ],
    );
    assert_eq!(
        printed(&output),
        lines(&[
            "(thinking...) (tool) [img: the sea]",
            "Here.",
            METADATA,
            "[reply truncated: it reached the max_tokens ceiling and stops mid-sentence]",
            "",
        ])
    );
}

#[test]
fn warnings_during_a_reply_go_to_stderr_and_an_error_ends_it_as_a_failure() {
    let output = replying(
        &["msg", "send", "hi"],
        vec![
            json!({ "type": "provider_warning", "message": "slow provider" }),
            json!({ "type": "provider_fallback_warning", "provider": "anthropic", "from_key": "main", "to_key": "spare", "kind": "rate_limit", "message": "main is rate limited; using spare" }),
            json!({ "type": "usage_warning", "budget": "daily", "message": "80% of the daily budget is spent", "current_cost": 8.0, "cost_limit": 10.0, "percent_used": 80.0, "crossed_warn_at": [80.0], "period": "day", "period_start": "", "reset_at": "" }),
            json!({ "type": "plan_limit_warning", "window": "five_hour", "limit": "session", "message": "the session window is 90% used", "percent_used": 90.0, "crossed_warn_at": [90.0], "limit_at": 100.0, "over_limit": false, "resets_at": "" }),
            json!({ "type": "config_warning", "path": "chat.model", "character": "ada", "message": "unknown model" }),
            json!({ "type": "config_warning", "path": "ui.theme", "message": "unknown theme" }),
            json!({ "type": "error", "code": "provider_error", "message": "the provider hung up" }),
        ],
    );
    assert!(!output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        lines(&[
            "warning: slow provider",
            "warning: main is rate limited; using spare",
            "warning: 80% of the daily budget is spent",
            "warning: the session window is 90% used",
            "config not applied (ada) chat.model: unknown model",
            "the daemon is still running the last config that loaded",
            "config not applied ui.theme: unknown theme",
            "the daemon is still running the last config that loaded",
            "server error [provider_error]: the provider hung up",
        ])
    );
}

#[test]
fn each_followed_reply_starts_its_blocks_afresh() {
    let output = following(
        &[],
        &["--reasoning"],
        vec![
            json!({ "type": "stream_start" }),
            chunk("One.", "text"),
            end("end_turn"),
            json!({ "type": "stream_start" }),
            chunk("Hm.", "thinking"),
            chunk("Two.", "text"),
            end("end_turn"),
            json!({ "type": "shutdown" }),
        ],
    );
    let text = printed(&output);
    let shown: Vec<&str> = text
        .lines()
        .skip_while(|line| !line.starts_with("ada ["))
        .map(|line| {
            if line.starts_with("ada [") {
                "ada"
            } else {
                line
            }
        })
        .collect();
    assert_eq!(
        shown,
        [
            "ada",
            "One.",
            METADATA,
            "",
            "ada",
            " \u{2502} \u{25cc} Thinking",
            " \u{2502}   Hm.",
            "",
            "Two.",
            METADATA,
            "",
        ]
    );
}

fn pictured(env: &[(&str, &str)]) -> String {
    printed(&following(
        env,
        &[],
        vec![
            json!({
                "type": "new_message", "revision": 1, "character": "ada", "msg_id": "m_9",
                "role": "assistant", "content": "Look.",
                "content_blocks": [{ "type": "text", "text": "Look." }],
                "timestamp": "2026-11-23T10:00:00Z",
                "images": [
                    { "path": "sea.png", "caption": "the sea", "data": "cG5nLWJ5dGVz" },
                    { "path": "gone.png", "caption": "gone", "problem": "missing" },
                    { "path": "", "caption": "nowhere" },
                    { "path": "clip.mp4", "name": "the clip", "embed": "e" },
                ],
            }),
            json!({ "type": "shutdown" }),
        ],
    ))
}

#[test]
fn a_followed_reply_draws_its_pictures_for_iterm_and_skips_the_ones_it_cannot_show() {
    let drawn = pictured(&[("SHORE_IMAGES", "iterm2")]);
    assert!(
        drawn.ends_with(
            "Look.\n\n\u{1b}]1337;File=name=dGhlIHNlYQ==;size=9;inline=1:cG5nLWJ5dGVz\u{7}\n[video: the clip]\n"
        ),
        "{drawn:?}"
    );
    let named = pictured(&[]);
    assert!(
        named.ends_with("Look.\n\n[img: the sea]\n[video: the clip]\n"),
        "{named:?}"
    );
}

#[test]
fn a_ghostty_terminal_is_sent_pictures_in_the_kitty_protocol() {
    let drawn = pictured(&[("GHOSTTY_RESOURCES_DIR", "/usr/share/ghostty")]);
    assert!(
        drawn.contains("\u{1b}_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u{1b}\\"),
        "{drawn:?}"
    );
}
