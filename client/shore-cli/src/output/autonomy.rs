use std::io::Write;

use super::parse_timestamp;
use super::transcript::format_time;
use super::vocab::{COLOR_ERROR, Rows, Tone, note, paint, write_row, write_section_header};

#[expect(
    clippy::float_arithmetic,
    reason = "the heatmap scales normalized densities onto eight block glyphs"
)]
pub(crate) fn density_to_block(normalized: f64) -> char {
    const BLOCKS: [char; 8] = [
        '\u{2581}', '\u{2582}', '\u{2583}', '\u{2584}', '\u{2585}', '\u{2586}', '\u{2587}',
        '\u{2588}',
    ];
    if normalized < 0.05 {
        '\u{2591}'
    } else {
        let level = (normalized.clamp(0.0, 1.0) * 7.0).round();
        let idx = match level {
            x if x <= 0.0 => 0,
            x if x <= 1.0 => 1,
            x if x <= 2.0 => 2,
            x if x <= 3.0 => 3,
            x if x <= 4.0 => 4,
            x if x <= 5.0 => 5,
            x if x <= 6.0 => 6,
            _ => 7,
        };
        BLOCKS.get(idx).copied().unwrap_or('\u{2588}')
    }
}

pub(crate) fn classification_color(class: &str) -> Tone {
    match class {
        "peak" => Tone::Active,
        "trough" => Tone::Muted,
        _ => Tone::Heading,
    }
}

