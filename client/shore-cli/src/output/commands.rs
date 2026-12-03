use std::io::Write;

use shore_common::duration::format_duration_ms;
use shore_common::protocol::operations::{
    AttemptAsked, FoundMessage, MarkChanged, MarkKind, MarkListing, MarkView, MessageCopy,
};

use super::transcript::{LogFilter, character_color, format_time, print_log, turns};
use super::vocab::{COLOR_ERROR, Tone, indent_to, paint, wrap_line};
use super::{
    COLOR_RESULT, COLOR_SUBAGENT, COLOR_THINKING, COLOR_TOOL, SIGIL_ERROR, SIGIL_OK,
    SIGIL_SUBAGENT, SIGIL_THINKING, SIGIL_TOOL, abbreviate_model, format_tool_input,
    format_tool_output, parse_timestamp, primary_tool_arg, print_dim_line, term_width, use_color,
    write_dim, write_fg, write_process_body, write_row, write_row_colored, write_section_header,
    write_sigil_header, write_tool_body_plain,
};

const SECONDS_PER_MINUTE: u64 = 60;
const SECONDS_PER_HOUR: u64 = 3_600;
const SECONDS_PER_DAY: u64 = 86_400;

fn checked_div_u64(value: u64, divisor: u64) -> u64 {
    value.checked_div(divisor).unwrap_or_default()
}

fn checked_rem_u64(value: u64, divisor: u64) -> u64 {
    value.checked_rem(divisor).unwrap_or_default()
}

pub(crate) fn format_command(name: &str, data: &serde_json::Value) {
    match name {
        "character_info" => print_character_info(data),
        "switch_model" => print_model_switched(data),
        "favorite_model" => print_model_favorited(data),
        "reset_model" => print_model_reset(data),
        "set_model_setting" => print_set_model_setting(data),
        "refresh_provider_models" => print_provider_refresh(data),
        "refresh_all_provider_models" => print_provider_refresh_all(data),
        "compact" => print_compact_result(data),
        "segments" => print_segments(data),
        "config_reload" => print_config_reload(data),
        "edit" => print_edit_confirmation(data),
        "delete" => print_delete_confirmation(data),
        "alt" => print_alt_confirmation(data),
        "list_alternatives" => print_alt_list(data),
        "inject_system" => cli_out!("System instruction injected."),
        "error_log" => print_error_log(data),
        "wake_log" => super::transcript::print_wake_log(data),
        "call_log" => print_call_log(data),
        "transcript" => print_transcript(data),
        "subagent_trace" => print_subagent_trace(data),
        "wake_now" => print_wake_now(data),
        "presence" => cli_out!("{}", presence_text(data)),
        "halt" => cli_out!("{}", halt_text(data)),
        "mark" | "unmark" | "marks" => cli_out!("{}", marks_text(name, data)),
        "set_dormant" => print_status_change(data, "dormant"),
        "set_active" => print_status_change(data, "active"),
        "session_activate" => print_session_activate(data),
        "keepalive_ping_now" => print_keepalive_ping(data),
        "run_tool" => print_run_tool(data),
        _ => {}
    }
}

pub(crate) fn message_copy_label(copy: &MessageCopy) -> String {
    match copy.segment {
        Some(segment) if copy.excluded => format!("{} segment {segment}, excluded", copy.thread),
        Some(segment) => format!("{} segment {segment}", copy.thread),
        None => format!("{}, not compacted", copy.thread),
    }
}

pub(crate) fn found_messages(data: &serde_json::Value) -> Option<Vec<FoundMessage>> {
    serde_json::from_value(data.get("found")?.clone()).ok()
}

pub(crate) fn found_message_lines(found: &[FoundMessage]) -> Vec<String> {
    let width = found
        .iter()
        .map(|message| message.msg_id.chars().count())
        .max()
        .unwrap_or_default();
    let mut lines = Vec::new();
    for message in found {
        let labels = if message.copies.is_empty() {
            vec!["not found".to_owned()]
        } else {
            message.copies.iter().map(message_copy_label).collect()
        };
        let mut id = message.msg_id.as_str();
        for label in labels {
            lines.push(format!("{id:<width$}  {label}"));
            id = "";
        }
    }
    lines
}

fn print_segments(data: &serde_json::Value) {
    if let Some(found) = found_messages(data) {
        for line in found_message_lines(&found) {
            cli_out!("{line}");
        }
        return;
    }
    if let Some(segment) = data.get("segment") {
        if data["skipped"].as_bool() == Some(true) {
            cli_out!(
                "Segment {} already has a label: {}. Use --replace to write a new one.",
                segment["index"].as_u64().unwrap_or(0),
                segment["label"].as_str().unwrap_or("?"),
            );
            return;
        }
        print_segment_row(segment);
        if let Some(messages) = data.get("messages").and_then(serde_json::Value::as_array) {
            if messages.is_empty() {
                print_dim_line(
                    &mut crate::output::stdout().lock(),
                    "(no messages recorded)",
                );
            } else {
                cli_out!();
                print_log(
                    messages,
                    data["character"].as_str().unwrap_or("?"),
                    LogFilter::default(),
                );
            }
        }
        return;
    }
    let Some(segments) = data.get("segments").and_then(serde_json::Value::as_array) else {
        print_dim_line(
            &mut crate::output::stdout().lock(),
            "(no segments recorded)",
        );
        return;
    };
    if segments.is_empty() {
        print_dim_line(
            &mut crate::output::stdout().lock(),
            "(no segments recorded)",
        );
        return;
    }
    for segment in segments {
        print_segment_row(segment);
    }
}

fn print_segment_row(segment: &serde_json::Value) {
    let excluded = if segment["excluded"].as_bool().unwrap_or(false) {
        "  excluded"
    } else {
        ""
    };
    let label = segment["label"]
        .as_str()
        .map_or_else(String::new, |value| format!("  {value}"));
    cli_out!(
        "#{:<4} {} → {}  {}{}{}",
        segment["index"].as_u64().unwrap_or(0),
        segment["first_message_at"].as_str().unwrap_or("?"),
        segment["last_message_at"].as_str().unwrap_or("?"),
        turns(segment["turn_count"].as_u64().unwrap_or(0)),
        excluded,
        label,
    );
    if let Some(note) = segment["note"].as_str() {
        cli_out!("      {note}");
    }
    match (
        segment["memory_before"].as_str(),
        segment["memory_after"].as_str(),
    ) {
        (Some(before), Some(after)) if before == after => {
            cli_out!("      memory: unchanged {after}")
        }
        (Some(before), Some(after)) => cli_out!("      memory: {before}..{after}"),
        (None, Some(after)) => cli_out!("      memory: root..{after}"),
        _ => {}
    }
}

const CALL_BODY_PREVIEW: usize = 4000;

fn print_call_log(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_call_log(&mut out, data, term_width());
}

