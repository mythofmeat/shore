#![cfg(test)]

mod support;

use serde_json::{Value, json};

use support::{asked, printed, sent};

#[test]
fn stop_asks_the_daemon_to_stop_everything_and_says_since_when_and_how_to_start_again() {
    let (output, frames) = asked(
        json!({ "halted": true, "since": "this morning" }),
        &["stop"],
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "Stopped since this morning. Shore calls no model and starts no wake or trigger check until `shore resume`."
    );
    assert_eq!(
        sent(&frames),
        [(Some("halt"), Some(&json!({ "on": true })))]
    );
}

#[test]
fn resume_asks_the_daemon_to_start_again_and_json_prints_what_it_answered() {
    let (output, frames) = asked(json!({ "halted": false }), &["resume"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        printed(&output),
        "Running. Shore may call models and start wakes and trigger checks again."
    );
    assert_eq!(
        sent(&frames),
        [(Some("halt"), Some(&json!({ "on": false })))]
    );

    let (raw, _asked) = asked(
        json!({ "halted": true, "since": "this morning" }),
        &["stop", "--json"],
    );
    assert_eq!(
        serde_json::from_str::<Value>(&printed(&raw)).unwrap(),
        json!({ "halted": true, "since": "this morning" })
    );
}