#[expect(
    clippy::float_arithmetic,
    reason = "activity heatmap uses visual-only logarithmic scaling of normalized f64 densities"
)]
pub(crate) fn write_activity_section(
    out: &mut impl Write,
    activity: &serde_json::Value,
    width: usize,
) {
    let histogram: Vec<f64> = match activity["hour_histogram"].as_array() {
        Some(arr) => arr.iter().filter_map(serde_json::Value::as_f64).collect(),
        None => return,
    };
    if histogram.len() != 24 {
        return;
    }
    let classifications: Vec<String> = activity["hour_classifications"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if classifications.len() != 24 {
        return;
    }

    let messages = activity["message_count"].as_u64().unwrap_or(0);
    if messages == 0 {
        write_section_header(out, "activity", "", width);
        note(
            out,
            "nothing recorded yet \u{00b7} activity is learned from your messages",
        );
        _ = writeln!(out);
        return;
    }

    let sufficient = activity["has_sufficient_heatmap"]
        .as_bool()
        .unwrap_or(false);
    let suffix = if sufficient { "" } else { "sparse" };
    write_section_header(out, "activity", suffix, width);

    let max_val = histogram.iter().copied().fold(0.0_f64, f64::max);
    paint(out, Tone::Muted, &format!("{:<15}", ""));
    for (&density, classification) in histogram.iter().zip(classifications.iter()) {
        let linear = if max_val > 0.0 {
            density / max_val
        } else {
            0.0
        };
        let normalized = (1.0 + linear * 9.0).ln() / 10.0_f64.ln();
        let ch = density_to_block(normalized);
        paint(out, classification_color(classification), &ch.to_string());
    }
    _ = writeln!(out);

    paint(
        out,
        Tone::Muted,
        &format!("  {:<13}0  3  6  9  12 15 18 21", ""),
    );
    _ = writeln!(out);

    let engagement = activity["engagement_score"].as_f64().unwrap_or(0.0);
    let sessions = activity["sessions_per_day"].as_f64().unwrap_or(0.0);
    write_row(
        out,
        "engagement",
        &format!(
            "{engagement:.2} \u{00b7} {sessions:.1} sessions/day \u{00b7} {messages} {}",
            if messages == 1 { "message" } else { "messages" }
        ),
    );

    _ = writeln!(out);
}

const SECONDS_PER_MINUTE: u64 = 60;

const SECONDS_PER_HOUR: u64 = 3_600;

const SECONDS_PER_DAY: u64 = 86_400;

fn checked_div_u64(value: u64, divisor: u64) -> u64 {
    value.checked_div(divisor).unwrap_or_default()
}

fn checked_rem_u64(value: u64, divisor: u64) -> u64 {
    value.checked_rem(divisor).unwrap_or_default()
}

pub(crate) fn format_duration_compact(secs: i64) -> String {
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

pub(crate) fn format_local_timestamp(rfc3339: &str) -> String {
    parse_timestamp(rfc3339).map_or_else(
        || rfc3339.to_owned(),
        |dt| dt.format("%Y-%m-%d %H:%M").to_string(),
    )
}

pub(crate) fn write_autonomy_section(
    out: &mut impl Write,
    autonomy: &serde_json::Value,
    width: usize,
) {
    write_section_header(out, "autonomy", "", width);

    let mut rows = Rows::new();
    add_autonomy_rows(&mut rows, autonomy);
    rows.write(out);
    if has_recent_events(autonomy) {
        _ = writeln!(out);
        write_autonomy_events(out, autonomy);
    }
}

pub(crate) fn add_autonomy_rows(rows: &mut Rows, autonomy: &serde_json::Value) {
    if let Some(secs) = autonomy["seconds_since_user"].as_i64() {
        let abs_label = autonomy["last_user_at"]
            .as_str()
            .map(format_local_timestamp)
            .unwrap_or_default();
        let rel = format!("{} ago", format_duration_compact(secs));
        let detail = if abs_label.is_empty() {
            rel
        } else {
            format!("{rel}  ({abs_label})")
        };
        rows.add("last active", &detail);
    }

    let state = autonomy["state"].as_str().unwrap_or("Active");
    if state.eq_ignore_ascii_case("dormant") {
        rows.add("wakes", "dormant \u{2014} waiting for you");
        return;
    }
    let wakes = autonomy["wakes_without_user"].as_u64().unwrap_or(0);
    let most = autonomy["dormant_after_wakes"].as_u64().unwrap_or(0);
    let left = most.saturating_sub(wakes);
    rows.add(
        "wakes",
        &format!("{left} of {most} left before going dormant"),
    );
}

fn recent_events(autonomy: &serde_json::Value) -> Vec<serde_json::Value> {
    autonomy
        .get("recent_events")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter(|event| event["kind"].as_str() != Some("tool_use"))
        .cloned()
        .collect()
}

pub(crate) fn has_recent_events(autonomy: &serde_json::Value) -> bool {
    !recent_events(autonomy).is_empty()
}

pub(crate) fn write_autonomy_events(out: &mut impl Write, autonomy: &serde_json::Value) {
    let events = recent_events(autonomy);
    if events.is_empty() {
        return;
    }

    paint(out, Tone::Muted, "  Recent events:");
    _ = writeln!(out);
    let mut prev_date: Option<String> = None;
    for event in events.iter().rev() {
        let ts = event["timestamp"].as_str().unwrap_or("");
        let kind = event["kind"].as_str().unwrap_or("?");
        let detail = event["detail"].as_str().unwrap_or("");
        let time_str = parse_timestamp(ts).map_or_else(
            || ts.chars().take(8).collect(),
            |dt| {
                let formatted = format_time(&dt, prev_date.as_deref());
                prev_date = Some(dt.format("%Y-%m-%d").to_string());
                formatted
            },
        );
        let kind_color = match kind {
            "tick_fired" => Tone::Active,
            "message_sent" | "wake" => Tone::Good,
            "message_skipped" => Tone::Muted,
            "dormant" | "call_failed" => COLOR_ERROR,
            "dormant_ping" => Tone::Thinking,
            "timeout" | "budget_paused" => Tone::Warn,
            _ => Tone::Heading,
        };
        paint(out, Tone::Muted, &format!("    {time_str:<16}"));
        paint(out, kind_color, &format!("{kind:<17}"));
        _ = writeln!(out, "{detail}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows(autonomy: &serde_json::Value) -> Vec<String> {
        crate::output::set_color_enabled(false);
        let mut out = Vec::new();
        write_autonomy_section(&mut out, autonomy, 40);
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .skip(1)
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect()
    }

    #[test]
    fn last_active_counts_in_the_largest_two_units_that_fit() {
        let last_active = |seconds: i64| {
            rows(&json!({ "seconds_since_user": seconds, "state": "Dormant" }))
                .first()
                .cloned()
                .unwrap_or_default()
        };
        for (seconds, shown) in [
            (0, "0s"),
            (59, "59s"),
            (60, "1m"),
            (3599, "59m"),
            (3600, "1h 0m"),
            (86_399, "23h 59m"),
            (86_400, "1d 0h"),
            (90_061, "1d 1h"),
            (-61, "-1m"),
        ] {
            assert_eq!(
                last_active(seconds),
                format!("last active {shown} ago"),
                "{seconds} seconds"
            );
        }
    }

    #[test]
    fn an_active_character_shows_how_many_wakes_it_has_left_before_going_dormant() {
        let active = json!({ "state": "Active", "wakes_without_user": 1, "dormant_after_wakes": 3, "recent_events": [] });
        assert_eq!(rows(&active), ["wakes 2 of 3 left before going dormant"]);
        let spent = json!({ "state": "Active", "wakes_without_user": 5, "dormant_after_wakes": 3, "recent_events": [] });
        assert_eq!(rows(&spent), ["wakes 0 of 3 left before going dormant"]);
    }

    fn painted(tone: Tone, text: &str) -> String {
        let mut out = Vec::new();
        paint(&mut out, tone, text);
        String::from_utf8(out).unwrap_or_default()
    }

    #[test]
    fn recent_events_are_listed_with_each_kind_in_its_own_colour() {
        crate::output::set_color_enabled(true);
        let kinds = [
            ("tick_fired", Tone::Active),
            ("message_sent", Tone::Good),
            ("wake", Tone::Good),
            ("message_skipped", Tone::Muted),
            ("dormant", COLOR_ERROR),
            ("call_failed", COLOR_ERROR),
            ("dormant_ping", Tone::Thinking),
            ("timeout", Tone::Warn),
            ("budget_paused", Tone::Warn),
            ("recap_written", Tone::Heading),
        ];
        let events: Vec<_> = kinds
            .iter()
            .map(|(kind, _)| json!({ "timestamp": "2026-11-17T09:00:00Z", "kind": kind, "detail": "d" }))
            .collect();
        let mut out = Vec::new();
        write_autonomy_events(&mut out, &json!({ "recent_events": events }));
        let text = String::from_utf8(out).unwrap_or_default();
        for (kind, tone) in kinds {
            assert!(
                text.contains(&painted(tone, &format!("{kind:<17}"))),
                "{kind} in {text:?}"
            );
        }
    }

    #[test]
    fn a_density_is_drawn_as_one_of_eight_rising_blocks_or_a_shade_when_next_to_nothing() {
        for (density, block) in [
            (0.0, '\u{2591}'),
            (0.049, '\u{2591}'),
            (0.05, '\u{2581}'),
            (1.0 / 7.0, '\u{2582}'),
            (2.0 / 7.0, '\u{2583}'),
            (3.0 / 7.0, '\u{2584}'),
            (4.0 / 7.0, '\u{2585}'),
            (5.0 / 7.0, '\u{2586}'),
            (6.0 / 7.0, '\u{2587}'),
            (1.0, '\u{2588}'),
            (1.5, '\u{2588}'),
            (0.5, '\u{2585}'),
        ] {
            assert_eq!(density_to_block(density), block, "{density}");
        }
    }

    fn activity(histogram: &[u64], classes: &[&str], messages: u64) -> Vec<String> {
        let mut out = Vec::new();
        write_activity_section(
            &mut out,
            &json!({
                "hour_histogram": histogram, "hour_classifications": classes, "message_count": messages,
                "has_sufficient_heatmap": true, "engagement_score": 0.75, "sessions_per_day": 2.5,
            }),
            40,
        );
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn spread() -> Vec<u64> {
        let mut histogram = vec![0_u64; 24];
        for (hour, count) in [(1, 1), (2, 2), (3, 4), (4, 8)] {
            if let Some(slot) = histogram.get_mut(hour) {
                *slot = count;
            }
        }
        histogram
    }

    #[test]
    fn the_activity_heatmap_draws_each_hour_on_a_log_scale_of_the_busiest_hour() {
        crate::output::set_color_enabled(false);
        assert_eq!(
            activity(&spread(), &["normal"; 24], 3),
            [
                format!("\u{2500}\u{2500} activity {}", "\u{2500}".repeat(28)),
                format!(
                    "{:15}\u{2591}\u{2583}\u{2585}\u{2586}\u{2588}{}",
                    "",
                    "\u{2591}".repeat(19)
                ),
                "               0  3  6  9  12 15 18 21".to_owned(),
                "  engagement   0.75 \u{00b7} 2.5 sessions/day \u{00b7} 3 messages".to_owned(),
                String::new(),
            ]
        );
        assert_eq!(
            activity(&[0; 24], &["normal"; 24], 1),
            [
                format!("\u{2500}\u{2500} activity {}", "\u{2500}".repeat(28)),
                format!("{:15}{}", "", "\u{2591}".repeat(24)),
                "               0  3  6  9  12 15 18 21".to_owned(),
                "  engagement   0.75 \u{00b7} 2.5 sessions/day \u{00b7} 1 message".to_owned(),
                String::new(),
            ]
        );
    }

    #[test]
    fn the_activity_heatmap_colours_peak_hours_and_mutes_quiet_ones() {
        crate::output::set_color_enabled(true);
        let mut classes = ["normal"; 24];
        classes[3] = "peak";
        classes[5] = "trough";
        let drawn = activity(&spread(), &classes, 3).join("\n");
        let blocks =
            |class: &str, block: char| painted(classification_color(class), &block.to_string());
        let expected: String = spread()
            .iter()
            .zip(classes)
            .zip(
                ['\u{2591}', '\u{2583}', '\u{2585}', '\u{2586}', '\u{2588}']
                    .into_iter()
                    .chain(std::iter::repeat('\u{2591}')),
            )
            .map(|((_, class), block)| blocks(class, block))
            .collect();
        assert!(drawn.contains(&expected), "{drawn:?}");
        assert_eq!(classification_color("peak"), Tone::Active);
        assert_eq!(classification_color("trough"), Tone::Muted);
        assert_eq!(classification_color("normal"), Tone::Heading);
    }

    #[test]
    fn activity_with_no_messages_or_a_malformed_day_says_so_or_shows_nothing() {
        crate::output::set_color_enabled(false);
        assert_eq!(
            activity(&spread(), &["normal"; 24], 0),
            [
                format!("\u{2500}\u{2500} activity {}", "\u{2500}".repeat(28)),
                "  nothing recorded yet \u{00b7} activity is learned from your messages".to_owned(),
                String::new(),
            ]
        );
        assert!(activity(spread().get(..23).unwrap_or_default(), &["normal"; 24], 3).is_empty());
        assert!(activity(&spread(), &["normal"; 23], 3).is_empty());
    }

    #[test]
    fn the_autonomy_section_lists_recent_events_after_its_rows() {
        assert_eq!(
            rows(&json!({ "state": "Dormant", "recent_events": [
                { "timestamp": "earlier", "kind": "wake", "detail": "woke up" },
                { "timestamp": "earlier", "kind": "tool_use", "detail": "read a file" },
            ] })),
            [
                "wakes dormant \u{2014} waiting for you",
                "",
                "Recent events:",
                "earlier wake woke up"
            ]
        );
        assert_eq!(
            rows(&json!({ "state": "Dormant", "recent_events": [
                { "timestamp": "earlier", "kind": "tool_use", "detail": "read a file" },
            ] })),
            ["wakes dormant \u{2014} waiting for you"]
        );
    }

    #[test]
    fn a_dormant_character_is_shown_as_waiting_for_the_user() {
        let dormant = json!({ "state": "Dormant", "wakes_without_user": 3, "dormant_after_wakes": 3, "recent_events": [] });
        assert_eq!(rows(&dormant), ["wakes dormant \u{2014} waiting for you"]);
    }
}
