use std::io::Write;

use serde_json::Value;

use super::vocab::{Align, Mark, Rows, Table, Tone, blank, count, empty, hidden, note, section};

fn text<'value>(row: &'value Value, key: &str) -> &'value str {
    row.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(row: &Value, key: &str) -> bool {
    row.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn number(row: &Value, key: &str) -> u64 {
    row.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn rows_of<'data>(data: &'data Value, key: &str) -> &'data [Value] {
    data.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn scalar(value: &Value) -> String {
    match value {
        Value::Null => "(unset)".to_owned(),
        Value::String(s) if s.is_empty() => "(unset)".to_owned(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Array(items) => items.iter().map(scalar).collect::<Vec<String>>().join(", "),
        Value::Object(_) => "(table)".to_owned(),
    }
}

fn write_roles<W: Write>(out: &mut W, data: &Value) {
    let roles = rows_of(data, "roles");
    if roles.is_empty() {
        return;
    }
    section(out, "in use", None);
    let mut rows = Rows::new();
    for role in roles {
        let model = text(role, "model");
        let (value, tone) = if model.is_empty() {
            ("(not set)", Tone::Muted)
        } else {
            (model, Tone::Plain)
        };
        rows.add_noted(
            &super::role_label(text(role, "role")),
            value,
            text(role, "source"),
            tone,
        );
    }
    rows.write(out);
    blank(out);
}

fn model_rows(models: &[&Value], active: &str) -> Rows {
    let mut rows = Rows::new();
    for model in models {
        let name = text(model, "name");
        let is_active = !active.is_empty() && text(model, "qualified_name") == active;
        let mark = if is_active { Mark::Active } else { Mark::None };
        let tone = if is_active { Tone::Active } else { Tone::Plain };
        rows.add_marked(mark, name, text(model, "provider"), tone);
    }
    rows
}

pub(crate) fn write_model_list<W: Write>(out: &mut W, data: &Value) {
    write_roles(out, data);
    let favorites_only = flag(data, "favorites_only");
    let active = text(data, "active");
    let models = super::models_by_provider(data);
    let (favorites, rest): (Vec<&Value>, Vec<&Value>) =
        models.iter().partition(|model| flag(model, "favorite"));

    if !favorites.is_empty() {
        section(out, "favorites", None);
        model_rows(&favorites, active).write(out);
        if !favorites_only {
            blank(out);
        }
    }

    if favorites_only {
        if favorites.is_empty() {
            section(out, "favorites", None);
            empty(out, "none yet \u{00b7} shore model fav <name>");
        }
        return;
    }

    section(out, "models", None);
    if rest.is_empty() {
        let why = if favorites.is_empty() {
            "no models available"
        } else {
            "nothing outside favorites"
        };
        empty(out, why);
    } else {
        model_rows(&rest, active).write(out);
    }

    let hidden_count = usize::try_from(number(data, "hidden_count")).unwrap_or(0);
    if !flag(data, "include_hidden") && hidden_count > 0 {
        blank(out);
        hidden(out, hidden_count, "--all");
    }
}

pub(crate) fn write_model_info<W: Write>(out: &mut W, data: &Value) {
    section(out, text(data, "qualified_name"), None);
    let mut rows = Rows::new();
    for (label, key) in [
        ("provider", "provider_key"),
        ("model id", "model_id"),
        ("sdk", "sdk"),
        ("base url", "base_url"),
        ("api key env", "api_key_env"),
    ] {
        if let Some(value) = data.get(key) {
            rows.add(label, &scalar(value));
        }
    }
    let context = number(data, "max_context_tokens");
    if context > 0 {
        rows.add("context", &count(context));
    }
    let output = number(data, "max_output_tokens");
    if output > 0 {
        rows.add("max output", &count(output));
    }
    rows.write(out);
}

fn source_of(key: &str, data: &Value) -> (&'static str, Tone) {
    let character = data.get("saved_character").and_then(|s| s.get(key));
    if character.is_some_and(|v| !v.is_null()) {
        return ("character", Tone::Active);
    }
    let global = data.get("saved_global").and_then(|s| s.get(key));
    if global.is_some_and(|v| !v.is_null()) {
        return ("global", Tone::Plain);
    }
    ("default", Tone::Muted)
}

fn write_saved_settings<W: Write>(out: &mut W, settings: &[Value]) {
    let mut rows = Rows::at_depth(2);
    for saved in settings {
        rows.add_noted(
            text(saved, "key"),
            &scalar(saved.get("value").unwrap_or(&Value::Null)),
            text(saved, "scope"),
            Tone::Plain,
        );
    }
    rows.write(out);
}

fn write_overview_role<W: Write>(out: &mut W, role: &Value) {
    let settings = rows_of(role, "settings");
    let tuned = !settings.is_empty();

    let mut head = Rows::new();
    head.add_marked(
        if tuned { Mark::Active } else { Mark::Off },
        &super::role_label(text(role, "role")),
        super::abbreviate_model(text(role, "model")),
        if tuned { Tone::Plain } else { Tone::Muted },
    );
    head.write(out);

    let mut rows = Rows::at_depth(1);
    let source = text(role, "source");
    if !source.is_empty() {
        rows.add("from", source);
    }
    rows.add_toned(
        "target",
        &format!("shore model setting {}", text(role, "flag")),
        Tone::Muted,
    );
    if let Some(problem) = role.get("error").and_then(Value::as_str) {
        rows.add_toned("unresolved", problem, Tone::Bad);
    }
    rows.write(out);

    if tuned {
        write_saved_settings(out, settings);
    }
}

fn write_settings_overview<W: Write>(out: &mut W, data: &Value) {
    let character = data.get("character").and_then(Value::as_str);
    section(out, "model settings", character);

    let roles = rows_of(data, "roles");
    if roles.is_empty() {
        empty(out, "nothing resolves to a model yet");
        return;
    }
    for (index, role) in roles.iter().enumerate() {
        if index > 0 {
            blank(out);
        }
        write_overview_role(out, role);
    }

    let inherited = number(data, "inherited_count");
    blank(out);
    if inherited > 0 {
        note(
            out,
            &format!("{inherited} more role(s) inherit and are tuned by nothing, not shown"),
        );
    }
    note(out, "add a target flag to see or set just one of these");
}

pub(crate) fn write_model_settings<W: Write>(out: &mut W, data: &Value) {
    if flag(data, "overview") {
        write_settings_overview(out, data);
        return;
    }
    section(out, "model settings", Some(text(data, "model")));
    let Some(schema) = data.get("setting_schema").and_then(Value::as_array) else {
        empty(out, "daemon returned invalid model settings");
        return;
    };
    let Some(effective) = data.get("effective_sampler").and_then(Value::as_object) else {
        empty(out, "no settings available");
        return;
    };
    let honored = |key: &str| -> bool {
        schema
            .iter()
            .find(|entry| entry.get("key").and_then(Value::as_str) == Some(key))
            .and_then(|entry| entry.get("applicability"))
            .and_then(Value::as_str)
            .is_some_and(|state| state == "always" || state == "honored")
    };
    let mut table = Table::new(
        &["setting", "value", "from"],
        &[Align::Left, Align::Left, Align::Left],
    );
    let only = data.get("key").and_then(Value::as_str);
    let mut ignored = 0_usize;
    for (key, value) in effective {
        if only.is_some_and(|wanted| wanted != key) {
            continue;
        }
        let (source, _tone) = source_of(key, data);
        let is_set = !value.is_null() || source != "default";
        if !honored(key) {
            if is_set {
                ignored = ignored.saturating_add(1);
            }
            continue;
        }
        if !is_set {
            continue;
        }
        table.row(&[key.clone(), scalar(value), source.to_owned()]);
    }
    if table.is_empty() {
        empty(
            out,
            only.map_or(
                "nothing set; every value is the built-in default",
                |wanted| {
                    if honored(wanted) {
                        "not set; this one is the built-in default"
                    } else {
                        "set, but this model's sdk ignores it"
                    }
                },
            ),
        );
    } else {
        table.write(out);
        blank(out);
        note(out, "from: character beats global beats default");
        if ignored > 0 {
            note(
                out,
                &format!("{ignored} saved setting(s) this model's sdk ignores, not shown"),
            );
        }
    }
}

pub(crate) fn write_provider_list<W: Write>(out: &mut W, data: &Value) {
    section(out, "providers", None);
    let providers = rows_of(data, "providers");
    if providers.is_empty() {
        empty(
            out,
            "no providers configured; `shore provider add` lists the ones shore knows",
        );
        return;
    }
    for (index, provider) in providers.iter().enumerate() {
        if index > 0 {
            blank(out);
        }
        provider_head(out, provider);
        let mut rows = Rows::at_depth(1);
        let base = text(provider, "base_url");
        if !base.is_empty() {
            rows.add("base url", base);
        }
        let (summary, tone) = credential_summary(provider);
        rows.add_toned(credential_label(provider), &summary, tone);
        if let Some(cache) = data_cache(provider) {
            rows.add("catalog", &cache);
        }
        rows.write(out);
    }
}

fn provider_head<W: Write>(out: &mut W, provider: &Value) {
    let on = flag(provider, "enabled");
    let mut head = Rows::new();
    let discovery = if flag(provider, "discovery_enabled") {
        " \u{00b7} discovery"
    } else {
        ""
    };
    head.add_marked(
        if on { Mark::On } else { Mark::Off },
        text(provider, "name"),
        &format!("{}{discovery}", text(provider, "sdk")),
        if on { Tone::Plain } else { Tone::Muted },
    );
    head.write(out);
}

fn credentials_of(provider: &Value) -> &[Value] {
    rows_of(provider, "credentials")
}

fn credential_label(provider: &Value) -> &'static str {
    if credentials_of(provider)
        .iter()
        .any(|c| text(c, "kind") == "login")
    {
        "logins"
    } else {
        "keys"
    }
}

fn credential_summary(provider: &Value) -> (String, Tone) {
    let credentials = credentials_of(provider);
    if flag(provider, "no_auth") {
        return ("none needed".to_owned(), Tone::Plain);
    }
    let missing: Vec<&str> = credentials
        .iter()
        .filter(|c| flag(c, "enabled") && text(c, "standing") == "missing")
        .map(|c| text(c, "name"))
        .collect();
    let bad: Vec<&str> = credentials
        .iter()
        .filter(|c| flag(c, "enabled") && matches!(text(c, "standing"), "invalid" | "signed_out"))
        .map(|c| text(c, "name"))
        .collect();
    let using = credentials
        .iter()
        .find(|c| flag(c, "in_use"))
        .map(|c| text(c, "name"));
    let mut parts = vec![format!("{}", credentials.len())];
    if let Some(name) = using {
        parts.push(format!("using {name}"));
    }
    if !missing.is_empty() {
        parts.push(format!("{} missing: {}", missing.len(), missing.join(", ")));
    }
    if !bad.is_empty() {
        parts.push(format!("rejected: {}", bad.join(", ")));
    }
    let tone = if !bad.is_empty() || (using.is_none() && !missing.is_empty()) {
        Tone::Warn
    } else {
        Tone::Plain
    };
    (parts.join(" \u{00b7} "), tone)
}

fn standing_words(standing: &str) -> &str {
    match standing {
        "works" => "works",
        "invalid" => "rejected",
        "over_quota" => "over quota",
        "signed_out" => "signed out",
        "missing" => "missing",
        _ => "not checked yet",
    }
}

fn standing_tone(standing: &str) -> Tone {
    match standing {
        "works" => Tone::Good,
        "invalid" | "signed_out" | "missing" => Tone::Bad,
        "over_quota" => Tone::Warn,
        _ => Tone::Muted,
    }
}

fn money(value: f64) -> String {
    format!("${value:.2}")
}

fn credential_value(credential: &Value) -> String {
    let mut parts = Vec::new();
    match text(credential, "kind") {
        "api_key" => parts.push(format!("stored {}", text(credential, "hint"))),
        "env" => {
            let hint = text(credential, "hint");
            parts.push(if hint.is_empty() {
                format!("${}", text(credential, "env"))
            } else {
                format!("${} {hint}", text(credential, "env"))
            });
        }
        "login" => {
            let who = [text(credential, "hint"), text(credential, "plan")]
                .into_iter()
                .filter(|part| !part.is_empty() && *part != text(credential, "name"))
                .collect::<Vec<_>>()
                .join(" \u{00b7} ");
            parts.push(if who.is_empty() {
                "login".to_owned()
            } else {
                format!("login {who}")
            });
        }
        _ => parts.push("no key".to_owned()),
    }
    let standing = text(credential, "standing");
    parts.push(
        if text(credential, "kind") == "login" && standing == "over_quota" {
            "at a limit"
        } else {
            standing_words(standing)
        }
        .to_owned(),
    );
    if !flag(credential, "enabled") {
        parts.push("disabled".to_owned());
    }
    if flag(credential, "pinned") {
        parts.push("only this key".to_owned());
    }
    parts.join(" \u{00b7} ")
}

fn credential_note(credential: &Value) -> String {
    let mut parts = Vec::new();
    let detail = text(credential, "detail");
    let standing = text(credential, "standing");
    if !detail.is_empty() && standing != "works" && detail != standing_words(standing) {
        parts.push(detail.to_owned());
    }
    if let Some(limit) = credential.get("limit").filter(|v| !v.is_null()) {
        let spent = limit
            .get("spent_usd")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let cap = limit.get("cost_usd").and_then(Value::as_f64).unwrap_or(0.0);
        let period = text(limit, "period");
        let at = if flag(limit, "at_limit") {
            " (at limit)"
        } else {
            ""
        };
        parts.push(format!("{} of {}/{period}{at}", money(spent), money(cap)));
    }
    if let Some(usage) = credential.get("usage").filter(|v| !v.is_null()) {
        let calls = number(usage, "calls");
        let cost = usage.get("cost_usd").and_then(Value::as_f64).unwrap_or(0.0);
        parts.push(format!("{} in 30d, {} calls", money(cost), count(calls)));
    }
    parts.join(" \u{00b7} ")
}

pub(crate) fn write_provider_detail<W: Write>(out: &mut W, provider: &Value) {
    section(out, "provider", Some(text(provider, "name")));
    provider_head(out, provider);
    let mut rows = Rows::at_depth(1);
    let base = text(provider, "base_url");
    rows.add(
        "base url",
        if base.is_empty() {
            "(sdk default)"
        } else {
            base
        },
    );
    let ignored = rows_of(provider, "ignore_models")
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    if !ignored.is_empty() {
        rows.add("ignores", &ignored.join(", "));
    }
    if flag(provider, "subscription") {
        rows.add("billing", "subscription");
    }
    let selection = match (text(provider, "selection"), text(provider, "pinned")) {
        (_, pinned) if !pinned.is_empty() => format!("only {pinned}"),
        ("room", _) => "a login with room, preferring the week that resets soonest".to_owned(),
        _ => "first that works, in order".to_owned(),
    };
    rows.add("uses", &selection);
    let why = text(provider, "selection_detail");
    if !why.is_empty() {
        rows.add("right now", why);
    }
    if let Some(cache) = data_cache(provider) {
        rows.add("catalog", &cache);
    }
    rows.write(out);
    blank(out);
    section(out, credential_label(provider), None);
    let credentials = credentials_of(provider);
    if credentials.is_empty() {
        empty(out, "none");
        return;
    }
    let mut keys = Rows::new();
    for credential in credentials {
        let standing = text(credential, "standing");
        let mark = if flag(credential, "in_use") {
            Mark::Active
        } else if !flag(credential, "enabled") {
            Mark::Off
        } else if matches!(
            standing,
            "invalid" | "missing" | "signed_out" | "over_quota"
        ) {
            Mark::Warn
        } else {
            Mark::None
        };
        let tone = if flag(credential, "enabled") {
            standing_tone(standing)
        } else {
            Tone::Muted
        };
        keys.add_marked_noted(
            mark,
            text(credential, "name"),
            &credential_value(credential),
            &credential_note(credential),
            tone,
        );
        let windows = rows_of(credential, "windows");
        let command = text(credential, "login_command");
        if !windows.is_empty() || !command.is_empty() {
            keys.write(out);
            keys = Rows::new();
            super::usage::write_login_windows(out, windows);
            if !command.is_empty() {
                note(out, &format!("sign in with: {command}"));
            }
        }
    }
    keys.write(out);
}

pub(crate) fn write_provider_changed<W: Write>(out: &mut W, data: &Value) {
    note(out, text(data, "message"));
    blank(out);
    if let Some(provider) = data.get("provider") {
        write_provider_detail(out, provider);
    }
}

pub(crate) fn write_provider_presets<W: Write>(out: &mut W, data: &Value) {
    section(out, "known providers", None);
    let mut rows = Rows::new();
    for preset in rows_of(data, "presets") {
        let configured = flag(preset, "configured");
        let auth = match text(preset, "credential_kind") {
            "login" => "Claude login".to_owned(),
            _ => format!("key in ${}", text(preset, "api_key_env")),
        };
        rows.add_marked_noted(
            if configured { Mark::On } else { Mark::None },
            text(preset, "name"),
            &format!("{} \u{00b7} {auth}", text(preset, "sdk")),
            if configured { "added" } else { "" },
            if configured { Tone::Muted } else { Tone::Plain },
        );
    }
    rows.write(out);
    blank(out);
    note(
        out,
        "Add one with `shore provider add <name>`, or your own with `shore provider add <name> --sdk openai --base-url <url>`.",
    );
}

pub(crate) fn write_credential_tested<W: Write>(out: &mut W, data: &Value) {
    let standing = text(data, "standing");
    let mut rows = Rows::new();
    rows.add_marked_noted(
        if flag(data, "ok") {
            Mark::On
        } else {
            Mark::Warn
        },
        &format!("{} {}", text(data, "provider"), text(data, "credential")),
        standing_words(standing),
        text(data, "detail"),
        standing_tone(standing),
    );
    rows.write(out);
}

pub(crate) fn write_provider_removed<W: Write>(out: &mut W, data: &Value) {
    let keys = number(data, "keys_removed");
    let limits = number(data, "limits_removed");
    let mut extra = Vec::new();
    if keys > 0 {
        extra.push(format!(
            "{keys} stored key{}",
            if keys == 1 { "" } else { "s" }
        ));
    }
    if limits > 0 {
        extra.push(format!(
            "{limits} spend limit{}",
            if limits == 1 { "" } else { "s" }
        ));
    }
    let with = if extra.is_empty() {
        String::new()
    } else {
        format!(" with its {}", extra.join(" and "))
    };
    note(
        out,
        &format!(
            "Removed provider {}{with} from {}.",
            text(data, "provider"),
            text(data, "file")
        ),
    );
}

fn data_cache(provider: &Value) -> Option<String> {
    let cache = provider.get("cache")?;
    if !flag(cache, "present") {
        return Some("not fetched yet".to_owned());
    }
    let visible = number(cache, "visible");
    let hidden_models = number(cache, "hidden");
    let total = number(cache, "models").max(visible.saturating_add(hidden_models));
    Some(format!("{visible} shown of {total}"))
}

pub(crate) fn write_provider_models<W: Write>(out: &mut W, data: &Value) {
    section(out, "provider models", Some(text(data, "provider")));
    let shown = rows_of(data, "discovered");
    if shown.is_empty() {
        empty(out, "nothing discovered yet");
    } else {
        let mut table = Table::new(
            &["model id", "name", "subscription"],
            &[Align::Left, Align::Left, Align::Left],
        );
        for model in shown {
            table.row(&[
                text(model, "model_id").to_owned(),
                text(model, "display_name").to_owned(),
                match model.get("subscription_included").and_then(Value::as_bool) {
                    Some(true) => "included".to_owned(),
                    Some(false) => "paid".to_owned(),
                    None => String::new(),
                },
            ]);
        }
        table.write(out);
    }
    let hidden_models = rows_of(data, "hidden");
    if !hidden_models.is_empty() {
        blank(out);
        hidden(out, hidden_models.len(), "--all");
    }
}

pub(crate) fn write_character_list<W: Write>(out: &mut W, data: &Value, active: Option<&str>) {
    section(out, "characters", None);
    let names: Vec<String> = data
        .get("characters")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|c| {
                    c.as_str()
                        .map_or_else(|| text(c, "name").to_owned(), str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default();
    if names.is_empty() {
        empty(out, "no characters configured");
        return;
    }
    let mut rows = Rows::new();
    for name in &names {
        let is_active = active == Some(name.as_str());
        rows.add_marked(
            if is_active { Mark::Active } else { Mark::None },
            name,
            "",
            if is_active { Tone::Active } else { Tone::Plain },
        );
    }
    rows.write(out);
}

fn thread_turns(turns: u64, used: bool) -> String {
    match turns {
        0 if !used => "empty".to_owned(),
        1 => "1 turn".to_owned(),
        n => format!("{n} turns"),
    }
}

fn thread_facts(row: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if flag(row, "home") {
        parts.push("home".to_owned());
    }
    let folder = text(row, "folder");
    if !folder.is_empty() {
        parts.push(format!("in {folder}"));
    }
    if let Some(unread) = row
        .get("unread")
        .and_then(Value::as_u64)
        .filter(|count| *count > 0)
    {
        parts.push(format!("{unread} new"));
    }
    if let Some(turns) = row.get("turns").and_then(Value::as_u64) {
        parts.push(thread_turns(
            turns,
            row.get("last_active").and_then(Value::as_str).is_some(),
        ));
    }
    if flag(row, "warm") {
        parts.push("warm".to_owned());
    }
    parts.push(
        if flag(row, "compaction") {
            "compacts at limits"
        } else {
            "compacts when full"
        }
        .to_owned(),
    );
    let model = text(row, "chat_model");
    if !model.is_empty() {
        parts.push(model.to_owned());
    }
    let source = row
        .get("forked_from")
        .and_then(|origin| origin.get("source"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if !source.is_empty() {
        parts.push(format!("forked from {source}"));
    }
    let pins = row
        .get("pins")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    if pins > 0 {
        parts.push(format!(
            "{pins} prompt file{}",
            if pins == 1 { "" } else { "s" }
        ));
    }
    if flag(row, "locked") {
        parts.push("locked".to_owned());
    }
    if flag(row, "on_hold") {
        parts.push("on hold".to_owned());
    }
    if row.get("archived").and_then(Value::as_str).is_some() {
        parts.push("archived".to_owned());
    }
    parts.join(" \u{b7} ")
}

fn thread_note(row: &Value) -> String {
    let label = text(row, "label");
    let purpose = text(row, "purpose");
    match (label.is_empty(), purpose.is_empty()) {
        (_, true) => label.to_owned(),
        (true, false) => purpose.to_owned(),
        (false, false) => format!("{label} \u{2014} {purpose}"),
    }
}

fn fork_note(data: &Value) -> Option<String> {
    let fork = data.get("fork")?;
    let thread = fork.get("thread").and_then(Value::as_str)?;
    let source = fork.get("source").and_then(Value::as_str)?;
    let copied = super::turns(fork.get("turns").and_then(Value::as_u64).unwrap_or(0));
    let scope = if fork.get("scope").and_then(Value::as_str) == Some("last_turns") {
        format!("the last {copied}")
    } else {
        format!("the whole active context, {copied}")
    };
    Some(format!(
        "{thread} is a snapshot of {source}: {scope}. \
         Each side is edited and compacted on its own from here"
    ))
}

pub(crate) fn write_thread_list<W: Write>(out: &mut W, data: &Value) {
    let character = text(data, "character");
    section(
        out,
        "threads",
        if character.is_empty() {
            None
        } else {
            Some(character)
        },
    );
    let threads = rows_of(data, "threads");
    if threads.is_empty() {
        empty(out, "no threads");
        return;
    }

    let mut rows = Rows::new();
    for thread in threads {
        let current = flag(thread, "current");
        rows.add_marked_noted(
            if current { Mark::Active } else { Mark::None },
            text(thread, "id"),
            &thread_facts(thread),
            &thread_note(thread),
            if current { Tone::Active } else { Tone::Plain },
        );
    }
    rows.write(out);
    blank(out);
    if let Some(forked) = fork_note(data) {
        note(out, &forked);
    }
    let empty_folders: Vec<&str> = rows_of(data, "folders")
        .iter()
        .map(|folder| text(folder, "name"))
        .filter(|name| !threads.iter().any(|thread| text(thread, "folder") == *name))
        .collect();
    if !empty_folders.is_empty() {
        note(out, &format!("empty folders: {}", empty_folders.join(", ")));
    }
    note(
        out,
        "a wake runs in home, unless its trigger names another thread",
    );
    if threads.iter().any(|thread| flag(thread, "warm")) {
        note(
            out,
            "warm is the thread holding the cache slot; a turn anywhere else pays to rebuild it",
        );
    }
    if threads.iter().any(|thread| flag(thread, "locked")) {
        note(
            out,
            "a locked thread's label, purpose and prompt files change only when you change them",
        );
    }
    if threads.iter().any(|thread| flag(thread, "on_hold")) {
        note(
            out,
            "the character doesn't see a thread on hold; writing in it, or `shore thread resume`, brings it back",
        );
    }
    if threads
        .iter()
        .any(|thread| thread.get("archived").and_then(Value::as_str).is_some())
    {
        note(
            out,
            "an archived thread can be read but not written in; `shore thread unarchive` brings it back",
        );
    }
}

pub(crate) fn print_thread_list(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_thread_list(&mut out, data);
}

pub(crate) fn print_model_list(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_model_list(&mut out, data);
}

pub(crate) fn print_model_info(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_model_info(&mut out, data);
}

pub(crate) fn print_model_settings(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_model_settings(&mut out, data);
}

pub(crate) fn print_provider_list(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_list(&mut out, data);
}

pub(crate) fn print_provider_detail(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_detail(&mut out, data);
}

pub(crate) fn print_provider_changed(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_changed(&mut out, data);
}

pub(crate) fn print_provider_presets(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_presets(&mut out, data);
}

pub(crate) fn print_credential_tested(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_credential_tested(&mut out, data);
}

pub(crate) fn print_provider_removed(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_removed(&mut out, data);
}

pub(crate) fn print_provider_models(data: &Value) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_provider_models(&mut out, data);
}

pub(crate) fn print_character_list(data: &Value, active: Option<&str>) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_character_list(&mut out, data, active);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::output::set_color_enabled;
    use serde_json::json;

    fn shown<F: FnOnce(&mut Vec<u8>)>(write: F) -> Vec<String> {
        set_color_enabled(false);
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

    fn model(name: &str, provider: &str, favorite: bool) -> Value {
        json!({ "name": name, "qualified_name": format!("{provider}:{name}"), "favorite": favorite })
    }

    #[test]
    fn the_model_list_shows_the_roles_in_use_then_favorites_then_the_rest_and_how_many_are_hidden()
    {
        let data = json!({
            "roles": [
                { "role": "chat", "model": "anthropic:opus", "source": "config" },
                { "role": "background", "model": null, "source": "inherits chat" },
            ],
            "active": "anthropic:opus",
            "models": {
                "anthropic": [model("opus", "anthropic", true), model("haiku", "anthropic", false)],
                "openrouter": [model("llama", "openrouter", false)],
            },
            "include_hidden": false, "favorites_only": false, "hidden_count": 2,
        });
        assert_eq!(
            shown(|out| write_model_list(out, &data)),
            [
                "\u{2500}\u{2500} in use",
                "chat anthropic:opus config",
                "wakes (not set) inherits chat",
                "",
                "\u{2500}\u{2500} favorites",
                "* opus anthropic",
                "",
                "\u{2500}\u{2500} models",
                "haiku anthropic",
                "llama openrouter",
                "",
                "2 hidden \u{00b7} --all to include",
            ]
        );
    }

    #[test]
    fn listing_only_favorites_leaves_out_the_rest_and_says_when_there_are_none() {
        let favorites = json!({
            "roles": [], "active": "openrouter:llama",
            "models": { "anthropic": [model("opus", "anthropic", true)], "openrouter": [model("llama", "openrouter", false)] },
            "include_hidden": false, "favorites_only": true, "hidden_count": 2,
        });
        assert_eq!(
            shown(|out| write_model_list(out, &favorites)),
            ["\u{2500}\u{2500} favorites", "opus anthropic"]
        );
        let none = json!({
            "roles": [], "active": null,
            "models": { "openrouter": [model("llama", "openrouter", false)] },
            "include_hidden": false, "favorites_only": true, "hidden_count": 0,
        });
        assert_eq!(
            shown(|out| write_model_list(out, &none)),
            [
                "\u{2500}\u{2500} favorites",
                "(none yet \u{00b7} shore model fav <name>)"
            ]
        );
    }

    #[test]
    fn a_model_list_with_nothing_outside_favorites_says_why_and_hides_nothing_it_was_asked_to_show()
    {
        let nothing = json!({ "roles": [], "active": "", "models": {}, "include_hidden": false, "favorites_only": false, "hidden_count": 0 });
        assert_eq!(
            shown(|out| write_model_list(out, &nothing)),
            ["\u{2500}\u{2500} models", "(no models available)"]
        );
        let all_favorites = json!({
            "roles": [], "active": "",
            "models": { "anthropic": [model("opus", "anthropic", true)] },
            "include_hidden": true, "favorites_only": false, "hidden_count": 4,
        });
        assert_eq!(
            shown(|out| write_model_list(out, &all_favorites)),
            [
                "\u{2500}\u{2500} favorites",
                "opus anthropic",
                "",
                "\u{2500}\u{2500} models",
                "(nothing outside favorites)",
            ]
        );
    }

    #[test]
    fn model_info_shows_unset_values_as_unset_and_only_the_token_limits_it_knows() {
        let info = json!({
            "qualified_name": "anthropic:opus", "provider_key": "anthropic", "model_id": "claude-opus-4",
            "sdk": "anthropic", "base_url": null, "api_key_env": "", "max_context_tokens": 200_000, "max_output_tokens": 0,
        });
        assert_eq!(
            shown(|out| write_model_info(out, &info)),
            [
                "\u{2500}\u{2500} anthropic:opus",
                "provider anthropic",
                "model id claude-opus-4",
                "sdk anthropic",
                "base url (unset)",
                "api key env (unset)",
                "context 200.0K",
            ]
        );
        let limited = json!({ "qualified_name": "local:llama", "max_context_tokens": 0, "max_output_tokens": 8192 });
        assert_eq!(
            shown(|out| write_model_info(out, &limited)),
            ["\u{2500}\u{2500} local:llama", "max output 8.2K"]
        );
    }

    #[test]
    fn the_settings_overview_shows_each_role_with_where_its_model_comes_from_and_what_tunes_it() {
        let data = json!({
            "overview": true, "character": "ada", "inherited_count": 2,
            "roles": [
                {
                    "role": "chat", "flag": "--chat", "model": "anthropic:claude-opus-4-20250514", "source": "character",
                    "inherited": false, "error": null,
                    "settings": [
                        { "key": "temperature", "value": 0.7, "scope": "character" },
                        { "key": "stop", "value": ["END", "STOP"], "scope": "global" },
                        { "key": "seed", "value": null, "scope": "global" },
                    ],
                },
                {
                    "role": "background", "flag": "--wake", "model": "anthropic:haiku", "source": "",
                    "inherited": false, "settings": [], "error": "no such model",
                },
            ],
        });
        assert_eq!(
            shown(|out| write_model_settings(out, &data)),
            [
                "\u{2500}\u{2500} model settings \u{00b7} ada",
                "* chat anthropic:claude-opus-4",
                "from character",
                "target shore model setting --chat",
                "temperature 0.7 character",
                "stop END, STOP global",
                "seed (unset) global",
                "",
                "\u{00b7} wakes anthropic:haiku",
                "target shore model setting --wake",
                "unresolved no such model",
                "",
                "2 more role(s) inherit and are tuned by nothing, not shown",
                "add a target flag to see or set just one of these",
            ]
        );
    }

    #[test]
    fn a_settings_overview_with_nothing_inherited_or_nothing_resolved_says_only_that() {
        let one = json!({
            "overview": true, "character": null, "inherited_count": 0,
            "roles": [{ "role": "chat", "flag": "--chat", "model": "opus", "source": "config", "inherited": false, "settings": [], "error": null }],
        });
        assert_eq!(
            shown(|out| write_model_settings(out, &one)),
            [
                "\u{2500}\u{2500} model settings",
                "\u{00b7} chat opus",
                "from config",
                "target shore model setting --chat",
                "",
                "add a target flag to see or set just one of these",
            ]
        );
        let none =
            json!({ "overview": true, "character": "ada", "inherited_count": 0, "roles": [] });
        assert_eq!(
            shown(|out| write_model_settings(out, &none)),
            [
                "\u{2500}\u{2500} model settings \u{00b7} ada",
                "(nothing resolves to a model yet)"
            ]
        );
    }

    fn settings(only: Option<&str>) -> Value {
        let mut data = json!({
            "model": "anthropic:opus",
            "setting_schema": [
                { "key": "temperature", "applicability": "always" },
                { "key": "top_p", "applicability": "honored" },
                { "key": "top_k", "applicability": "ignored" },
                { "key": "seed", "applicability": "honored" },
                { "key": "min_p", "applicability": "rejected" },
                { "key": "stop", "applicability": "honored" },
                { "key": "max_tokens", "applicability": "always" },
            ],
            "effective_sampler": { "temperature": 0.7, "top_p": null, "top_k": 40, "seed": null, "min_p": null, "stop": ["END"], "max_tokens": 4096 },
            "saved_global": { "top_p": 0.9, "top_k": 40, "temperature": null, "seed": null },
            "saved_character": { "temperature": 0.7, "stop": null },
        });
        if let (Some(fields), Some(key)) = (data.as_object_mut(), only) {
            let _set = fields.insert("key".to_owned(), json!(key));
        }
        data
    }

    #[test]
    fn model_settings_list_what_is_set_and_where_from_and_count_what_the_sdk_ignores() {
        assert_eq!(
            shown(|out| write_model_settings(out, &settings(None))),
            [
                "\u{2500}\u{2500} model settings \u{00b7} anthropic:opus",
                "SETTING VALUE FROM",
                "temperature 0.7 character",
                "top_p (unset) global",
                "stop END default",
                "max_tokens 4096 default",
                "",
                "from: character beats global beats default",
                "1 saved setting(s) this model's sdk ignores, not shown",
            ]
        );
    }

    #[test]
    fn asking_for_one_model_setting_shows_only_that_one_or_why_it_is_not_shown() {
        assert_eq!(
            shown(|out| write_model_settings(out, &settings(Some("temperature")))),
            [
                "\u{2500}\u{2500} model settings \u{00b7} anthropic:opus",
                "SETTING VALUE FROM",
                "temperature 0.7 character",
                "",
                "from: character beats global beats default",
            ]
        );
        assert_eq!(
            shown(|out| write_model_settings(out, &settings(Some("seed")))),
            [
                "\u{2500}\u{2500} model settings \u{00b7} anthropic:opus",
                "(not set; this one is the built-in default)",
            ]
        );
        assert_eq!(
            shown(|out| write_model_settings(out, &settings(Some("top_k")))),
            [
                "\u{2500}\u{2500} model settings \u{00b7} anthropic:opus",
                "(set, but this model's sdk ignores it)",
            ]
        );
        let untouched = json!({
            "model": "local:llama", "setting_schema": [{ "key": "seed", "applicability": "honored" }],
            "effective_sampler": { "seed": null }, "saved_global": null, "saved_character": null,
        });
        assert_eq!(
            shown(|out| write_model_settings(out, &untouched)),
            [
                "\u{2500}\u{2500} model settings \u{00b7} local:llama",
                "(nothing set; every value is the built-in default)",
            ]
        );
    }

    fn credential(name: &str, kind: &str, standing: &str, extra: &Value) -> Value {
        let mut base = json!({
            "name": name, "kind": kind, "enabled": true, "standing": standing, "detail": null, "hint": null,
            "env": null, "pinned": false, "in_use": false, "limit": null, "usage": null, "windows": [],
        });
        if let (Some(fields), Some(more)) = (base.as_object_mut(), extra.as_object()) {
            for (key, value) in more {
                let _set = fields.insert(key.clone(), value.clone());
            }
        }
        base
    }

    #[test]
    fn the_provider_list_shows_each_provider_with_its_keys_and_catalog() {
        let data = json!({ "providers": [
            {
                "name": "anthropic", "enabled": true, "sdk": "anthropic", "discovery_enabled": true, "base_url": null, "no_auth": false,
                "credentials": [
                    credential("work", "api_key", "works", &json!({ "in_use": true })),
                    credential("spare", "api_key", "missing", &json!({})),
                    credential("old", "api_key", "missing", &json!({ "enabled": false })),
                    credential("bad", "api_key", "invalid", &json!({})),
                    credential("gone", "api_key", "signed_out", &json!({ "enabled": false })),
                ],
                "cache": { "present": false, "models": 0, "visible": 0, "hidden": 0 },
            },
            {
                "name": "local", "enabled": false, "sdk": "openai", "discovery_enabled": false,
                "base_url": "http://localhost:11434/v1", "no_auth": true, "credentials": [],
                "cache": { "present": true, "models": 4, "visible": 3, "hidden": 2 },
            },
            {
                "name": "claude", "enabled": true, "sdk": "claude-agent", "discovery_enabled": false, "base_url": "", "no_auth": false,
                "credentials": [credential("max", "login", "works", &json!({}))],
            },
        ] });
        assert_eq!(
            shown(|out| write_provider_list(out, &data)),
            [
                "\u{2500}\u{2500} providers",
                "\u{2713} anthropic anthropic \u{00b7} discovery",
                "keys 5 \u{00b7} using work \u{00b7} 1 missing: spare \u{00b7} rejected: bad",
                "catalog not fetched yet",
                "",
                "\u{00b7} local openai",
                "base url http://localhost:11434/v1",
                "keys none needed",
                "catalog 3 shown of 5",
                "",
                "\u{2713} claude claude-agent",
                "logins 1",
            ]
        );
        assert_eq!(
            shown(|out| write_provider_list(out, &json!({ "providers": [] }))),
            [
                "\u{2500}\u{2500} providers",
                "(no providers configured; `shore provider add` lists the ones shore knows)",
            ]
        );
    }

    #[test]
    fn a_provider_s_keys_are_flagged_when_one_is_rejected_or_none_in_use_is_left() {
        let tone =
            |credentials: Value| credential_summary(&json!({ "credentials": credentials })).1;
        let works = credential("work", "api_key", "works", &json!({ "in_use": true }));
        let missing = credential("spare", "api_key", "missing", &json!({}));
        let rejected = credential("bad", "api_key", "invalid", &json!({}));
        assert_eq!(tone(json!([works, rejected])), Tone::Warn);
        assert_eq!(tone(json!([missing])), Tone::Warn);
        assert_eq!(tone(json!([works, missing])), Tone::Plain);
        assert_eq!(
            tone(json!([credential("idle", "api_key", "works", &json!({}))])),
            Tone::Plain
        );
        assert_eq!(tone(json!([])), Tone::Plain);
    }

    fn windowed(label: &str, used: f64) -> Value {
        json!([{ "window": label, "label": label, "percent_used": used, "resets_at": null, "limit": 0.8, "limit_set": false, "at_limit": true }])
    }

    #[test]
    fn provider_detail_shows_how_it_picks_a_credential_and_each_one_with_its_windows_and_sign_in() {
        let provider = json!({
            "name": "claude", "enabled": true, "sdk": "claude-agent", "base_url": null, "discovery_enabled": false,
            "ignore_models": ["claude-2", "claude-instant"], "subscription": true, "no_auth": false,
            "selection": "room", "pinned": null, "selection_detail": "max has the most room",
            "cache": { "present": true, "models": 4, "visible": 3, "hidden": 1 },
            "credentials": [
                credential("max", "login", "works", &json!({
                    "in_use": true, "hint": "ada@example.com", "plan": "max", "login_command": "shore provider claude auth max --login",
                    "windows": [{ "window": "five_hour", "label": "5-hour", "percent_used": 0.25, "resets_at": null, "limit": 0.8, "limit_set": true, "at_limit": false }],
                })),
                credential("pro", "login", "over_quota", &json!({ "detail": "weekly limit", "login_command": "shore provider claude auth pro --login" })),
                credential("team", "login", "works", &json!({ "windows": windowed("weekly", 0.5) })),
                credential("old", "api_key", "invalid", &json!({ "enabled": false, "hint": "sk-\u{2026}1234" })),
                credential("ci", "env", "not_checked", &json!({ "env": "ANTHROPIC_API_KEY" })),
            ],
        });
        assert_eq!(
            shown(|out| write_provider_detail(out, &provider)),
            [
                "\u{2500}\u{2500} provider \u{00b7} claude",
                "\u{2713} claude claude-agent",
                "base url (sdk default)",
                "ignores claude-2, claude-instant",
                "billing subscription",
                "uses a login with room, preferring the week that resets soonest",
                "right now max has the most room",
                "catalog 3 shown of 4",
                "",
                "\u{2500}\u{2500} logins",
                "* max login ada@example.com \u{00b7} works",
                "5-hour \u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591} limit 80% 25%",
                "sign in with: shore provider claude auth max --login",
                "! pro login \u{00b7} at a limit weekly limit",
                "sign in with: shore provider claude auth pro --login",
                "team login \u{00b7} works",
                "weekly \u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2588}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591} moves on when another login has room 50%",
                "\u{00b7} old stored sk-\u{2026}1234 \u{00b7} rejected \u{00b7} disabled",
                "ci $ANTHROPIC_API_KEY \u{00b7} not checked yet",
            ]
        );
    }

    #[test]
    fn a_provider_pinned_to_one_key_says_so_and_one_with_no_keys_says_none() {
        let provider = json!({
            "name": "openrouter", "enabled": false, "sdk": "openai", "base_url": "https://openrouter.ai/api/v1",
            "discovery_enabled": true, "ignore_models": [], "subscription": false, "no_auth": false,
            "selection": "order", "pinned": "work", "credentials": [],
        });
        assert_eq!(
            shown(|out| write_provider_detail(out, &provider)),
            [
                "\u{2500}\u{2500} provider \u{00b7} openrouter",
                "\u{00b7} openrouter openai \u{00b7} discovery",
                "base url https://openrouter.ai/api/v1",
                "uses only work",
                "",
                "\u{2500}\u{2500} keys",
                "(none)",
            ]
        );
        let ordered = json!({ "name": "openrouter", "selection": "order", "pinned": null, "credentials": [] });
        assert!(
            shown(|out| write_provider_detail(out, &ordered))
                .contains(&"uses first that works, in order".to_owned()),
            "an unpinned provider takes the first credential that works"
        );
    }

    #[test]
    fn each_credential_says_how_it_is_stored_and_how_it_stands() {
        let value = |kind: &str, standing: &str, extra: Value| {
            credential_value(&credential("max", kind, standing, &extra))
        };
        assert_eq!(
            value(
                "api_key",
                "works",
                json!({ "hint": "sk-\u{2026}abcd", "pinned": true })
            ),
            "stored sk-\u{2026}abcd \u{00b7} works \u{00b7} only this key"
        );
        assert_eq!(
            value(
                "api_key",
                "over_quota",
                json!({ "hint": "sk-\u{2026}abcd" })
            ),
            "stored sk-\u{2026}abcd \u{00b7} over quota"
        );
        assert_eq!(
            value(
                "env",
                "missing",
                json!({ "env": "OPENAI_API_KEY", "hint": "sk-\u{2026}9f" })
            ),
            "$OPENAI_API_KEY sk-\u{2026}9f \u{00b7} missing"
        );
        assert_eq!(
            value(
                "env",
                "signed_out",
                json!({ "env": "OPENAI_API_KEY", "enabled": false })
            ),
            "$OPENAI_API_KEY \u{00b7} signed out \u{00b7} disabled"
        );
        assert_eq!(
            value(
                "login",
                "over_quota",
                json!({ "hint": "ada@example.com", "plan": "max" })
            ),
            "login ada@example.com \u{00b7} at a limit"
        );
        assert_eq!(
            value("login", "works", json!({ "hint": "max", "plan": "pro" })),
            "login pro \u{00b7} works"
        );
        assert_eq!(
            value("login", "invalid", json!({})),
            "login \u{00b7} rejected"
        );
        assert_eq!(
            value("none", "", json!({})),
            "no key \u{00b7} not checked yet"
        );
    }

    #[test]
    fn a_credential_note_shows_its_problem_its_spend_limit_and_its_recent_use() {
        let note_for = |standing: &str, extra: Value| {
            credential_note(&credential("work", "api_key", standing, &extra))
        };
        assert_eq!(
            note_for("invalid", json!({ "detail": "key revoked" })),
            "key revoked"
        );
        assert_eq!(note_for("works", json!({ "detail": "fine" })), "");
        assert_eq!(note_for("invalid", json!({ "detail": "rejected" })), "");
        assert_eq!(note_for("invalid", json!({ "detail": "" })), "");
        assert_eq!(
            note_for(
                "over_quota",
                json!({
                    "limit": { "cost_usd": 10.0, "period": "month", "spent_usd": 10.5, "at_limit": true, "resets_at": "2026-12-01T00:00:00Z" },
                    "usage": { "cost_usd": 1.25, "calls": 42, "since": "2026-11-01T00:00:00Z" },
                })
            ),
            "$10.50 of $10.00/month (at limit) \u{00b7} $1.25 in 30d, 42 calls"
        );
        assert_eq!(
            note_for(
                "works",
                json!({ "limit": { "cost_usd": 5.0, "period": "week", "spent_usd": 1.0, "at_limit": false } })
            ),
            "$1.00 of $5.00/week"
        );
    }

    #[test]
    fn a_credential_s_standing_is_coloured_by_whether_it_works() {
        for (standing, words, tone) in [
            ("works", "works", Tone::Good),
            ("invalid", "rejected", Tone::Bad),
            ("signed_out", "signed out", Tone::Bad),
            ("missing", "missing", Tone::Bad),
            ("over_quota", "over quota", Tone::Warn),
            ("not_checked", "not checked yet", Tone::Muted),
        ] {
            assert_eq!(standing_words(standing), words, "{standing}");
            assert_eq!(standing_tone(standing), tone, "{standing}");
        }
    }

    #[test]
    fn known_providers_say_how_each_signs_in_and_which_are_added() {
        let data = json!({ "presets": [
            { "name": "anthropic", "sdk": "anthropic", "credential_kind": "api_key", "api_key_env": "ANTHROPIC_API_KEY", "configured": true },
            { "name": "claude", "sdk": "claude-agent", "credential_kind": "login", "api_key_env": null, "configured": false },
        ] });
        assert_eq!(
            shown(|out| write_provider_presets(out, &data)),
            [
                "\u{2500}\u{2500} known providers",
                "\u{2713} anthropic anthropic \u{00b7} key in $ANTHROPIC_API_KEY added",
                "claude claude-agent \u{00b7} Claude login",
                "",
                "Add one with `shore provider add <name>`, or your own with `shore provider add <name> --sdk openai --base-url <url>`.",
            ]
        );
    }

    #[test]
    fn testing_a_credential_says_whether_it_works_and_why() {
        let tested = |ok: bool, standing: &str, detail: &str| {
            shown(|out| {
                write_credential_tested(
                    out,
                    &json!({ "provider": "anthropic", "credential": "work", "ok": ok, "standing": standing, "detail": detail }),
                );
            })
        };
        assert_eq!(
            tested(true, "works", "3 models"),
            ["\u{2713} anthropic work works 3 models"]
        );
        assert_eq!(
            tested(false, "invalid", "401 from the api"),
            ["! anthropic work rejected 401 from the api"]
        );
    }

    #[test]
    fn a_changed_provider_says_what_changed_and_shows_the_provider() {
        let data = json!({
            "message": "Added openrouter to /cfg/providers.toml.",
            "provider": { "name": "openrouter", "enabled": true, "sdk": "openai", "selection": "order", "pinned": null, "credentials": [] },
        });
        let lines = shown(|out| write_provider_changed(out, &data));
        assert_eq!(
            lines.get(..4),
            Some(
                &[
                    "Added openrouter to /cfg/providers.toml.".to_owned(),
                    String::new(),
                    "\u{2500}\u{2500} provider \u{00b7} openrouter".to_owned(),
                    "\u{2713} openrouter openai".to_owned(),
                ][..]
            ),
            "{lines:?}"
        );
    }

    #[test]
    fn removing_a_provider_counts_the_keys_and_limits_that_went_with_it() {
        let removed = |keys: u64, limits: u64| {
            shown(|out| {
                write_provider_removed(
                    out,
                    &json!({ "provider": "openrouter", "keys_removed": keys, "limits_removed": limits, "file": "/cfg/providers.toml" }),
                );
            })
        };
        assert_eq!(
            removed(2, 1),
            [
                "Removed provider openrouter with its 2 stored keys and 1 spend limit from /cfg/providers.toml."
            ]
        );
        assert_eq!(
            removed(1, 3),
            [
                "Removed provider openrouter with its 1 stored key and 3 spend limits from /cfg/providers.toml."
            ]
        );
        assert_eq!(
            removed(0, 0),
            ["Removed provider openrouter from /cfg/providers.toml."]
        );
    }

    #[test]
    fn a_provider_s_discovered_models_say_whether_the_subscription_covers_them() {
        let data = json!({
            "provider": "openrouter",
            "discovered": [
                { "model_id": "llama-3", "display_name": "Llama 3", "subscription_included": true },
                { "model_id": "gpt-x", "display_name": null, "subscription_included": false },
                { "model_id": "mistral", "display_name": "Mistral" },
            ],
            "hidden": [{ "model_id": "old-1" }, { "model_id": "old-2" }],
        });
        assert_eq!(
            shown(|out| write_provider_models(out, &data)),
            [
                "\u{2500}\u{2500} provider models \u{00b7} openrouter",
                "MODEL ID NAME SUBSCRIPTION",
                "llama-3 Llama 3 included",
                "gpt-x paid",
                "mistral Mistral",
                "",
                "2 hidden \u{00b7} --all to include",
            ]
        );
        assert_eq!(
            shown(|out| write_provider_models(
                out,
                &json!({ "provider": "openrouter", "discovered": [], "hidden": [] })
            )),
            [
                "\u{2500}\u{2500} provider models \u{00b7} openrouter",
                "(nothing discovered yet)"
            ]
        );
    }

    #[test]
    fn the_character_list_marks_the_one_in_use() {
        let data = json!({ "characters": ["ada", { "name": "bo" }] });
        assert_eq!(
            shown(|out| write_character_list(out, &data, Some("bo"))),
            ["\u{2500}\u{2500} characters", "ada", "* bo"]
        );
        assert_eq!(
            shown(|out| write_character_list(out, &json!({ "characters": [] }), None)),
            ["\u{2500}\u{2500} characters", "(no characters configured)"]
        );
    }

    #[test]
    fn a_thread_list_shows_unread_counts_labels_and_purposes_and_folders_with_nothing_in_them() {
        let data = json!({
            "character": "ada",
            "threads": [
                { "id": "main", "current": true, "home": true, "unread": 0, "compaction": true, "label": "daily", "purpose": "" },
                { "id": "side", "folder": "work", "unread": 2, "label": "", "purpose": "planning" },
                { "id": "trip", "folder": "work", "label": "Lisbon", "purpose": "the june trip" },
            ],
            "folders": [{ "name": "work" }, { "name": "someday" }],
        });
        let lines = shown(|out| write_thread_list(out, &data));
        assert_eq!(
            lines.get(..5),
            Some(
                &[
                    "\u{2500}\u{2500} threads \u{00b7} ada".to_owned(),
                    "* main home \u{00b7} compacts at limits daily".to_owned(),
                    "side in work \u{00b7} 2 new \u{00b7} compacts when full planning".to_owned(),
                    "trip in work \u{00b7} compacts when full Lisbon \u{2014} the june trip"
                        .to_owned(),
                    String::new(),
                ][..]
            ),
            "{lines:?}"
        );
        assert!(
            lines.contains(&"empty folders: someday".to_owned()),
            "{lines:?}"
        );
    }
}
