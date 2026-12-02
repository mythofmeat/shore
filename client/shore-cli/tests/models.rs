#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::json;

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

#[test]
fn model_info_lists_where_a_model_comes_from_and_how_much_it_holds() {
    let (output, frames) = asked(
        json!({
            "name": "opus", "qualified_name": "anthropic:opus", "category": "chat", "provider_key": "anthropic",
            "sdk": "anthropic", "model_id": "claude-opus-4", "api_key_env": "ANTHROPIC_API_KEY", "base_url": null,
            "max_context_tokens": 200_000, "max_output_tokens": 32_000, "temperature": null, "top_p": null,
            "reasoning_budget_tokens": null, "gemini_thinking_mode": null, "max_tool_rounds": null,
            "reasoning_effort": null, "cache_ttl": null, "cache_keepalive": null, "cache_keepalive_pings": null,
            "reasoning_replay": null, "zai_clear_reasoning": null, "supports_images": null, "openrouter_routing": null,
        }),
        &["model", "info", "opus"],
    );
    assert_eq!(
        lines(&output),
        [
            "\u{2500}\u{2500} anthropic:opus",
            "provider anthropic",
            "model id claude-opus-4",
            "sdk anthropic",
            "base url (unset)",
            "api key env ANTHROPIC_API_KEY",
            "context 200.0K",
            "max output 32.0K",
        ]
    );
    assert_eq!(
        sent(&frames),
        [(Some("model_info"), Some(&json!({ "name": "opus" })))]
    );
}
