#![cfg(test)]

mod support;

use std::path::Path;
use std::process::{Command, Output};

use serde_json::{Value, json};

use support::{StandIn, at, origin_of, shore_in};

const CLIENT: &str = env!("CARGO_PKG_VERSION");

fn hello(asked: &Value) -> Value {
    let character = asked
        .get("character")
        .and_then(Value::as_str)
        .filter(|name| ["ada", "bo"].contains(name));
    let thread = asked
        .get("thread")
        .and_then(Value::as_str)
        .filter(|name| ["main", "garden"].contains(name));
    json!({ "type": "history", "selected_character": character.unwrap_or("ada"), "selected_thread": thread.unwrap_or("main") })
}

fn daemon() -> StandIn {
    StandIn::start(&["ada", "bo"], Some(CLIENT), |asked, frame| {
        if frame["type"] == "hello" {
            return vec![hello(asked)];
        }
        let data = match frame["name"].as_str() {
            Some("delete_character") => {
                json!({ "character": at(frame, &["args", "character"]), "deleted": true, "removed": [], "archive": null })
            }
            Some("archive_thread") => {
                json!({ "character": "ada", "threads": [], "home": "main", "current": "main" })
            }
            Some("switch_character") => json!({ "character": at(frame, &["args", "name"]) }),
            _ => json!({}),
        };
        vec![
            json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": data }),
        ]
    })
}

fn saved(home: &Path, file: &str, contents: &str) {
    let path = home.join("data").join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, contents).unwrap();
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn deleting_the_saved_character_forgets_it_and_its_saved_thread() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    saved(home.path(), "active_character", "ada");
    saved(home.path(), "active_thread/ada", "garden");
    let deleted = shore_in(home.path(), &stand_in.addr)
        .args(["character", "delete", "ada", "--yes"])
        .output()
        .unwrap();
    assert!(deleted.status.success(), "{deleted:?}");
    assert_eq!(stderr(&deleted), "");
    assert!(
        stdout(&deleted).ends_with(
            "Deleted character: ada\nada was your saved character; `shore character` lists what is left\n"
        ),
        "{deleted:?}"
    );
    assert!(!home.path().join("data/active_character").exists());
    assert!(!home.path().join("data/active_thread/ada").exists());
}

#[test]
fn deleting_another_character_leaves_the_saved_one_and_minds_no_missing_thread() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    saved(home.path(), "active_character", "ada");
    let deleted = shore_in(home.path(), &stand_in.addr)
        .args(["character", "delete", "bo", "--yes"])
        .output()
        .unwrap();
    assert!(deleted.status.success(), "{deleted:?}");
    assert_eq!(stderr(&deleted), "");
    assert_eq!(stdout(&deleted), "Deleted character: bo\n");
    assert_eq!(
        std::fs::read_to_string(home.path().join("data/active_character")).unwrap(),
        "ada"
    );
}

#[test]
fn a_saved_thread_that_cannot_be_removed_is_reported_after_the_delete() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("data/active_thread/bo/stuck")).unwrap();
    let deleted = shore_in(home.path(), &stand_in.addr)
        .args(["character", "delete", "bo", "--yes"])
        .output()
        .unwrap();
    assert!(deleted.status.success(), "{deleted:?}");
    assert!(
        stderr(&deleted).starts_with("error: could not forget the thread saved for bo: "),
        "{deleted:?}"
    );
}

#[test]
fn archiving_the_saved_thread_goes_back_to_the_home_thread() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    saved(home.path(), "active_character", "ada");
    saved(home.path(), "active_thread/ada", "garden");
    let archived = shore_in(home.path(), &stand_in.addr)
        .args(["thread", "archive", "garden", "--json"])
        .output()
        .unwrap();
    assert!(archived.status.success(), "{archived:?}");
    assert!(
        stdout(&archived).ends_with("garden was your saved thread; back to the home thread\n"),
        "{archived:?}"
    );
    assert!(!home.path().join("data/active_thread/ada").exists());
}

fn bare(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_shore"));
    let _isolated = command
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", home)
        .env("TZ", "UTC");
    command
}

