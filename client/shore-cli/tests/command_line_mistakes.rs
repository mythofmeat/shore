#![cfg(test)]

mod support;

use serde_json::json;

use support::{asked, sent};

fn refused(args: &[&str]) -> Vec<String> {
    let (output, frames) = asked(json!({}), args);
    assert!(!output.status.success(), "{args:?}: {output:?}");
    assert_eq!(sent(&frames), [], "{args:?}");
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .map(str::to_owned)
        .collect()
}

#[test]
fn a_name_given_straight_after_a_command_that_lists_says_to_select_it_with_use() {
    assert_eq!(
        refused(&["thread", "garden"]),
        [
            "error: select a name with `shore thread use`",
            "",
            "  shore thread use garden",
        ]
    );
    assert_eq!(
        refused(&["character", "bo"]),
        [
            "error: select a name with `shore character use`",
            "",
            "  shore character use bo",
        ]
    );
}

#[test]
fn a_listing_verb_after_a_command_that_already_lists_says_the_bare_command_is_the_listing() {
    assert_eq!(
        refused(&["model", "ls"]),
        [
            "error: `shore model` has no `ls` \u{2014} it is already the listing",
            "",
            "  shore model",
        ]
    );
}

#[test]
fn a_leading_option_given_after_the_command_says_it_has_to_come_first() {
    for (spelled, named) in [
        ("--character", "--character"),
        ("-c", "--character"),
        ("--thread", "--thread"),
        ("-t", "--thread"),
    ] {
        assert_eq!(
            refused(&["status", spelled, "ada"]),
            [
                format!("error: {named} has to come before the command"),
                String::new(),
                format!("  shore {named} <value> <command>"),
            ],
            "{spelled}"
        );
    }
}

#[test]
fn a_model_target_whose_value_is_separated_by_a_space_says_to_join_it_with_an_equals_sign() {
    for (args, flag, value) in [
        (
            &["model", "use", "--background", "wake"][..],
            "--background",
            "wake",
        ),
        (
            &["model", "use", "opus", "--subagent", "researcher"][..],
            "--subagent",
            "researcher",
        ),
        (
            &["model", "info", "opus", "--subagent", "researcher"][..],
            "--subagent",
            "researcher",
        ),
        (
            &[
                "model",
                "setting",
                "temperature",
                "0.5",
                "--subagent",
                "researcher",
            ][..],
            "--subagent",
            "researcher",
        ),
        (
            &[
                "model",
                "setting",
                "temperature",
                "--reset",
                "--subagent",
                "researcher",
            ][..],
            "--subagent",
            "researcher",
        ),
        (
            &["model", "reset", "--subagent", "researcher"][..],
            "--subagent",
            "researcher",
        ),
    ] {
        assert_eq!(
            refused(args),
            [
                format!("error: {flag} takes its value with an ="),
                String::new(),
                format!("  {flag}={value}"),
                String::new(),
                format!("  bare {flag} means all of them"),
            ],
            "{args:?}"
        );
    }
}

#[test]
fn a_bare_model_target_followed_by_the_words_the_command_takes_goes_to_the_daemon() {
    for (args, op, sent_args) in [
        (
            &["model", "info", "--subagent", "wake"][..],
            "model_info",
            json!({ "name": "wake", "subagent": "all" }),
        ),
        (
            &[
                "model",
                "setting",
                "temperature",
                "--subagent",
                "researcher",
            ][..],
            "set_model_setting",
            json!({ "key": "temperature", "value": "researcher", "scope": "character", "subagent": "all" }),
        ),
        (
            &["thread", "pins", "garden"][..],
            "thread_pins",
            json!({ "name": "garden", "pins": [] }),
        ),
    ] {
        let (_output, frames) = asked(json!({}), args);
        assert_eq!(sent(&frames), [(Some(op), Some(&sent_args))], "{args:?}");
    }
}
