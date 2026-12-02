#![cfg(test)]

mod support;

use serde_json::{Value, json};

use support::{StandIn, shore_in};

fn replying(frames: Vec<Value>) -> StandIn {
    StandIn::start(&["ada"], None, move |_, frame| {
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
    })
}

fn chunk(text: &str) -> Value {
    json!({ "type": "stream_chunk", "text": text, "content_type": "text" })
}

fn end(finish_reason: &str) -> Value {
    json!({
        "type": "stream_end", "content": "", "finish_reason": finish_reason,
        "metadata": { "tokens": { "input": 1, "output": 2, "cache_read": 0, "cache_write": 0 }, "timing": { "total_ms": 5, "ttft_ms": 4 }, "model": "opus" },
    })
}

fn logging() -> StandIn {
    StandIn::start(&["ada"], None, |_, frame| {
        if frame["type"] == "hello" {
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" }),
            ];
        }
        vec![json!({
            "type": "command_output", "name": frame["name"], "rid": frame["rid"],
            "data": {
                "messages": [{
                    "msg_id": "m_1", "role": "assistant", "content": "Hi.",
                    "content_blocks": [{ "type": "text", "text": "Hi." }],
                    "timestamp": "2026-11-23T10:00:00Z",
                }],
                "cursor": 0, "next_before": 0, "has_more_before": false,
                "total_turns": 1, "segment": null, "previous_segment": null, "next_segment": null,
            },
        })]
    })
}

fn logged(env: &[(&str, &str)]) -> std::process::Output {
    let daemon = logging();
    let home = tempfile::tempdir().unwrap();
    shore_in(home.path(), &daemon.addr)
        .envs(env.iter().copied())
        .args(["log"])
        .output()
        .unwrap()
}

#[test]
fn piped_output_is_plain_unless_colour_is_forced_and_no_color_still_wins() {
    let header = "\u{2500}\u{2500} current context \u{00b7} 1 turn \u{00b7} since Nov 23 10:00 ";
    let plain = String::from_utf8_lossy(&logged(&[]).stdout).into_owned();
    assert_eq!(
        plain,
        "--- current context \u{00b7} 1 turn \u{00b7} since Nov 23 10:00 ---\n\nada [10:00]:\nHi.\n\n"
    );
    assert_eq!(
        String::from_utf8_lossy(&logged(&[("FORCE_COLOR", "")]).stdout),
        plain,
        "an empty FORCE_COLOR forces nothing"
    );
    let forced = String::from_utf8_lossy(&logged(&[("FORCE_COLOR", "1")]).stdout).into_owned();
    assert!(
        forced.starts_with(&format!("\u{1b}[38;5;8m{header}\u{2500}")),
        "{forced:?}"
    );
    let vetoed =
        String::from_utf8_lossy(&logged(&[("FORCE_COLOR", "1"), ("NO_COLOR", "1")]).stdout)
            .into_owned();
    assert!(
        vetoed.starts_with(&format!("{header}\u{2500}")),
        "{vetoed:?}"
    );
    assert!(!vetoed.contains('\u{1b}'), "{vetoed:?}");
}

#[test]
fn forced_colour_paints_errors_on_stderr_too() {
    let home = tempfile::tempdir().unwrap();
    let refused = shore_in(home.path(), "127.0.0.1:9")
        .env("FORCE_COLOR", "1")
        .args(["thread", "garden"])
        .output()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&refused.stderr)
            .starts_with("\u{1b}[38;5;9merror\u{1b}[0m: select a name with `shore thread use`"),
        "{refused:?}"
    );
}

#[test]
fn a_regeneration_notice_reaches_the_screen_before_a_warning_that_follows_it() {
    let daemon = replying(vec![
        json!({ "type": "stream_start", "regen": true }),
        json!({ "type": "provider_warning", "message": "slow provider" }),
        chunk("Hello\n"),
        end("end_turn"),
    ]);
    let home = tempfile::tempdir().unwrap();
    let (mut reader, writer) = std::io::pipe().unwrap();
    let mut command = shore_in(home.path(), &daemon.addr);
    let _streams = command
        .args(["msg", "regen"])
        .stdout(writer.try_clone().unwrap())
        .stderr(writer);
    let mut child = command.spawn().unwrap();
    drop(command);
    let mut shown = String::new();
    let _read = std::io::Read::read_to_string(&mut reader, &mut shown).unwrap();
    assert!(child.wait().unwrap().success(), "{shown}");
    assert!(
        shown.starts_with("(regenerating...) warning: slow provider\nHello\n"),
        "{shown:?}"
    );
}

#[test]
fn output_into_a_closed_pipe_ends_quietly() {
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let daemon = logging();
    let home = tempfile::tempdir().unwrap();
    let output = shore_in(home.path(), &daemon.addr)
        .arg("log")
        .stdout(writer)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(String::from_utf8_lossy(&output.stderr), "");
}

#[cfg(target_os = "linux")]
#[test]
fn output_that_cannot_be_written_is_an_error() {
    let full = std::fs::File::options()
        .write(true)
        .open("/dev/full")
        .unwrap();
    let daemon = logging();
    let home = tempfile::tempdir().unwrap();
    let output = shore_in(home.path(), &daemon.addr)
        .arg("log")
        .stdout(full)
        .output()
        .unwrap();
    assert!(!output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        "error: No space left on device (os error 28)\n"
    );
}

#[cfg(target_os = "linux")]
fn on_a_terminal(frames: Vec<Value>) -> String {
    let daemon = replying(frames);
    let home = tempfile::tempdir().unwrap();
    let mut command = shore_in(home.path(), &daemon.addr);
    let _args = command.args(["msg", "send", "hi"]);
    let (status, shown) = support::Terminal::run(command).finish();
    assert!(status.success(), "{shown:?}");
    shown
}

#[cfg(target_os = "linux")]
#[test]
fn on_a_terminal_a_spinner_stands_in_for_the_daemon_s_phases_and_is_cleared_before_text() {
    let shown = on_a_terminal(vec![
        json!({ "type": "phase", "phase": "thinking" }),
        chunk("Hello"),
        end("tool_use"),
        json!({ "type": "phase", "phase": "tool" }),
        end("end_turn"),
    ]);
    assert!(shown.contains("\r\u{1b}[2KHello"), "{shown:?}");
    assert!(
        !shown.contains("(thinking...) ") && !shown.contains("(tool) "),
        "the phases go to the spinner, not the text: {shown:?}"
    );
    assert!(
        shown.ends_with(
            "\r\u{1b}[2K\r\n\u{1b}[38;5;8m[opus | in:1 out:2 cache_r:0 cache_w:0 | ttft:4ms total:5ms]\u{1b}[0m\r\n\r\n"
        ),
        "the spinner restarted after the tool call is cleared before the summary: {shown:?}"
    );
}
