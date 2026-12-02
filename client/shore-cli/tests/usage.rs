#![cfg(test)]

mod support;

use serde_json::json;

use support::{asked, printed, sent};

#[test]
fn usage_as_csv_prints_the_daemon_s_rows_as_they_are() {
    let (output, frames) = asked(
        json!({ "mode": "csv", "data": "ts,model,cost\n2026-11-20,opus,1.25\n" }),
        &["usage", "export"],
    );
    assert!(output.status.success(), "{output:?}");
    assert_eq!(printed(&output), "ts,model,cost\n2026-11-20,opus,1.25");
    assert_eq!(
        sent(&frames).first().map(|(name, _)| *name),
        Some(Some("usage"))
    );
}