#[test]
fn with_only_a_home_shore_keeps_its_sign_ins_and_choices_in_the_usual_folders() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join(".config/shore");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("sign-ins.toml"),
        format!("{:?} = \"kept-token\"\n", origin_of(&stand_in.addr)),
    )
    .unwrap();
    let switched = bare(home.path())
        .args(["--addr", &stand_in.addr, "character", "use", "bo"])
        .output()
        .unwrap();
    assert!(switched.status.success(), "{switched:?}");
    assert_eq!(
        stand_in
            .frames()
            .first()
            .and_then(|frame| frame.get("token")),
        Some(&json!("kept-token"))
    );
    assert_eq!(
        std::fs::read_to_string(home.path().join(".local/share/shore/active_character")).unwrap(),
        "bo"
    );
}

fn version_found(home: &Path) -> Output {
    bare(home)
        .env("SHORE_CONFIG_DIR", home.join("config"))
        .env("SHORE_RUNTIME_DIR", home.join("run"))
        .arg("--version")
        .output()
        .unwrap()
}

fn registered(home: &Path, instances: &Value) {
    std::fs::create_dir_all(home.join("run")).unwrap();
    std::fs::write(home.join("run/instances.json"), instances.to_string()).unwrap();
}

#[test]
fn without_an_address_the_cli_finds_the_one_running_daemon_in_the_runtime_folder() {
    let stand_in = daemon();
    let home = tempfile::tempdir().unwrap();
    registered(
        home.path(),
        &json!([{ "id": "home", "addr": origin_of(&stand_in.addr), "pid": std::process::id() }]),
    );
    let found = version_found(home.path());
    assert_eq!(stderr(&found), "");
    assert_eq!(
        stdout(&found),
        format!(
            "shore {CLIENT}\ndaemon {CLIENT} at {}\n",
            origin_of(&stand_in.addr)
        )
    );
}

#[test]
fn a_runtime_registry_that_cannot_be_read_is_reported_instead_of_guessing_an_address() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("run/instances.json")).unwrap();
    let found = version_found(home.path());
    assert!(
        stdout(&found).starts_with(&format!(
            "shore {CLIENT}\ndaemon: not found (discovery error: cannot read instances registry "
        )),
        "{found:?}"
    );
}

#[test]
fn the_client_s_default_address_is_used_before_the_registry_and_a_bad_one_is_warned_about() {
    let preferred = daemon();
    let registered_daemon = daemon();
    let home = tempfile::tempdir().unwrap();
    registered(
        home.path(),
        &json!([{ "addr": origin_of(&registered_daemon.addr) }]),
    );
    let config = home.path().join("config");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("client.toml"),
        format!("default_address = {:?}\n", origin_of(&preferred.addr)),
    )
    .unwrap();
    let chosen = version_found(home.path());
    assert_eq!(stderr(&chosen), "");
    assert!(
        stdout(&chosen).ends_with(&format!("at {}\n", origin_of(&preferred.addr))),
        "{chosen:?}"
    );

    std::fs::write(config.join("client.toml"), "default_address = [\n").unwrap();
    let invalid = version_found(home.path());
    assert!(
        stderr(&invalid).starts_with(&format!(
            "shore: warning: invalid {}: ",
            config.join("client.toml").display()
        )),
        "{invalid:?}"
    );
    assert!(
        stdout(&invalid).ends_with(&format!("at {}\n", origin_of(&registered_daemon.addr))),
        "{invalid:?}"
    );

    std::fs::remove_file(config.join("client.toml")).unwrap();
    std::fs::create_dir_all(config.join("client.toml")).unwrap();
    let unreadable = version_found(home.path());
    assert!(
        stderr(&unreadable).starts_with(&format!(
            "shore: warning: cannot read {}: ",
            config.join("client.toml").display()
        )),
        "{unreadable:?}"
    );
    assert!(
        stdout(&unreadable).ends_with(&format!("at {}\n", origin_of(&registered_daemon.addr))),
        "{unreadable:?}"
    );
}
