use std::io::Write;

use serde_json::Value;

use super::vocab::{Mark, Rows, Tone, blank, empty, section, warning};

fn text<'value>(row: &'value Value, key: &str) -> &'value str {
    row.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn list(row: &Value, key: &str) -> Vec<String> {
    row.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn rows_of<'data>(data: &'data Value, key: &str) -> &'data [Value] {
    data.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn quoted_subject(warning_text: &str) -> Option<&str> {
    let after = warning_text.split_once('\'')?.1;
    after.split_once('\'').map(|(subject, _)| subject)
}

fn warnings_for<'text>(warnings: &'text [String], subject: &str) -> Vec<&'text str> {
    warnings
        .iter()
        .filter(|w| quoted_subject(w) == Some(subject))
        .map(String::as_str)
        .collect()
}

fn unattached<'text>(warnings: &'text [String], subjects: &[String]) -> Vec<&'text str> {
    warnings
        .iter()
        .filter(|w| quoted_subject(w).is_none_or(|subject| !subjects.iter().any(|s| s == subject)))
        .map(String::as_str)
        .collect()
}

fn all_warnings(data: &Value) -> Vec<String> {
    data.get("warnings")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn write_tools<W: Write>(out: &mut W, data: &Value) {
    let warnings = all_warnings(data);

    section(out, "tools", None);
    let tools = rows_of(data, "tools");
    if tools.is_empty() {
        empty(out, "no tools registered");
    } else {
        let mut rows = Rows::new();
        for tool in tools {
            let name = text(tool, "tool");
            let on = flag(tool, "main");
            let owners = list(tool, "subagents");
            let mark = if on { Mark::On } else { Mark::Off };
            let tone = if on { Tone::Plain } else { Tone::Muted };
            rows.add_marked(mark, name, &owners.join(", "), tone);
        }
        rows.write(out);
    }

    let subagents = rows_of(data, "subagents");
    let mut names: Vec<String> = Vec::new();
    if !subagents.is_empty() {
        blank(out);
        section(out, "subagents", None);
        let mut rows = Rows::new();
        for sub in subagents {
            let name = text(sub, "name");
            names.push(name.to_owned());
            let on = flag(sub, "enabled");
            let broken = !warnings_for(&warnings, name).is_empty();
            let mark = if broken {
                Mark::Warn
            } else if on {
                Mark::On
            } else {
                Mark::Off
            };
            let tone = if on { Tone::Plain } else { Tone::Muted };
            rows.add_marked(mark, name, &list(sub, "tools").join(", "), tone);
        }
        rows.write(out);

        for sub in subagents {
            let name = text(sub, "name");
            for text_of in warnings_for(&warnings, name) {
                warning(out, text_of);
            }
        }
    }

    let orphans = unattached(&warnings, &names);
    if !orphans.is_empty() {
        blank(out);
        for text_of in orphans {
            warning(out, text_of);
        }
    }
}

pub(crate) fn print(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_tools(&mut out, data);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(data: &Value) -> String {
        crate::output::set_color_enabled(false);
        let mut out = Vec::new();
        write_tools(&mut out, data);
        String::from_utf8(out).unwrap_or_default()
    }

    fn rule(title: &str) -> String {
        let head = format!("\u{2500}\u{2500} {title} ");
        format!(
            "{head}{}",
            "\u{2500}".repeat(80_usize.saturating_sub(head.chars().count()))
        )
    }

    #[test]
    fn each_tool_and_subagent_is_marked_on_or_off_and_a_warning_sits_under_the_subagent_it_names() {
        let data = serde_json::json!({
            "tools": [
                { "tool": "read", "main": true, "subagents": ["librarian", "scout"] },
                { "tool": "write_file", "main": false, "subagents": [] },
            ],
            "subagents": [
                { "name": "librarian", "enabled": true, "tools": ["read"], "model": null },
                { "name": "scout", "enabled": false, "tools": ["read", "web"], "model": null },
                { "name": "broken", "enabled": true, "tools": [], "model": null },
            ],
            "mcp": [],
            "warnings": [
                "subagent 'broken' names tool 'nope', which doesn't exist",
                "mcp server 'tavily' failed to start",
                "no tool list was found",
            ],
        });
        assert_eq!(
            drawn(&data),
            [
                rule("tools"),
                "  \u{2713} read        librarian, scout".to_owned(),
                "  \u{b7} write_file".to_owned(),
                String::new(),
                rule("subagents"),
                "  \u{2713} librarian  read".to_owned(),
                "  \u{b7} scout      read, web".to_owned(),
                "  ! broken".to_owned(),
                "  ! subagent 'broken' names tool 'nope', which doesn't exist".to_owned(),
                String::new(),
                "  ! mcp server 'tavily' failed to start".to_owned(),
                "  ! no tool list was found".to_owned(),
                String::new(),
            ]
            .join("\n")
        );
    }

    #[test]
    fn with_no_tools_or_subagents_it_says_so_and_still_shows_the_warnings() {
        assert_eq!(
            drawn(&serde_json::json!({
                "tools": [], "subagents": [], "mcp": [],
                "warnings": ["mcp server 'tavily' failed to start"],
            })),
            [
                rule("tools"),
                "  (no tools registered)".to_owned(),
                String::new(),
                "  ! mcp server 'tavily' failed to start".to_owned(),
                String::new(),
            ]
            .join("\n")
        );
        assert_eq!(
            drawn(&serde_json::json!({ "tools": [], "subagents": [], "mcp": [], "warnings": [] })),
            format!("{}\n  (no tools registered)\n", rule("tools"))
        );
    }
}