pub(crate) fn write_call_log<W: Write>(out: &mut W, data: &serde_json::Value, width: usize) {
    if data.get("enabled").is_some_and(|v| v == false) {
        print_dim_line(out, "(call payload capture is disabled)");
        return;
    }

    if let Some(call) = data.get("call").filter(|c| !c.is_null()) {
        if let Some(diff) = data.get("diff").filter(|d| !d.is_null()) {
            print_call_diff(out, call, diff, width);
        } else {
            print_one_call(out, call, width);
        }
        print_wire_exchanges(out, data.get("wire"), width);
        return;
    }

    let Some(entries) = data["entries"].as_array().filter(|e| !e.is_empty()) else {
        print_dim_line(out, "(no calls recorded)");
        return;
    };
    let count = entries.len();
    let plural = if count == 1 { "call" } else { "calls" };
    write_section_header(out, "call log", &format!("{count} {plural}"), width);
    for entry in entries {
        let usage = &entry["usage"];
        write_fg(
            out,
            Tone::Muted,
            &format!("  #{:<6}", entry["id"].as_i64().unwrap_or(0)),
        );
        write_fg(
            out,
            Tone::Active,
            &format!("{:<18}", entry["call_type"].as_str().unwrap_or("?")),
        );
        write_fg(
            out,
            Tone::Thinking,
            &format!(
                "{}/{}",
                entry["provider"].as_str().unwrap_or("?"),
                abbreviate_model(entry["model"].as_str().unwrap_or("?"))
            ),
        );
        _ = writeln!(out);
        let err = entry["error"]
            .as_str()
            .map_or_else(String::new, |e| format!("  ERROR: {e}"));
        write_dim(
            out,
            &format!(
                "          in={} out={} cache={}/{}  {}ms  {}B{}",
                usage["input_tokens"].as_u64().unwrap_or(0),
                usage["output_tokens"].as_u64().unwrap_or(0),
                usage["cache_read_tokens"].as_u64().unwrap_or(0),
                usage["cache_write_tokens"].as_u64().unwrap_or(0),
                entry["duration_ms"].as_u64().unwrap_or(0),
                entry["request_bytes"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_add(entry["response_bytes"].as_u64().unwrap_or(0)),
                err,
            ),
        );
        _ = writeln!(out);
    }
    print_dim_line(
        out,
        "(shore trace calls <id> to dump one call; --json for raw)",
    );
}

fn print_one_call(out: &mut impl Write, call: &serde_json::Value, width: usize) {
    write_section_header(
        out,
        "call payload",
        call["call_id"].as_str().unwrap_or("?"),
        width,
    );
    let usage = &call["usage"];
    write_dim(
        out,
        &format!(
            "  {}  {}/{}  {}  in={} out={} cache_read={} cache_write={}  {}ms",
            call["ts"].as_str().unwrap_or("?"),
            call["provider"].as_str().unwrap_or("?"),
            abbreviate_model(call["model"].as_str().unwrap_or("?")),
            call["call_type"].as_str().unwrap_or("?"),
            usage["input_tokens"].as_u64().unwrap_or(0),
            usage["output_tokens"].as_u64().unwrap_or(0),
            usage["cache_read_tokens"].as_u64().unwrap_or(0),
            usage["cache_write_tokens"].as_u64().unwrap_or(0),
            call["duration_ms"].as_u64().unwrap_or(0),
        ),
    );
    _ = writeln!(out);
    for (label, key) in [("request", "request"), ("response", "response")] {
        write_fg(out, Tone::Active, &format!("  {label}:\n"));
        let body = display_payload_body(&call[key]);
        let formatted = if key == "response" {
            format_stream_payload(&body)
        } else {
            format_json_payload(&body)
        };
        _ = writeln!(out, "{}", truncate_payload(&formatted, CALL_BODY_PREVIEW));
        _ = writeln!(out);
    }
    print_dim_line(out, "(--json for the full, untruncated payload)");
}

fn format_json_payload(body: &str) -> String {
    serde_json::from_str::<serde_json::Value>(body).map_or_else(
        |_| body.to_owned(),
        |value| serde_json::to_string_pretty(&value).unwrap_or_else(|_| body.to_owned()),
    )
}

fn format_stream_payload(body: &str) -> String {
    let mut events = Vec::new();
    for parsed in serde_json::Deserializer::from_str(body).into_iter::<serde_json::Value>() {
        let Ok(value) = parsed else {
            return body.to_owned();
        };
        if events
            .last_mut()
            .is_some_and(|previous| merge_stream_delta(previous, &value))
        {
            continue;
        }
        events.push(value);
    }
    if events.is_empty() {
        return body.to_owned();
    }
    events
        .iter()
        .map(|event| serde_json::to_string_pretty(event).unwrap_or_else(|_| event.to_string()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn merge_stream_delta(previous: &mut serde_json::Value, next: &serde_json::Value) -> bool {
    let Some(kind) = next["type"].as_str() else {
        return false;
    };
    if previous["type"].as_str() != Some(kind) {
        return false;
    }
    let field = match kind {
        "text" | "thinking" => "text",
        "reasoning_content" => "reasoning",
        _ => return false,
    };
    let (Some(left), Some(right)) = (previous[field].as_str(), next[field].as_str()) else {
        return false;
    };
    let merged = format!("{left}{right}");
    previous[field] = serde_json::Value::String(merged);
    true
}

fn truncate_payload(s: &str, max: usize) -> String {
    let count = s.chars().count();
    if count <= max {
        return s.to_owned();
    }
    let kept: String = s.chars().take(max).collect();
    format!("{kept}… (+{} chars)", count.saturating_sub(max))
}

fn print_wire_exchanges(out: &mut impl Write, wire: Option<&serde_json::Value>, width: usize) {
    let Some(exchanges) = wire.and_then(serde_json::Value::as_array) else {
        return;
    };
    if exchanges.is_empty() {
        print_dim_line(out, "(no raw HTTP exchange recorded for this call)");
        return;
    }

    write_section_header(
        out,
        "wire",
        &format!("{} HTTP exchange(s)", exchanges.len()),
        width,
    );
    for exchange in exchanges {
        let status = exchange["status"]
            .as_u64()
            .map_or_else(|| "-".to_owned(), |s| s.to_string());
        write_fg(
            out,
            Tone::Thinking,
            &format!(
                "  #{} {} {}",
                exchange["seq"].as_u64().unwrap_or(0),
                exchange["method"].as_str().unwrap_or("?"),
                exchange["url"].as_str().unwrap_or("?"),
            ),
        );
        _ = writeln!(out);
        let err = exchange["error"]
            .as_str()
            .map_or_else(String::new, |e| format!("  ERROR: {e}"));
        write_dim(
            out,
            &format!(
                "     -> {} {}  {}ms  {}B up / {}B down{}\n",
                status,
                exchange["status_text"].as_str().unwrap_or(""),
                exchange["duration_ms"].as_u64().unwrap_or(0),
                exchange["request_bytes"].as_u64().unwrap_or(0),
                exchange["response_bytes"].as_u64().unwrap_or(0),
                err,
            ),
        );
        for (label, key) in [
            ("wire request", "request_body"),
            ("wire response", "response_body"),
        ] {
            let body = display_payload_body(&exchange[key]);
            if body.is_empty() {
                continue;
            }
            write_fg(out, Tone::Active, &format!("  {label}:\n"));
            _ = writeln!(out, "{body}");
        }
        _ = writeln!(out);
    }
    if !exchanges.iter().any(has_wire_body) {
        print_dim_line(out, "(--wire for the request and response bodies)");
    }
}

fn has_wire_body(exchange: &serde_json::Value) -> bool {
    !exchange["request_body"].is_null() || !exchange["response_body"].is_null()
}

fn display_payload_body(body: &serde_json::Value) -> String {
    match body {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(text) => text.clone(),
        value @ (serde_json::Value::Bool(_)
        | serde_json::Value::Number(_)
        | serde_json::Value::Array(_)
        | serde_json::Value::Object(_)) => serde_json::to_string_pretty(value).unwrap_or_default(),
    }
}

const DIFF_CHUNK_PREVIEW: usize = 1200;

fn print_call_diff(
    out: &mut impl Write,
    call: &serde_json::Value,
    diff: &serde_json::Value,
    width: usize,
) {
    write_section_header(
        out,
        "call diff",
        &format!(
            "#{} -> #{}",
            diff["from_call"].as_i64().unwrap_or(0),
            diff["to_call"].as_i64().unwrap_or(0)
        ),
        width,
    );

    let chunks = &diff["chunks"];
    let bytes = &diff["bytes"];
    write_dim(
        out,
        &format!(
            "  {}  {}  source={}\n",
            call["ts"].as_str().unwrap_or("?"),
            call["call_type"].as_str().unwrap_or("?"),
            diff["source"].as_str().unwrap_or("?"),
        ),
    );
    write_dim(
        out,
        &format!(
            "  unchanged {} chunks / {}B   added {} / {}B   removed {} / {}B\n\n",
            chunks["equal"].as_u64().unwrap_or(0),
            bytes["equal"].as_u64().unwrap_or(0),
            chunks["added"].as_u64().unwrap_or(0),
            bytes["added"].as_u64().unwrap_or(0),
            chunks["removed"].as_u64().unwrap_or(0),
            bytes["removed"].as_u64().unwrap_or(0),
        ),
    );

    let empty = Vec::new();
    let entries = diff["entries"].as_array().unwrap_or(&empty);
    let mut unchanged_run = 0_u64;
    for entry in entries {
        let op = entry["op"].as_str().unwrap_or("equal");
        let body = entry["text"].as_str().unwrap_or("");
        if op != "equal" && body.trim_matches([',', '[', ']', ' ', '\n']).is_empty() {
            continue;
        }
        if op == "equal" {
            unchanged_run = unchanged_run.saturating_add(1);
            continue;
        }
        if unchanged_run > 0 {
            write_dim(out, &format!("   … {unchanged_run} unchanged\n"));
            unchanged_run = 0;
        }
        let (color, sign) = if op == "added" {
            (Tone::Good, '+')
        } else {
            (COLOR_ERROR, '-')
        };
        for line in truncate_display(body, DIFF_CHUNK_PREVIEW).lines() {
            write_fg(out, color, &format!("  {sign} {line}\n"));
        }
    }
    if unchanged_run > 0 {
        write_dim(out, &format!("   … {unchanged_run} unchanged\n"));
    }

    _ = writeln!(out);
    print_dim_line(
        out,
        "(shore trace calls <id> for the call in full; --json for the raw diff)",
    );
}

fn print_transcript(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_trace_transcript(&mut out, data, term_width());
}

pub(crate) fn write_trace_transcript<W: Write>(
    out: &mut W,
    data: &serde_json::Value,
    width: usize,
) {
    let source = data["source"].as_str().unwrap_or("wake");
    let char_name = data["character"].as_str().unwrap_or("?");
    write_section_header(out, &format!("{source} transcript"), char_name, width);

    if data.get("enabled").is_some_and(|v| v == false) {
        print_dim_line(out, "(payload capture is disabled)");
        return;
    }
    let Some(entries) = data["entries"].as_array().filter(|e| !e.is_empty()) else {
        print_dim_line(out, "(no transcript entries yet)");
        return;
    };
    let mut prev_date: Option<String> = None;
    for entry in entries {
        print_transcript_entry(out, entry, &mut prev_date);
    }
}

fn print_transcript_entry(
    out: &mut impl Write,
    entry: &serde_json::Value,
    prev_date: &mut Option<String>,
) {
    let ts = entry["ts"].as_str().unwrap_or("");
    let time_str = parse_timestamp(ts).map_or_else(
        || ts.chars().take(16).collect::<String>(),
        |dt| {
            let formatted = format_time(&dt, prev_date.as_deref());
            *prev_date = Some(dt.format("%Y-%m-%d").to_string());
            formatted
        },
    );
    let usage = &entry["usage"];
    write_fg(out, Tone::Muted, &format!("  {time_str:<14}"));
    write_fg(
        out,
        Tone::Active,
        &format!(
            "{}#{}",
            entry["call_type"].as_str().unwrap_or("?"),
            entry["iteration"].as_u64().unwrap_or(0)
        ),
    );
    write_fg(
        out,
        Tone::Thinking,
        &format!(
            "  {}/{}",
            entry["provider"].as_str().unwrap_or("?"),
            abbreviate_model(entry["model"].as_str().unwrap_or("?"))
        ),
    );
    _ = writeln!(out);
    write_dim(
        out,
        &format!(
            "                {}  in={} out={} cache_read={} cache_write={}",
            entry["finish_reason"].as_str().unwrap_or(""),
            usage["input_tokens"].as_u64().unwrap_or(0),
            usage["output_tokens"].as_u64().unwrap_or(0),
            usage["cache_read_tokens"].as_u64().unwrap_or(0),
            usage["cache_write_tokens"].as_u64().unwrap_or(0),
        ),
    );
    _ = writeln!(out);
    let inner = &entry["entry"];
    if let Some(reasoning) = inner["reasoning"].as_array() {
        for block in reasoning.iter().filter_map(serde_json::Value::as_str) {
            write_fg(out, Tone::Active, "                reasoning: ");
            _ = writeln!(out, "{}", block.trim());
        }
    }
    let text = inner["text"].as_str().unwrap_or("");
    if !text.trim().is_empty() {
        write_fg(out, Tone::Heading, "                text: ");
        _ = writeln!(out, "{}", text.trim());
    }
    if let Some(tools) = inner["tool_calls"].as_array() {
        for tool in tools {
            let is_error = tool["is_error"].as_bool().unwrap_or(false);
            let color = if is_error { COLOR_ERROR } else { Tone::Active };
            let tag = if is_error { " (error)" } else { "" };
            write_fg(
                out,
                color,
                &format!(
                    "                tool {}{tag}: ",
                    tool["name"].as_str().unwrap_or("?")
                ),
            );
            _ = writeln!(out, "{}", truncate_display(&tool["input"].to_string(), 200));
            write_dim(
                out,
                &format!(
                    "                  → {}",
                    truncate_display(tool["output"].as_str().unwrap_or(""), 600)
                ),
            );
            _ = writeln!(out);
        }
    }
    _ = writeln!(out);
}

fn print_subagent_trace(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_subagent_trace(&mut out, data, term_width());
}

pub(crate) fn write_subagent_trace<W: Write>(out: &mut W, data: &serde_json::Value, width: usize) {
    let char_name = data["character"].as_str().unwrap_or("?");
    write_section_header(out, "subagent runs", char_name, width);

    let Some(entries) = data["entries"].as_array().filter(|e| !e.is_empty()) else {
        print_dim_line(out, &subagent_trace_empty_message(data));
        return;
    };
    let mut prev_date: Option<String> = None;
    for entry in entries {
        print_subagent_run(out, entry, &mut prev_date);
    }
}

fn subagent_trace_empty_message(data: &serde_json::Value) -> String {
    match data["requested_ids"].as_array().and_then(|ids| ids.first()) {
        Some(id) => format!(
            "(no subagent run with id {} — `shore trace subagent` lists what is stored)",
            id.as_str().unwrap_or("?")
        ),
        None => "(no subagent runs recorded yet)".to_owned(),
    }
}

fn print_subagent_run(
    out: &mut impl Write,
    entry: &serde_json::Value,
    prev_date: &mut Option<String>,
) {
    let ts = entry["ts"].as_str().unwrap_or("");
    let time_str = parse_timestamp(ts).map_or_else(
        || ts.chars().take(16).collect::<String>(),
        |dt| {
            let formatted = format_time(&dt, prev_date.as_deref());
            *prev_date = Some(dt.format("%Y-%m-%d").to_string());
            formatted
        },
    );
    write_fg(out, Tone::Muted, &format!("  {time_str:<14}"));
    write_fg(
        out,
        Tone::Active,
        &format!("ask_{}", entry["subagent"].as_str().unwrap_or("?")),
    );
    write_fg(
        out,
        Tone::Thinking,
        &format!(
            "  {}",
            abbreviate_model(entry["model"].as_str().unwrap_or("?"))
        ),
    );
    _ = writeln!(out);
    write_dim(
        out,
        &format!(
            "                {}",
            entry["parent_tool_use_id"].as_str().unwrap_or("?")
        ),
    );
    _ = writeln!(out);

    if let Some(messages) = entry["messages"].as_array() {
        for msg in messages {
            let Some(blocks) = msg["content_blocks"].as_array() else {
                continue;
            };
            for block in blocks {
                print_subagent_block(out, block);
            }
        }
    }

    match (entry["error"].as_str(), entry["result"].as_str()) {
        (Some(error), _) => {
            write_fg(out, COLOR_ERROR, "                failed: ");
            _ = writeln!(out, "{}", truncate_display(error, 600));
        }
        (None, Some(result)) => {
            write_fg(out, Tone::Heading, "                answer: ");
            _ = writeln!(out, "{}", truncate_display(result, 600));
        }
        (None, None) => {}
    }
    _ = writeln!(out);
}

fn print_subagent_block(out: &mut impl Write, block: &serde_json::Value) {
    match block["type"].as_str().unwrap_or("") {
        "thinking" => {
            let thinking = block["thinking"].as_str().unwrap_or("");
            if thinking.trim().is_empty() {
                return;
            }
            write_sigil_header(out, SIGIL_THINKING, "Thinking", COLOR_THINKING);
            write_process_body(out, thinking.trim());
        }
        "text" => {
            let text = block["text"].as_str().unwrap_or("");
            if text.trim().is_empty() {
                return;
            }
            write_sigil_header(out, SIGIL_SUBAGENT, "answer", COLOR_SUBAGENT);
            write_process_body(out, text.trim());
        }
        "tool_use" => {
            let name = block["name"].as_str().unwrap_or("?");
            let header = match primary_tool_arg(&block["input"]) {
                Some(arg) => format!("{name} \u{00b7} {arg}"),
                None => name.to_owned(),
            };
            write_sigil_header(out, SIGIL_TOOL, &header, COLOR_TOOL);
            if let Some(input) = format_tool_input(&block["input"]) {
                write_process_body(out, &input);
            }
        }
        "tool_result" => {
            let is_error = block["is_error"].as_bool().unwrap_or(false);
            let (sigil, label, color) = if is_error {
                (SIGIL_ERROR, "error", COLOR_ERROR)
            } else {
                (SIGIL_OK, "result", COLOR_RESULT)
            };
            write_sigil_header(out, sigil, label, color);
            let body = block["content"]
                .as_str()
                .map_or_else(|| block["content"].to_string(), str::to_owned);
            write_process_body(out, &format_tool_output(&body));
        }
        _ => {}
    }
}

fn truncate_display(s: &str, max: usize) -> String {
    let flat = s.replace('\n', " ");
    let count = flat.chars().count();
    if count <= max {
        return flat;
    }
    let kept: String = flat.chars().take(max).collect();
    format!("{kept}… (+{} chars)", count.saturating_sub(max))
}

pub(crate) fn halt_text(data: &serde_json::Value) -> String {
    if data["halted"].as_bool() != Some(true) {
        return "Running. Shore may call models and start wakes and trigger checks again."
            .to_owned();
    }
    let since = data["since"].as_str().map_or_else(String::new, |at| {
        format!(" since {}", super::autonomy::format_local_timestamp(at))
    });
    format!(
        "Stopped{since}. Shore calls no model and starts no wake or trigger check until `shore resume`."
    )
}

pub(crate) fn presence_text(data: &serde_json::Value) -> String {
    let on: Vec<(&str, &str)> = data["statuses"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|status| Some((status["status"].as_str()?, status["set_at"].as_str()?)))
        .collect();
    let used: Vec<&str> = data["history"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_str)
        .filter(|name| !on.iter().any(|(status, _)| status == name))
        .collect();
    let now = if on.is_empty() {
        "No status is on.".to_owned()
    } else {
        let told: Vec<String> = on
            .iter()
            .map(|(status, at)| {
                format!(
                    "\"{status}\" since {}",
                    super::autonomy::format_local_timestamp(at)
                )
            })
            .collect();
        format!("On: {}.", told.join(", "))
    };
    if used.is_empty() {
        now
    } else {
        format!("{now}\nUsed before: {}.", used.join(", "))
    }
}

fn mark_line(mark: &MarkView) -> String {
    let verb = match mark.kind {
        MarkKind::Like => "liked",
        MarkKind::Dislike => "disliked",
    };
    let what = mark
        .phrase
        .as_ref()
        .map_or_else(String::new, |phrase| format!(" \"{phrase}\""));
    let why: Vec<&str> = mark
        .tags
        .iter()
        .map(String::as_str)
        .chain(mark.reason.as_deref())
        .collect();
    if why.is_empty() {
        format!("{verb}{what}")
    } else {
        format!("{verb}{what}: {}", why.join("; "))
    }
}

fn asked_label(asked: &AttemptAsked) -> &'static str {
    match asked {
        AttemptAsked::First => "first",
        AttemptAsked::Reroll => "reroll",
        AttemptAsked::AnotherTake => "another take",
        AttemptAsked::WithReason => "with a reason",
    }
}

pub(crate) fn marks_text(name: &str, data: &serde_json::Value) -> String {
    if name == "marks" {
        let Ok(listing) = serde_json::from_value::<MarkListing>(data.clone()) else {
            return "The daemon sent marks this client can't read.".to_owned();
        };
        let mut lines = Vec::new();
        for reply in &listing.replies {
            lines.push(reply.reference.clone());
            for attempt in &reply.attempts {
                let labels: Vec<&str> = attempt
                    .shown
                    .then_some("shown")
                    .into_iter()
                    .chain(attempt.asked.as_ref().map(asked_label))
                    .collect();
                let head = if labels.is_empty() {
                    format!("  {}.", attempt.position)
                } else {
                    format!("  {}. {}", attempt.position, labels.join(", "))
                };
                if attempt.marks.is_empty() {
                    lines.push(format!("{head}: no marks"));
                } else {
                    lines.push(format!("{head}:"));
                    lines.extend(
                        attempt
                            .marks
                            .iter()
                            .map(|mark| format!("     {}", mark_line(mark))),
                    );
                }
            }
        }
        for (kind, tags) in [
            ("like", &listing.like_tags),
            ("dislike", &listing.dislike_tags),
        ] {
            lines.push(if tags.is_empty() {
                format!("No {kind} tags are set in marks.{kind}_tags.")
            } else {
                format!("Tags for a {kind}: {}.", tags.join(", "))
            });
        }
        return lines.join("\n");
    }
    let Ok(changed) = serde_json::from_value::<MarkChanged>(data.clone()) else {
        return "The daemon sent a mark this client can't read.".to_owned();
    };
    let at = format!("Attempt {} of {}", changed.position, changed.reference);
    if changed.marks.is_empty() {
        return format!("{at} has no marks now.");
    }
    let marks: Vec<String> = changed.marks.iter().map(mark_line).collect();
    format!("{at}: {}.", marks.join("; "))
}

fn print_wake_now(data: &serde_json::Value) {
    let character = data["character"].as_str().unwrap_or("?");
    cli_out!("Started a wake for {character}.");
    if let Some(warning) = data["warning"].as_str() {
        let stdout = crate::output::stdout();
        let mut out = stdout.lock();
        write_fg(&mut out, Tone::Warn, warning);
        _ = writeln!(out);
    }
}

fn print_status_change(data: &serde_json::Value, status: &str) {
    let character = data["character"].as_str().unwrap_or("?");
    cli_out!("{character} is now {status}.");
}

fn print_session_activate(data: &serde_json::Value) {
    let character = data["character"].as_str().unwrap_or("?");
    if data["registered"].as_bool().unwrap_or(false) {
        cli_out!("Activated {character}.");
    } else {
        cli_out!("{character} was already active.");
    }
    cli_out!(
        "  Keepalive: {}",
        session_activate_keepalive(&data["keepalive"])
    );
    cli_out!(
        "  Triggers: {}",
        data["triggers"]
            .as_str()
            .unwrap_or("no state (registration failed)")
            .to_lowercase()
    );
}

fn print_keepalive_ping(data: &serde_json::Value) {
    let character = data["character"].as_str().unwrap_or("?");
    let status = data["status"].as_str().unwrap_or("?");
    let read = data["cache_read_tokens"].as_u64().unwrap_or(0);
    let written = data["cache_creation_tokens"].as_u64().unwrap_or(0);

    match status {
        "warm" => cli_out!("Ping for {character}: warm — read {read} cached tokens."),
        "cold" => {
            cli_out!("Ping for {character}: COLD — read nothing, wrote {written} cache tokens.");
        }
        other => cli_out!("Ping for {character}: {other}."),
    }
    if let Some(source) = data["source"].as_str() {
        cli_out!("  Sent from: {source}");
    }
    if let Some(note) = data["note"].as_str() {
        cli_out!("  {note}");
    }
    if let Some(err) = data["error"].as_str() {
        cli_out!("  {err}");
    }
}

fn write_tool_definition<W: Write>(out: &mut W, data: &serde_json::Value, width: usize) {
    let tool = data["tool"].as_str().unwrap_or("?");
    let kind = data["kind"].as_str().unwrap_or("?");
    write_section_header(out, tool, kind, width);

    if data["enabled"].as_bool() == Some(false) {
        print_dim_line(
            out,
            "(not enabled for this character — it is not on the wire)",
        );
        _ = writeln!(out);
    }

    let description = data["description"].as_str().unwrap_or("");
    if description.is_empty() {
        print_dim_line(out, "(no description)");
    } else {
        for line in description.lines() {
            if line.trim().is_empty() {
                _ = writeln!(out);
                continue;
            }
            for wrapped in wrap_line(line, width.saturating_sub(4)) {
                indent_to(out, 0);
                _ = writeln!(out, "{wrapped}");
            }
        }
    }
    _ = writeln!(out);

    write_section_header(out, "input schema", "", width);
    let rendered = display_payload_body(&data["input_schema"]);
    for line in rendered.lines() {
        indent_to(out, 0);
        _ = writeln!(out, "{line}");
    }
}

fn print_run_tool(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_run_tool(&mut out, data, term_width());
}

pub(crate) fn write_run_tool<W: Write>(out: &mut W, data: &serde_json::Value, width: usize) {
    if data["mode"].as_str() == Some("tool_definition") {
        write_tool_definition(out, data, width);
        return;
    }
    let tool = data["tool"].as_str().unwrap_or("?");
    let ok = data["ok"].as_bool().unwrap_or(false);
    write_section_header(out, tool, run_tool_subtitle(data), width);

    write_fg(
        out,
        if ok { Tone::Good } else { COLOR_ERROR },
        if ok { "  ok" } else { "  failed" },
    );
    write_dim(
        out,
        &format!(
            "  in {}  \u{2022}  {} chars",
            format_duration_ms(data["duration_ms"].as_u64().unwrap_or(0)),
            data["result_chars"].as_u64().unwrap_or(0)
        ),
    );
    _ = writeln!(out);

    for note in run_tool_notes(data) {
        print_dim_line(out, &note);
    }

    print_run_tool_calls(out, data, width);

    _ = writeln!(out);
    let body = data["raw"]
        .as_str()
        .or_else(|| data["output"].as_str())
        .unwrap_or("");
    if body.is_empty() {
        print_dim_line(out, "(the tool returned nothing)");
    } else {
        write_tool_body_plain(out, &format_tool_output(body));
    }
}

fn run_tool_subtitle(data: &serde_json::Value) -> &str {
    match data["kind"].as_str().unwrap_or("") {
        "subagent" => "subagent",
        "mcp" => "mcp",
        _ => "",
    }
}

fn run_tool_notes(data: &serde_json::Value) -> Vec<String> {
    let mut notes = Vec::new();

    if data["rejected"].as_bool().unwrap_or(false) {
        notes.push("refused before dispatch \u{2014} nothing ran, nothing changed".to_owned());
    }

    if data["truncated"].as_bool().unwrap_or(false) {
        let shown = data["output"].as_str().map_or(0, |s| s.chars().count());
        let total = data["result_chars"].as_u64().unwrap_or(0);
        let tail = if data["raw"].is_string() {
            " (--raw shown below)"
        } else {
            " (--raw for the rest)"
        };
        notes.push(format!(
            "truncated \u{2014} the model would see {shown} of {total} chars{tail}"
        ));
    }

    if !data["enabled"].as_bool().unwrap_or(true) {
        notes.push(
            "not on this character's tool surface \u{2014} it ran here, but the model \
             cannot call it (`shore tools`)"
                .to_owned(),
        );
    }

    notes
}

fn print_run_tool_calls(out: &mut impl Write, data: &serde_json::Value, width: usize) {
    let Some(calls) = data["calls"].as_array().filter(|c| !c.is_empty()) else {
        return;
    };

    _ = writeln!(out);
    write_section_header(out, "nested calls", &format!("{}", calls.len()), width);
    for call in calls {
        let ok = call["ok"].as_bool().unwrap_or(false);
        write_fg(
            out,
            if ok { Tone::Good } else { COLOR_ERROR },
            "  \u{2022} ",
        );
        write_fg(out, Tone::Active, call["tool"].as_str().unwrap_or("?"));
        if let Some(agent) = call["subagent"].as_str() {
            write_dim(out, &format!("  (ask_{agent})"));
        }
        _ = writeln!(out);
        write_dim(
            out,
            &format!("      {}", call["input"].as_str().unwrap_or("")),
        );
        _ = writeln!(out);
        for line in call["output"].as_str().unwrap_or("").lines() {
            write_dim(out, &format!("      \u{2192} {line}"));
            _ = writeln!(out);
        }
    }
}

fn session_activate_keepalive(k: &serde_json::Value) -> String {
    let until = |v: &serde_json::Value| {
        format_duration_compact(v["seconds_until_ping"].as_i64().unwrap_or(0))
    };
    match k["status"].as_str().unwrap_or("?") {
        "primed" => {
            let written = k["cache_creation_tokens"].as_u64().unwrap_or(0);
            let read = k["cache_read_tokens"].as_u64().unwrap_or(0);
            let paid = if written > 0 {
                format!("wrote {written} cache tokens")
            } else {
                format!("read {read} cache tokens, no write")
            };
            format!("primed — {paid}; next ping in {}", until(k))
        }
        "resumed" => format!("already warm; next ping in {}", until(k)),
        "off" => "off — this character's model sets cache_keepalive = off".to_owned(),
        "unavailable" => format!(
            "not armed — {}",
            k["detail"]
                .as_str()
                .unwrap_or("no cached or rebuildable request")
        ),
        "skipped" => format!("not armed — {}", k["detail"].as_str().unwrap_or("skipped")),
        "failed" => format!(
            "priming call failed — {}",
            k["detail"].as_str().unwrap_or("")
        ),
        other => other.to_owned(),
    }
}

fn print_edit_confirmation(data: &serde_json::Value) {
    let msg_ref = first_display_ref(data)
        .or_else(|| data["ref"].as_str())
        .unwrap_or("?");
    cli_out!("Edited message {msg_ref}");
}

fn first_display_ref(data: &serde_json::Value) -> Option<&str> {
    data["_display_refs"]
        .as_array()
        .and_then(|refs| refs.first())
        .and_then(serde_json::Value::as_str)
        .or_else(|| data["_display_ref"].as_str())
}

fn print_delete_confirmation(data: &serde_json::Value) {
    let Some(refs) = data["_display_refs"].as_array() else {
        return;
    };
    let shown: Vec<&str> = refs.iter().filter_map(serde_json::Value::as_str).collect();
    match shown.as_slice() {
        [] => {}
        [one] => cli_out!("Deleted message {one}"),
        many => cli_out!("Deleted {} messages: {}", many.len(), many.join(", ")),
    }
}

fn print_alt_confirmation(data: &serde_json::Value) {
    let msg_ref = data["_display_ref"]
        .as_str()
        .or_else(|| data["ref"].as_str())
        .unwrap_or("?");
    let position = data["position"].as_u64().unwrap_or(0);
    let count = data["alt_count"].as_u64().unwrap_or(0);
    cli_out!("Selected alternate {position}/{count} for {msg_ref}");
    if let Some(content) = data["content"].as_str() {
        let preview = first_line_preview(content, ALT_PREVIEW_CHARS);
        if !preview.is_empty() {
            let stdout = crate::output::stdout();
            let mut out = stdout.lock();
            write_dim(&mut out, &format!("  {preview}\n"));
        }
    }
}

const ALT_PREVIEW_CHARS: usize = 160;

fn first_line_preview(content: &str, max: usize) -> String {
    let line = content
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim();
    if line.chars().count() <= max {
        return line.to_owned();
    }
    let kept: String = line.chars().take(max).collect();
    format!("{kept}…")
}

fn alt_preview(content: &str, max_width: usize) -> String {
    let compact = content.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.len() <= max_width {
        return compact;
    }
    let end = compact
        .char_indices()
        .take_while(|(idx, _)| *idx <= max_width.saturating_sub(3))
        .last()
        .map_or(0, |(idx, ch)| idx.saturating_add(ch.len_utf8()));
    let preview = compact.get(..end).unwrap_or("");
    format!("{preview}...")
}

fn print_alt_list(data: &serde_json::Value) {
    let msg_ref = data["_display_ref"]
        .as_str()
        .or_else(|| data["ref"].as_str())
        .unwrap_or("?");
    let alternatives: &[serde_json::Value] =
        data["alternatives"].as_array().map_or(&[], Vec::as_slice);
    if alternatives.is_empty() {
        cli_out!("No alternate responses for {msg_ref}.");
        return;
    }

    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    let width = term_width();
    write_section_header(&mut out, "Alternates", msg_ref, width);
    let preview_width = width.saturating_sub(14).max(24);
    for alt in alternatives {
        let position = alt["position"].as_u64().unwrap_or(0);
        let count = data["alt_count"]
            .as_u64()
            .unwrap_or_else(|| u64::try_from(alternatives.len()).unwrap_or(u64::MAX));
        let marker = if alt["active"].as_bool().unwrap_or(false) {
            "*"
        } else {
            " "
        };
        let preview = alt_preview(alt["content"].as_str().unwrap_or(""), preview_width);
        indent_to(&mut out, 0);
        _ = writeln!(out, "{marker} {position}/{count}  {preview}");
    }
    _ = writeln!(out);
}

pub(crate) fn role_label(role: &str) -> String {
    match role {
        "background" => "wakes".to_owned(),
        "sub-agents" => "subagents".to_owned(),
        _ => role
            .strip_prefix("sub-agent: ")
            .map_or_else(|| role.to_owned(), |name| format!("subagent {name}")),
    }
}

fn join_names(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

fn print_model_switched(data: &serde_json::Value) {
    let model = data["active"].as_str().unwrap_or("(none)");
    let Some(role) = data["role"].as_str() else {
        cli_out!("Switched to model: {}", abbreviate_model(model));
        if let Some(thread) = data.get("shadowed_by_thread") {
            match thread.as_str() {
                Some(id) => {
                    cli_out!("  this thread ({id}) has its own model, so it keeps using that")
                }
                None => {
                    cli_out!("  this thread has its own model, so it keeps using that")
                }
            }
        }
        return;
    };
    cli_out!(
        "Model for {} set to: {}",
        role_label(role),
        abbreviate_model(model)
    );
    let cleared = string_list(data, "cleared");
    if !cleared.is_empty() {
        cli_out!("  cleared {}", join_names(&cleared));
    }
}

fn print_model_favorited(data: &serde_json::Value) {
    let model = data["qualified_name"].as_str().unwrap_or("(none)");
    let favorite = data["favorite"].as_bool().unwrap_or(false);
    let changed = data["changed"].as_bool().unwrap_or(false);
    let name = abbreviate_model(model);
    match (favorite, changed) {
        (true, true) => cli_out!("Favorited {name}."),
        (true, false) => cli_out!("{name} is already a favorite."),
        (false, true) => cli_out!("Unfavorited {name}."),
        (false, false) => cli_out!("{name} was not a favorite."),
    }
}

fn print_model_reset(data: &serde_json::Value) {
    for line in model_reset_lines(data) {
        cli_out!("{line}");
    }
}

fn model_reset_lines(data: &serde_json::Value) -> Vec<String> {
    let model = data["active"].as_str().unwrap_or("(none)");
    let Some(role) = data["role"].as_str() else {
        return vec![format!("Model reset to: {}", abbreviate_model(model))];
    };
    let roles = data["roles"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let diverged = roles
        .iter()
        .any(|each| each["model"] != data["active"] || each["source"] != data["source"]);
    if !diverged {
        let source = data["source"].as_str().unwrap_or("config default");
        return vec![format!(
            "Cleared the model for {}; now {} ({source})",
            role_label(role),
            abbreviate_model(model)
        )];
    }
    let mut lines = vec![format!(
        "Cleared the model for {}; each now uses its own default:",
        role_label(role)
    )];
    lines.extend(roles.iter().map(|each| {
        format!(
            "  {}: {} ({})",
            each["role"].as_str().unwrap_or("?"),
            abbreviate_model(each["model"].as_str().unwrap_or("(none)")),
            each["source"].as_str().unwrap_or("config default")
        )
    }));
    lines
}

fn print_set_model_setting(data: &serde_json::Value) {
    let key = data["key"].as_str().unwrap_or("?");
    let scope = data["scope"].as_str().unwrap_or("?");
    let value = match data.get("value") {
        Some(v) if v.is_null() => "(cleared)".to_owned(),
        Some(v) => v.as_str().map_or_else(|| v.to_string(), String::from),
        None => "(cleared)".to_owned(),
    };
    let model = abbreviate_model(data["model"].as_str().unwrap_or("?"));
    match data["background_task"].as_str() {
        Some(task) => cli_out!(
            "[{scope}] {key} = {value}  ({}, {model})",
            role_label(if task == "all" { "background" } else { task })
        ),
        None => cli_out!("[{scope}] {key} = {value}  ({model})"),
    }
    if let Some(warning) = data["warning"].as_str() {
        cli_out!("warning: {warning}");
    }
}

fn print_provider_refresh(data: &serde_json::Value) {
    let provider = data["provider"].as_str().unwrap_or("?");
    let count = data["model_count"].as_u64().unwrap_or(0);
    let fetched = data["fetched_at"].as_str().unwrap_or("?");
    cli_out!("Refreshed {provider}: {count} models (fetched {fetched})");
}

fn print_provider_refresh_all(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    let width = term_width();
    write_section_header(&mut out, "Provider refresh", "all", width);

    let mut ok_count: u64 = 0;
    let mut fail_count: u64 = 0;

    if let Some(results) = data["results"].as_array() {
        for r in results {
            let provider = r["provider"].as_str().unwrap_or("?");
            let ok = r["ok"].as_bool().unwrap_or(false);
            if ok {
                ok_count = ok_count.saturating_add(1);
                let count = r["model_count"].as_u64().unwrap_or(0);
                let fetched = r["fetched_at"].as_str().unwrap_or("?");
                if use_color() {
                    paint(&mut out, Tone::Good, "  ok  ");
                } else {
                    indent_to(&mut out, 0);
                    _ = write!(out, "ok  ");
                }
                _ = writeln!(out, "{provider}: {count} models (fetched {fetched})");
            } else {
                fail_count = fail_count.saturating_add(1);
                let err = r["error"].as_str().unwrap_or("unknown error");
                if use_color() {
                    paint(&mut out, COLOR_ERROR, "  FAIL");
                } else {
                    indent_to(&mut out, 0);
                    _ = write!(out, "FAIL");
                }
                _ = writeln!(out, " {provider}: {err}");
            }
        }
    }

    if let Some(skipped) = data["skipped"].as_array()
        && !skipped.is_empty()
    {
        _ = writeln!(out);
        write_section_header(&mut out, "Skipped", "", width);
        for s in skipped {
            let provider = s["provider"].as_str().unwrap_or("?");
            let reason = s["reason"].as_str().unwrap_or("?");
            paint(&mut out, Tone::Muted, &format!("  {provider}: {reason}"));
            _ = writeln!(out);
        }
    }

    _ = writeln!(out);
    _ = writeln!(
        out,
        "Refreshed {ok_count} provider(s); {fail_count} failed."
    );
}

fn print_character_info(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    let width = term_width();

    let name = data["name"].as_str().unwrap_or("?");
    let char_color = character_color(name);

    write_section_header(&mut out, "Character", "", width);
    write_row_colored(&mut out, "Name", name, char_color);

    let active = data["active"].as_bool().unwrap_or(false);
    if active {
        write_row_colored(&mut out, "Active", "yes", Tone::Good);
    }

    if let Some(dir) = data["config_dir"].as_str() {
        write_row(&mut out, "Config", dir);
    }

    if data["has_config_override"].as_bool().unwrap_or(false) {
        write_row_colored(&mut out, "Config override", "yes", Tone::Warn);
    }

    if let Some(files) = data["prompt_files"].as_array()
        && !files.is_empty()
    {
        let names: Vec<&str> = files.iter().filter_map(|v| v.as_str()).collect();
        write_row(&mut out, "Prompt files", &names.join(", "));
    }

    if let Some(dir) = data["data_dir"].as_str() {
        write_row(&mut out, "Data", dir);
    }

    _ = writeln!(out);
}

fn print_compact_result(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_compact_result(&mut out, data, term_width());
}

fn string_list(data: &serde_json::Value, key: &str) -> Vec<String> {
    data[key]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn write_compact_result<W: Write>(out: &mut W, data: &serde_json::Value, width: usize) {
    let dry = data["dry_run"].as_bool().unwrap_or(false);
    write_section_header(out, "Compaction", if dry { "dry run" } else { "" }, width);
    write_row(out, "Character", data["character"].as_str().unwrap_or("?"));
    let compacted = data["compacted_turns"].as_u64().unwrap_or(0);
    let kept = data["retained_turns"].as_u64().unwrap_or(0);
    let verb = if dry {
        "would be compacted"
    } else {
        "compacted"
    };
    write_row(out, "Turns", &format!("{compacted} {verb}, {kept} kept"));
    _ = writeln!(out);
}

fn print_config_reload(data: &serde_json::Value) {
    let path = data["config_path"].as_str().unwrap_or("config");
    cli_out!("Configuration reloaded from {path}");

    let changed: Vec<&str> = data["changed_prompt_files"]
        .as_array()
        .map(|files| files.iter().filter_map(|f| f.as_str()).collect())
        .unwrap_or_default();
    if data["prompts_refreshed"].as_bool().unwrap_or(false) {
        cli_out!(
            "Prompt files now in use: {} (the next message misses the prompt cache)",
            changed.join(", ")
        );
    } else if !changed.is_empty() {
        cli_out!(
            "Edited prompt files not in use yet: {} (`shore config reload --yes` uses them; so does the next compaction)",
            changed.join(", ")
        );
    } else {
    }

    if let Some(sections) = data["restart_required"].as_array()
        && !sections.is_empty()
    {
        let list: Vec<&str> = sections.iter().filter_map(|s| s.as_str()).collect();
        cli_out!(
            "Restart shore-daemon to apply startup-owned changes: {}",
            list.join(", ")
        );
    }
}

pub(crate) fn print_error_log(data: &serde_json::Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_error_log(&mut out, data);
}

pub(crate) fn write_error_log<W: Write>(out: &mut W, data: &serde_json::Value) {
    let width = term_width();

    print_error_log_section(out, "Errors", &data["errors"], width, |w, err| {
        let etype = err["error_type"].as_str().unwrap_or("?");
        let msg = err["message"].as_str().unwrap_or("?");
        let context = err["context"].as_str().unwrap_or("");

        write_fg(w, COLOR_ERROR, &format!("{etype:<12}"));
        _ = write!(w, "{msg}");
        if !context.is_empty() {
            write_dim(w, &format!("  {context}"));
        }
        _ = writeln!(w);
    });

    print_error_log_section(
        out,
        "Key fallbacks",
        &data["key_fallbacks"],
        width,
        |w, event| {
            let from = event["from_key"].as_str().unwrap_or("?");
            let kind = event["kind"].as_str().unwrap_or("?");
            let reason = event["reason"].as_str().unwrap_or("?");

            if let Some(to) = event["to_key"].as_str() {
                _ = write!(w, "{from} -> {to}");
            } else {
                _ = write!(w, "{from} -> ");
                write_fg(w, COLOR_ERROR, "nothing");
            }
            write_dim(w, &format!("  {kind}"));
            if let Some(status) = event["status"].as_u64() {
                write_dim(w, &format!(" {status}"));
            }
            write_dim(w, &format!("  {reason}"));
            _ = writeln!(w);
        },
    );
}

fn print_error_log_section<W: Write>(
    out: &mut W,
    title: &str,
    section: &serde_json::Value,
    width: usize,
    mut format_row: impl FnMut(&mut W, &serde_json::Value),
) {
    let count = section["count"].as_u64().unwrap_or(0);
    write_section_header(out, title, &format!("{count} total"), width);

    if let Some(entries) = section["recent"].as_array() {
        if entries.is_empty() {
            print_dim_line(out, "(none)");
        } else {
            for entry in entries {
                let ts = entry["timestamp"].as_str().unwrap_or("");
                let time = parse_timestamp(ts).map_or_else(
                    || ts.chars().take(8).collect(),
                    |dt| dt.format("%H:%M:%S").to_string(),
                );

                write_dim(out, &format!("  {time}  "));
                format_row(out, entry);
            }
        }
    }
    _ = writeln!(out);
}
fn format_duration_compact(secs: i64) -> String {
    let neg = secs < 0;
    let mut remaining_seconds = secs.unsigned_abs();
    let days = checked_div_u64(remaining_seconds, SECONDS_PER_DAY);
    remaining_seconds = checked_rem_u64(remaining_seconds, SECONDS_PER_DAY);
    let hours = checked_div_u64(remaining_seconds, SECONDS_PER_HOUR);
    remaining_seconds = checked_rem_u64(remaining_seconds, SECONDS_PER_HOUR);
    let minutes = checked_div_u64(remaining_seconds, SECONDS_PER_MINUTE);
    let seconds = checked_rem_u64(remaining_seconds, SECONDS_PER_MINUTE);

    let body = if days > 0 {
        format!("{days}d {hours}h")
    } else if hours > 0 {
        format!("{hours}h {minutes}m")
    } else if minutes > 0 {
        format!("{minutes}m")
    } else {
        format!("{seconds}s")
    };
    if neg { format!("-{body}") } else { body }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn roles_are_named_in_the_words_people_read() {
        assert_eq!(super::role_label("background"), "wakes");
        assert_eq!(super::role_label("wake"), "wake");
        assert_eq!(super::role_label("sub-agents"), "subagents");
        assert_eq!(
            super::role_label("sub-agent: librarian"),
            "subagent librarian"
        );
        assert_eq!(super::role_label("chat"), "chat");
    }

    #[test]
    fn clearing_a_role_s_model_says_what_it_uses_now() {
        let one = json!({ "active": "anthropic:haiku", "role": "background", "source": "chat.model", "roles": [] });
        assert_eq!(
            super::model_reset_lines(&one),
            ["Cleared the model for wakes; now anthropic:haiku (chat.model)"]
        );
        let split = json!({
            "active": "anthropic:haiku", "role": "sub-agents", "source": null,
            "roles": [{ "role": "librarian", "model": "anthropic:opus", "source": "catalog" }],
        });
        assert_eq!(
            super::model_reset_lines(&split),
            [
                "Cleared the model for subagents; each now uses its own default:",
                "  librarian: anthropic:opus (catalog)"
            ]
        );
    }

    #[test]
    fn a_subagent_run_by_hand_is_headed_as_a_subagent() {
        let mut out = Vec::new();
        super::write_run_tool(
            &mut out,
            &json!({ "tool": "ask_librarian", "kind": "subagent", "ok": true, "output": "found it" }),
            60,
        );
        let shown = String::from_utf8_lossy(&out);
        assert!(shown.contains("ask_librarian (subagent)"), "{shown}");
        let mut plain = Vec::new();
        super::write_run_tool(
            &mut plain,
            &json!({ "tool": "read", "kind": "builtin", "ok": true, "output": "text" }),
            60,
        );
        assert!(
            String::from_utf8_lossy(&plain).contains("\u{2500} read \u{2500}"),
            "{}",
            String::from_utf8_lossy(&plain)
        );
    }

    fn shown<F: FnOnce(&mut Vec<u8>)>(write: F) -> Vec<String> {
        crate::output::set_color_enabled(false);
        let mut out = Vec::new();
        write(&mut out);
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .map(|line| {
                line.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .trim_end_matches('\u{2500}')
                    .trim_end()
                    .to_owned()
            })
            .collect()
    }

    fn call_log(data: &serde_json::Value) -> Vec<String> {
        shown(|out| super::write_call_log(out, data, 60))
    }

    fn summary(id: i64) -> serde_json::Value {
        json!({
            "id": id, "call_type": "message", "provider": "anthropic", "model": "claude-opus-4-20250514",
            "usage": { "input_tokens": 10, "output_tokens": 4, "cache_read_tokens": 7, "cache_write_tokens": 1 },
            "duration_ms": 1200, "request_bytes": 1000, "response_bytes": 24, "error": null,
        })
    }

    #[test]
    fn the_call_log_lists_each_call_or_says_there_are_none_or_that_capture_is_off() {
        assert_eq!(
            call_log(&json!({ "enabled": true, "entries": [summary(7)] })),
            [
                "\u{2500}\u{2500} call log (1 call)",
                "#7 message anthropic/claude-opus-4",
                "in=10 out=4 cache=7/1 1200ms 1024B",
                "(shore trace calls <id> to dump one call; --json for raw)",
            ]
        );
        assert_eq!(
            call_log(&json!({ "enabled": true, "entries": [summary(7), summary(8)] })).first(),
            Some(&"\u{2500}\u{2500} call log (2 calls)".to_owned())
        );
        assert_eq!(
            call_log(&json!({ "enabled": true, "entries": [] })),
            ["(no calls recorded)"]
        );
        assert_eq!(
            call_log(&json!({ "enabled": false, "entries": [summary(7)] })),
            ["(call payload capture is disabled)"]
        );
    }

    fn one_call(request: &str, response: &str) -> serde_json::Value {
        json!({
            "call_id": "c_7", "ts": "2026-11-20T09:00:00Z", "provider": "anthropic", "model": "claude-opus-4-20250514",
            "call_type": "message", "duration_ms": 1200,
            "usage": { "input_tokens": 10, "output_tokens": 4, "cache_read_tokens": 7, "cache_write_tokens": 1 },
            "request": request, "response": response,
        })
    }

    #[test]
    fn one_call_shows_its_request_as_json_and_its_streamed_response_with_the_deltas_joined() {
        let response = [
            json!({ "type": "text", "text": "Hel" }),
            json!({ "type": "text", "text": "lo" }),
            json!({ "type": "thinking", "text": "hm" }),
            json!({ "type": "reasoning_content", "reasoning": "a" }),
            json!({ "type": "reasoning_content", "reasoning": "b" }),
            json!({ "type": "message_stop" }),
        ]
        .iter()
        .map(serde_json::Value::to_string)
        .collect::<String>();
        let data = json!({
            "enabled": true, "call": one_call(r#"{"model":"opus","stream":true}"#, &response),
            "diff": null, "wire": [],
        });
        assert_eq!(
            call_log(&data),
            [
                "\u{2500}\u{2500} call payload (c_7)",
                "2026-11-20T09:00:00Z anthropic/claude-opus-4 message in=10 out=4 cache_read=7 cache_write=1 1200ms",
                "request:",
                "{",
                "\"model\": \"opus\",",
                "\"stream\": true",
                "}",
                "",
                "response:",
                "{",
                "\"type\": \"text\",",
                "\"text\": \"Hello\"",
                "}",
                "{",
                "\"type\": \"thinking\",",
                "\"text\": \"hm\"",
                "}",
                "{",
                "\"type\": \"reasoning_content\",",
                "\"reasoning\": \"ab\"",
                "}",
                "{",
                "\"type\": \"message_stop\"",
                "}",
                "",
                "(--json for the full, untruncated payload)",
                "(no raw HTTP exchange recorded for this call)",
            ]
        );
    }

    #[test]
    fn a_payload_that_is_not_json_is_shown_as_it_is_and_a_long_one_is_cut_short() {
        let long = "x".repeat(4100);
        let data = json!({ "enabled": true, "call": one_call(&long, "not json"), "wire": null });
        let lines = call_log(&data);
        assert_eq!(
            lines.get(3).map(String::as_str),
            Some(format!("{}\u{2026} (+100 chars)", "x".repeat(4000)).as_str())
        );
        assert_eq!(
            lines.get(5..8),
            Some(&["response:".to_owned(), "not json".to_owned(), String::new()][..]),
            "{lines:?}"
        );
    }

    fn wire(exchanges: &serde_json::Value) -> Vec<String> {
        let lines =
            call_log(&json!({ "enabled": true, "call": one_call("", ""), "wire": exchanges }));
        let start = lines
            .iter()
            .position(|line| line.starts_with("\u{2500}\u{2500} wire"))
            .unwrap_or(lines.len());
        lines.get(start..).unwrap_or_default().to_vec()
    }

    fn exchange(seq: u64, bodies: &serde_json::Value) -> serde_json::Value {
        let mut base = json!({
            "seq": seq, "method": "POST", "url": "https://api.anthropic.com/v1/messages", "status": 200,
            "status_text": "OK", "duration_ms": 900, "request_bytes": 512, "response_bytes": 2048, "error": null,
        });
        if let (Some(fields), Some(more)) = (base.as_object_mut(), bodies.as_object()) {
            for (key, value) in more {
                let _set = fields.insert(key.clone(), value.clone());
            }
        }
        base
    }

    #[test]
    fn the_wire_exchanges_show_their_bodies_or_say_how_to_get_them() {
        assert_eq!(
            wire(&json!([
                exchange(1, &json!({ "request_body": "{\"a\":1}" })),
                exchange(
                    2,
                    &json!({ "status": null, "status_text": null, "error": "connection reset" })
                ),
            ])),
            [
                "\u{2500}\u{2500} wire (2 HTTP exchange(s))",
                "#1 POST https://api.anthropic.com/v1/messages",
                "-> 200 OK 900ms 512B up / 2048B down",
                "wire request:",
                "{\"a\":1}",
                "",
                "#2 POST https://api.anthropic.com/v1/messages",
                "-> - 900ms 512B up / 2048B down ERROR: connection reset",
                "",
            ]
        );
        assert_eq!(
            wire(&json!([exchange(
                1,
                &json!({ "response_body": { "ok": true } })
            )])),
            [
                "\u{2500}\u{2500} wire (1 HTTP exchange(s))",
                "#1 POST https://api.anthropic.com/v1/messages",
                "-> 200 OK 900ms 512B up / 2048B down",
                "wire response:",
                "{",
                "\"ok\": true",
                "}",
                "",
            ]
        );
        assert_eq!(
            wire(&json!([exchange(1, &json!({}))])),
            [
                "\u{2500}\u{2500} wire (1 HTTP exchange(s))",
                "#1 POST https://api.anthropic.com/v1/messages",
                "-> 200 OK 900ms 512B up / 2048B down",
                "",
                "(--wire for the request and response bodies)",
            ]
        );
    }

    fn diff(entries: &serde_json::Value) -> serde_json::Value {
        json!({
            "enabled": true,
            "call": { "ts": "2026-11-20T09:00:00Z", "call_type": "message" },
            "diff": {
                "from_call": 3, "to_call": 5, "source": "wire",
                "chunks": { "equal": 4, "added": 2, "removed": 1 }, "bytes": { "equal": 100, "added": 20, "removed": 3 },
                "entries": entries,
            },
            "wire": null,
        })
    }

    #[test]
    fn a_call_diff_shows_what_was_added_and_removed_and_counts_the_unchanged_chunks_between() {
        let equal = |text: &str| json!({ "op": "equal", "text": text });
        assert_eq!(
            call_log(&diff(&json!([
                equal("a"),
                equal("b"),
                { "op": "added", "text": "line one\nline two" },
                { "op": "added", "text": " ,\n]" },
                { "op": "removed", "text": "old" },
                equal("c"),
                equal("d"),
            ]))),
            [
                "\u{2500}\u{2500} call diff (#3 -> #5)",
                "2026-11-20T09:00:00Z message source=wire",
                "unchanged 4 chunks / 100B added 2 / 20B removed 1 / 3B",
                "",
                "\u{2026} 2 unchanged",
                "+ line one line two",
                "- old",
                "\u{2026} 2 unchanged",
                "",
                "(shore trace calls <id> for the call in full; --json for the raw diff)",
            ]
        );
        assert_eq!(
            call_log(&diff(
                &json!([{ "op": "removed", "text": "x".repeat(1300) }])
            ))
            .get(4)
            .map(String::as_str),
            Some(format!("- {}\u{2026} (+100 chars)", "x".repeat(1200)).as_str())
        );
        assert_eq!(
            call_log(&diff(&json!([{ "op": "added", "text": "new" }]))).get(4..),
            Some(
                &[
                    "+ new".to_owned(),
                    String::new(),
                    "(shore trace calls <id> for the call in full; --json for the raw diff)"
                        .to_owned(),
                ][..]
            )
        );
    }

    #[test]
    fn a_stored_subagent_run_shows_what_it_thought_called_and_answered() {
        let run = json!({
            "ts": "not-a-time", "subagent": "librarian", "model": "claude-haiku-4-5-20251001", "parent_tool_use_id": "tu_1",
            "messages": [
                { "content_blocks": [
                    { "type": "thinking", "thinking": "Let me look." },
                    { "type": "thinking", "thinking": "  " },
                    { "type": "tool_use", "name": "search", "input": { "query": "ttl" } },
                    { "type": "tool_result", "content": "3 hits", "is_error": false },
                    { "type": "tool_result", "content": "boom", "is_error": true },
                    { "type": "text", "text": "Found it." },
                    { "type": "text", "text": "" },
                    { "type": "image" },
                ] },
                { "role": "user" },
            ],
            "result": "Found it.",
        });
        assert_eq!(
            shown(|out| super::write_subagent_trace(
                out,
                &json!({ "character": "ada", "entries": [run] }),
                60
            )),
            [
                "\u{2500}\u{2500} subagent runs (ada)",
                "not-a-time ask_librarian claude-haiku-4-5",
                "tu_1",
                "\u{2502} \u{25cc} Thinking",
                "\u{2502} Let me look.",
                "\u{2502} \u{2192} search \u{00b7} ttl",
                "\u{2502} query: ttl",
                "\u{2502} \u{2713} result",
                "\u{2502} 3 hits",
                "\u{2502} \u{2717} error",
                "\u{2502} boom",
                "\u{2502} \u{00bb} answer",
                "\u{2502} Found it.",
                "answer: Found it.",
                "",
            ]
        );
    }

    #[test]
    fn a_tool_s_definition_shows_whether_the_character_has_it_its_description_and_schema() {
        let definition = |enabled: bool| {
            shown(|out| {
                super::write_run_tool(
                    out,
                    &json!({
                        "mode": "tool_definition", "tool": "read", "kind": "builtin", "enabled": enabled,
                        "description": "Read a file.\n\nGive it a path.", "input_schema": { "type": "object" },
                    }),
                    60,
                );
            })
        };
        assert_eq!(
            definition(false),
            [
                "\u{2500}\u{2500} read (builtin)",
                "(not enabled for this character \u{2014} it is not on the wire)",
                "",
                "Read a file.",
                "",
                "Give it a path.",
                "",
                "\u{2500}\u{2500} input schema",
                "{",
                "\"type\": \"object\"",
                "}",
            ]
        );
        assert_eq!(
            definition(true).get(1).map(String::as_str),
            Some("Read a file.")
        );
    }

    #[test]
    fn a_tool_run_by_hand_says_how_it_went_what_was_held_back_and_what_it_called() {
        let run = json!({
            "tool": "search", "kind": "mcp", "ok": false, "duration_ms": 1500, "result_chars": 12,
            "rejected": true, "truncated": true, "output": "hello", "raw": null, "enabled": false,
            "calls": [
                { "tool": "read", "subagent": "librarian", "ok": true, "input": "path=a", "output": "line1\nline2" },
                { "tool": "bash", "subagent": null, "ok": false, "input": "ls", "output": "" },
            ],
        });
        assert_eq!(
            shown(|out| super::write_run_tool(out, &run, 60)),
            [
                "\u{2500}\u{2500} search (mcp)",
                "failed in 1.5s \u{2022} 12 chars",
                "refused before dispatch \u{2014} nothing ran, nothing changed",
                "truncated \u{2014} the model would see 5 of 12 chars (--raw for the rest)",
                "not on this character's tool surface \u{2014} it ran here, but the model cannot call it (`shore tools`)",
                "",
                "\u{2500}\u{2500} nested calls (2)",
                "\u{2022} read (ask_librarian)",
                "path=a",
                "\u{2192} line1",
                "\u{2192} line2",
                "\u{2022} bash",
                "ls",
                "",
                "hello",
            ]
        );
        let raw = json!({
            "tool": "read", "kind": "builtin", "ok": true, "duration_ms": 3, "result_chars": 9,
            "rejected": false, "truncated": true, "output": "", "raw": "full text", "enabled": true, "calls": [],
        });
        assert_eq!(
            shown(|out| super::write_run_tool(out, &raw, 60)),
            [
                "\u{2500}\u{2500} read",
                "ok in 3ms \u{2022} 9 chars",
                "truncated \u{2014} the model would see 0 of 9 chars (--raw shown below)",
                "",
                "full text",
            ]
        );
        let quiet = json!({
            "tool": "read", "kind": "builtin", "ok": true, "duration_ms": 3, "result_chars": 0,
            "rejected": false, "truncated": false, "output": "", "raw": null, "enabled": true, "calls": [],
        });
        assert_eq!(
            shown(|out| super::write_run_tool(out, &quiet, 60)),
            [
                "\u{2500}\u{2500} read",
                "ok in 3ms \u{2022} 0 chars",
                "",
                "(the tool returned nothing)",
            ]
        );
    }

    #[test]
    fn starting_triggers_says_what_priming_the_cache_cost_and_when_the_next_ping_is() {
        let keepalive = |status: &str, written: u64, seconds: i64| {
            super::session_activate_keepalive(&json!({
                "status": status, "cache_creation_tokens": written, "cache_read_tokens": 3000, "seconds_until_ping": seconds,
            }))
        };
        assert_eq!(
            keepalive("primed", 4000, 240),
            "primed \u{2014} wrote 4000 cache tokens; next ping in 4m"
        );
        assert_eq!(
            keepalive("primed", 0, 3660),
            "primed \u{2014} read 3000 cache tokens, no write; next ping in 1h 1m"
        );
        assert_eq!(
            keepalive("resumed", 0, 90_061),
            "already warm; next ping in 1d 1h"
        );
        assert_eq!(keepalive("resumed", 0, 5), "already warm; next ping in 5s");
        assert_eq!(keepalive("resumed", 0, 0), "already warm; next ping in 0s");
        assert_eq!(
            keepalive("resumed", 0, -125),
            "already warm; next ping in -2m"
        );
    }

    #[test]
    fn clearing_a_role_s_model_lists_each_role_once_any_differs_in_model_or_source() {
        let reset = |model: &str, source: &str| {
            super::model_reset_lines(&json!({
                "active": "anthropic:haiku", "role": "sub-agents", "source": "chat.model",
                "roles": [
                    { "role": "librarian", "model": "anthropic:haiku", "source": "chat.model" },
                    { "role": "scribe", "model": model, "source": source },
                ],
            }))
        };
        assert_eq!(
            reset("anthropic:haiku", "chat.model"),
            ["Cleared the model for subagents; now anthropic:haiku (chat.model)"]
        );
        assert_eq!(
            reset("anthropic:opus", "chat.model"),
            [
                "Cleared the model for subagents; each now uses its own default:",
                "  librarian: anthropic:haiku (chat.model)",
                "  scribe: anthropic:opus (chat.model)",
            ]
        );
        assert_eq!(
            reset("anthropic:haiku", "catalog"),
            [
                "Cleared the model for subagents; each now uses its own default:",
                "  librarian: anthropic:haiku (chat.model)",
                "  scribe: anthropic:haiku (catalog)",
            ]
        );
    }
}
