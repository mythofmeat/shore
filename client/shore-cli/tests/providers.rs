#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{asked, printed, sent};

fn lines(output: &Output) -> Vec<String> {
    assert!(output.status.success(), "{output:?}");
    printed(output)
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

fn provider(name: &str, enabled: bool) -> Value {
    json!({
        "name": name, "enabled": enabled, "sdk": "openai", "base_url": null, "discovery_enabled": false,
        "keys": [], "ignore_models": [], "subscription": false, "no_auth": true, "selection": "order",
        "pinned": null, "credentials": [],
        "cache": { "present": true, "models": 12, "visible": 10, "hidden": 2, "fetched_at": "2026-11-24T00:00:00Z" },
    })
}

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

#[test]
fn the_provider_list_shows_each_provider_and_how_much_of_its_catalog_is_shown() {
    let (output, frames) = asked(
        json!({ "providers": [provider("openrouter", true), provider("local", false)] }),
        &["provider"],
    );
    assert_eq!(
        lines(&output),
        [
            "\u{2500}\u{2500} providers",
            "\u{2713} openrouter openai",
            "keys none needed",
            "catalog 10 shown of 12",
            "",
            "\u{00b7} local openai",
            "keys none needed",
            "catalog 10 shown of 12",
        ]
    );
    assert_eq!(sent(&frames), [(Some("list_providers"), Some(&json!({})))]);
}

#[test]
fn a_provider_s_models_are_listed_with_how_many_more_are_hidden() {
    let discovered = |id: &str, included: bool| {
        json!({
            "source": "discovered", "model_id": id, "display_name": null, "sdk": "openai", "owned_by": null,
            "context_length": null, "max_output_tokens": null, "supports_tools": null, "supports_images": null,
            "supports_reasoning": null, "supports_prompt_cache": null, "subscription_included": included,
            "discovered_at": "2026-11-24T00:00:00Z",
        })
    };
    let (output, frames) = asked(
        json!({
            "provider": "openrouter", "discovered": [discovered("llama-3", true)], "hidden": [discovered("old", false)],
            "static": [], "include_hidden": false, "cache": { "fetched_at": null, "model_count": 2 },
        }),
        &["provider", "models", "openrouter"],
    );
    assert_eq!(
        lines(&output),
        [
            "\u{2500}\u{2500} provider models \u{00b7} openrouter",
            "MODEL ID NAME SUBSCRIPTION",
            "llama-3 included",
            "",
            "1 hidden \u{00b7} --all to include",
        ]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("list_provider_models"),
            Some(&json!({ "provider": "openrouter", "include_hidden": false }))
        )]
    );
}

#[test]
fn adding_a_provider_without_a_name_lists_the_ones_shore_knows() {
    let (output, frames) = asked(
        json!({
            "presets": [{ "name": "openrouter", "sdk": "openai", "base_url": null, "credential_kind": "api_key", "api_key_env": "OPENROUTER_API_KEY", "discover": true, "configured": false }],
            "sdks": ["openai"],
        }),
        &["provider", "add"],
    );
    let shown = lines(&output);
    assert_eq!(
        shown.get(..2),
        Some(
            &[
                "\u{2500}\u{2500} known providers".to_owned(),
                "openrouter openai \u{00b7} key in $OPENROUTER_API_KEY".to_owned(),
            ][..]
        ),
        "{shown:?}"
    );
    assert_eq!(
        sent(&frames),
        [(Some("provider_presets"), Some(&json!({})))]
    );
}

#[test]
fn disabling_a_provider_says_so_and_shows_it_switched_off() {
    let (output, frames) = asked(
        json!({ "provider": provider("openrouter", false), "message": "Disabled openrouter.", "file": "/cfg/providers.toml" }),
        &["provider", "openrouter", "disable"],
    );
    let shown = lines(&output);
    assert_eq!(
        shown.get(..4),
        Some(
            &[
                "Disabled openrouter.".to_owned(),
                String::new(),
                "\u{2500}\u{2500} provider \u{00b7} openrouter".to_owned(),
                "\u{00b7} openrouter openai".to_owned(),
            ][..]
        ),
        "{shown:?}"
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("update_provider"),
            Some(&json!({ "provider": "openrouter", "enabled": false }))
        )]
    );
}

#[test]
fn removing_a_provider_says_what_went_with_it() {
    let (output, frames) = asked(
        json!({ "provider": "openrouter", "keys_removed": 2, "limits_removed": 0, "file": "/cfg/providers.toml" }),
        &["provider", "openrouter", "remove", "--yes"],
    );
    assert_eq!(
        lines(&output),
        ["Removed provider openrouter with its 2 stored keys from /cfg/providers.toml."]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("remove_provider"),
            Some(&json!({ "provider": "openrouter" }))
        )]
    );
}

#[test]
fn testing_a_key_says_whether_it_works() {
    let (output, frames) = asked(
        json!({ "provider": "openrouter", "credential": "work", "ok": false, "standing": "invalid", "detail": "401 unauthorized", "model_count": null }),
        &["provider", "openrouter", "auth", "work", "--test"],
    );
    assert_eq!(
        lines(&output),
        ["! openrouter work rejected 401 unauthorized"]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("test_credential"),
            Some(&json!({ "provider": "openrouter", "credential": "work" }))
        )]
    );
}

#[test]
fn refreshing_one_provider_says_how_many_models_it_found() {
    let (output, frames) = asked(
        json!({ "provider": "openrouter", "model_count": 12, "fetched_at": "2026-11-24T00:00:00Z", "cache_path": "/cache/openrouter.json" }),
        &["provider", "refresh", "openrouter"],
    );
    assert_eq!(
        lines(&output),
        ["Refreshed openrouter: 12 models (fetched 2026-11-24T00:00:00Z)"]
    );
    assert_eq!(
        sent(&frames),
        [(
            Some("refresh_provider_models"),
            Some(&json!({ "provider": "openrouter" }))
        )]
    );
}

#[test]
fn refreshing_every_provider_with_none_skipped_lists_no_skipped_section() {
    let (output, _frames) = asked(
        json!({
            "results": [{ "ok": true, "provider": "anthropic", "model_count": 3, "fetched_at": "2026-11-24T00:00:00Z", "cache_path": "/cache/anthropic.json" }],
            "skipped": [],
        }),
        &["provider", "refresh"],
    );
    assert_eq!(
        lines(&output),
        [
            "\u{2500}\u{2500} Provider refresh (all)",
            "ok anthropic: 3 models (fetched 2026-11-24T00:00:00Z)",
            "",
            "Refreshed 1 provider(s); 0 failed.",
        ]
    );
}
