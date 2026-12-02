#![cfg(test)]

mod support;

use std::path::Path;
use std::process::Output;

use serde_json::{Value, json};

use support::{StandIn, printed, shore_in};

fn answered(home: &Path, env: &[(&str, &str)], args: &[&str], data: Value) -> Output {
    let daemon = StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            let thread = frame
                .get("thread")
                .cloned()
                .unwrap_or_else(|| json!("main"));
            return vec![
                json!({ "type": "history", "selected_character": "ada", "selected_thread": thread }),
            ];
        }
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": data }),
        ]
    });
    let output = shore_in(home, &daemon.addr)
        .envs(env.iter().copied())
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    output
}

fn save(home: &Path, file: &str, value: &str) {
    let path = home.join("data").join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, value).unwrap();
}

fn saved(home: &Path, file: &str) -> Option<String> {
    std::fs::read_to_string(home.join("data").join(file)).ok()
}

fn said(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn listing() -> Value {
    json!({
        "character": "ada", "home": "main", "current": "main",
        "threads": [{ "id": "main", "created_at": "2026-11-12T00:00:00Z", "compaction": true, "home": true, "current": true }],
    })
}

#[test]
fn archiving_the_saved_thread_forgets_it_and_warns_when_the_shell_still_names_it() {
    let home = tempfile::tempdir().unwrap();
    save(home.path(), "active_thread/ada", "lighthouse");
    let archived = answered(
        home.path(),
        &[],
        &["thread", "archive", "lighthouse"],
        listing(),
    );
    let shown = String::from_utf8_lossy(&archived.stdout);
    assert!(shown.starts_with('\n'), "{shown:?}");
    assert!(
        shown.ends_with("\nlighthouse was your saved thread; back to the home thread\n"),
        "{shown:?}"
    );
    assert_eq!(saved(home.path(), "active_thread/ada"), None);
    assert_eq!(said(&archived), "");

    let named = answered(
        home.path(),
        &[("SHORE_THREAD", "lighthouse")],
        &["thread", "archive", "lighthouse"],
        listing(),
    );
    assert!(
        said(&named)
            .ends_with("SHORE_THREAD still names lighthouse in this shell \u{2014} unset it\n"),
        "{named:?}"
    );

    let listed = answered(home.path(), &[], &["thread"], listing());
    assert!(
        !String::from_utf8_lossy(&listed.stdout).starts_with('\n'),
        "{listed:?}"
    );
}

#[test]
fn deleting_the_saved_character_forgets_it_and_its_thread_and_warns_when_the_shell_still_names_it()
{
    let home = tempfile::tempdir().unwrap();
    save(home.path(), "active_character", "ada");
    save(home.path(), "active_thread/ada", "lighthouse");
    let deleted =
        json!({ "character": "ada", "deleted": true, "removed": ["/cfg/ada"], "archive": null });
    let output = answered(
        home.path(),
        &[],
        &["character", "delete", "ada", "--yes"],
        deleted.clone(),
    );
    assert_eq!(
        printed(&output),
        "Deleted character: ada\n  removed /cfg/ada\nada was your saved character; `shore character` lists what is left"
    );
    assert_eq!(saved(home.path(), "active_character"), None);
    assert_eq!(saved(home.path(), "active_thread/ada"), None);
    assert_eq!(said(&output), "");

    save(home.path(), "active_character", "bo");
    let named = answered(
        home.path(),
        &[("SHORE_CHARACTER", "ada")],
        &["character", "delete", "ada", "--yes"],
        deleted,
    );
    assert_eq!(
        printed(&named),
        "Deleted character: ada\n  removed /cfg/ada"
    );
    assert_eq!(
        saved(home.path(), "active_character").as_deref(),
        Some("bo")
    );
    assert_eq!(
        said(&named),
        "SHORE_CHARACTER still names ada in this shell \u{2014} unset it\n"
    );
}
