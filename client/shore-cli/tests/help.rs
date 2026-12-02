#![cfg(test)]

mod support;

use serde_json::json;

use support::{asked, printed, sent};

#[test]
fn shore_with_no_command_prints_its_help_and_asks_the_daemon_nothing() {
    let (help, _help_frames) = asked(json!({}), &["--help"]);
    assert!(help.status.success(), "{help:?}");
    assert!(
        printed(&help).contains("Usage: shore [OPTIONS] [COMMAND]"),
        "{}",
        printed(&help)
    );
    for leading in [&[][..], &["--character", "ada", "--thread", "main"][..]] {
        let (bare, frames) = asked(json!({}), leading);
        assert!(bare.status.success(), "{bare:?}");
        assert_eq!(printed(&bare), printed(&help), "after {leading:?}");
        assert_eq!(sent(&frames), [], "after {leading:?}");
    }
}

#[test]
fn shore_help_ends_by_saying_what_the_words_it_uses_mean() {
    let (help, _frames) = asked(json!({}), &["--help"]);
    let text = printed(&help);
    assert!(
        text.contains(
            "\nWords Shore uses:\n  compact, segment  Compacting moves a thread's older turns"
        ),
        "{text}"
    );
    for word in ["  wake  ", "  dormant  ", "  prompt files  "] {
        assert!(text.contains(word), "{word:?} in {text}");
    }
    assert!(
        text.ends_with("  subagent          A separate model the character can hand a task to."),
        "{text}"
    );
}

#[test]
fn shore_help_lists_its_commands_in_groups_with_the_first_line_of_what_each_does() {
    let (help, _frames) = asked(json!({}), &["--help"]);
    let text = printed(&help);
    assert!(
        text.contains(
            "\n\nConversation:\n  msg          Send or change messages\n  log          Show the conversation\n\nMaintenance:\n"
        ),
        "{text}"
    );
    let listing = text
        .split_once("\nConversation:")
        .and_then(|(_, rest)| rest.split_once("\nOptions:"))
        .map(|(listing, _)| format!("Conversation:{listing}"))
        .unwrap_or_default();
    let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
    for line in listing.lines().filter(|line| !line.is_empty()) {
        if let Some(heading) = line.strip_suffix(':') {
            groups.push((heading, Vec::new()));
        } else if let Some((_, names)) = groups.last_mut() {
            let mut words = line.split_whitespace();
            names.push(words.next().unwrap_or_default());
            assert!(words.next().is_some(), "{line:?} says what it does");
        } else {
        }
    }
    assert_eq!(
        groups,
        [
            ("Conversation", vec!["msg", "log"]),
            (
                "Maintenance",
                vec!["compact", "segments", "export", "import"]
            ),
            (
                "Configuration",
                vec!["character", "thread", "model", "provider", "config"]
            ),
            ("Inspection", vec!["status", "usage", "trace"]),
            ("Shell", vec!["completions"]),
            ("Signing in", vec!["sign-in", "devices"]),
            ("Advanced", vec!["debug"]),
        ]
    );
    assert!(!text.contains("Commands:"), "{text}");
}
