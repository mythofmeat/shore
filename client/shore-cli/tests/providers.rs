#![cfg(test)]

mod support;

use serde_json::json;

use support::{asked, printed, sent};

#[test]
fn refreshing_every_provider_prints_each_one_refreshed_or_not() {
    let (output, frames) = asked(
        json!({
            "results": [
                { "ok": true, "provider": "anthropic", "model_count": 3, "fetched_at": "2026-11-24T00:00:00Z", "cache_path": "/cache/anthropic.json" },
                { "ok": false, "provider": "openrouter", "error": "timed out" }
            ],
            "skipped": [{ "provider": "nanogpt", "reason": "disabled" }]
        }),
        &["provider", "refresh"],
    );
    assert!(output.status.success(), "{output:?}");
    let shown = printed(&output);
    assert!(
        shown.contains("Provider refresh")
            && shown.contains("anthropic: 3 models (fetched 2026-11-24T00:00:00Z)")
            && shown.contains("openrouter")
            && shown.contains("timed out"),
        "{shown}"
    );
    assert_eq!(
        sent(&frames),
        [(Some("refresh_all_provider_models"), Some(&json!({})))]
    );
}

#[test]
fn a_key_used_to_the_exclusion_of_the_others_is_marked_only_this_key() {
    let credential = json!({
        "name": "work", "kind": "api_key", "enabled": true, "standing": "works", "detail": null, "hint": "sk-…abcd",
        "env": null, "checked_at": null, "pinned": true, "in_use": true, "warn_on_fallback": false, "limit": null,
        "usage": null, "windows": [],
    });
    let (output, _frames) = asked(
        json!({
            "name": "anthropic", "enabled": true, "sdk": "anthropic", "base_url": null, "discovery_enabled": true,
            "keys": [], "ignore_models": [], "subscription": false, "no_auth": false, "selection": "order",
            "pinned": "work", "credentials": [credential],
            "cache": { "present": false, "models": 0, "visible": 0, "hidden": 0, "fetched_at": null },
        }),
        &["provider", "anthropic"],
    );
    assert!(output.status.success(), "{output:?}");
    let shown = printed(&output);
    assert!(shown.contains("stored sk-…abcd"), "{shown}");
    assert!(shown.contains("only this key"), "{shown}");
}
