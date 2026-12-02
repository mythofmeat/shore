#![cfg(test)]

mod support;

use std::process::Output;

use serde_json::{Value, json};

use support::{StandIn, at, nth, shore_in};

const ARCHIVE: &str = "pretend archive bytes";

fn hello() -> Value {
    json!({ "type": "history", "selected_character": "ada", "selected_thread": "main" })
}

fn output(frame: &Value, data: Value) -> Vec<Value> {
    vec![
        json!({ "type": "command_output", "name": frame["name"], "rid": frame["rid"], "data": data }),
    ]
}

fn daemon(sent: &'static str, total: usize) -> StandIn {
    StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![hello()];
        }
        let name = frame.get("name").and_then(Value::as_str);
        let path = frame.get("path").and_then(Value::as_str);
        match (name, path) {
            (Some("export_character"), _) => output(
                frame,
                json!({
                    "character": "ada", "archive": "/spool/archive.tar", "bytes": total, "live": true,
                    "call_diagnostics": "included", "external_memory": "rebuild_from_archived_segments", "transfer": "t-down",
                }),
            ),
            (Some("export_backup"), _) => output(
                frame,
                json!({
                    "characters": ["ada"], "archive": "/spool/archive.tar", "bytes": total, "transfer": "t-down",
                }),
            ),
            (Some("import_archive"), _) => output(
                frame,
                json!({ "characters": ["ada"], "skipped": ["bo"], "restored": [], "kept": [] }),
            ),
            (_, Some("/api/transfers/t-down")) => {
                vec![json!({ "type": "http", "status": 200, "raw": sent })]
            }
            (_, Some("/api/transfers")) => vec![json!({
                "type": "http", "status": 200,
                "body": { "transfer": "t-up", "bytes": frame["content"].as_str().map_or(0, str::len) },
            })],
            _ => Vec::new(),
        }
    })
}

fn run(daemon: &StandIn, home: &std::path::Path, args: &[&str]) -> Output {
    shore_in(home, &daemon.addr).args(args).output().unwrap()
}

#[test]
fn a_saved_character_is_downloaded_whole_into_the_file_named() {
    let stand_in = daemon(ARCHIVE, ARCHIVE.len());
    let home = tempfile::tempdir().unwrap();
    let target = home.path().join("ada.shore.tar");
    let exported = run(
        &stand_in,
        home.path(),
        &["export", "ada", "--output", target.to_str().unwrap()],
    );
    assert!(exported.status.success(), "{exported:?}");
    assert_eq!(std::fs::read_to_string(&target).unwrap(), ARCHIVE);
    assert_eq!(
        String::from_utf8_lossy(&exported.stdout).trim(),
        format!(
            "Exported ada to {} ({} bytes).",
            target.display(),
            ARCHIVE.len()
        )
    );
    let fetched: Vec<Value> = stand_in
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] == "web")
        .collect();
    assert_eq!(fetched.len(), 1, "{fetched:?}");
    assert_eq!(
        (
            at(nth(&fetched, 0), &["method"]),
            at(nth(&fetched, 0), &["token"])
        ),
        (&json!("GET"), &json!("test-token"))
    );
}

#[test]
fn a_download_that_comes_up_short_is_refused_and_leaves_no_file() {
    let stand_in = daemon("short", ARCHIVE.len());
    let home = tempfile::tempdir().unwrap();
    let target = home.path().join("ada.shore.tar");
    let exported = run(
        &stand_in,
        home.path(),
        &["export", "ada", "--output", target.to_str().unwrap()],
    );
    assert!(!exported.status.success(), "{exported:?}");
    assert!(
        String::from_utf8_lossy(&exported.stderr).contains(&format!(
            "the daemon sent 5 of the export's {} bytes",
            ARCHIVE.len()
        )),
        "{exported:?}"
    );
    assert!(!target.exists(), "nothing half-written is kept");
}

#[test]
fn an_archive_is_uploaded_whole_and_then_imported_by_its_transfer() {
    let stand_in = daemon(ARCHIVE, ARCHIVE.len());
    let home = tempfile::tempdir().unwrap();
    let archive = home.path().join("ada.shore.tar");
    std::fs::write(&archive, ARCHIVE).unwrap();
    let imported = run(
        &stand_in,
        home.path(),
        &["import", archive.to_str().unwrap()],
    );
    assert!(imported.status.success(), "{imported:?}");
    assert_eq!(
        String::from_utf8_lossy(&imported.stdout).trim(),
        "Imported character ada.\nLeft alone, already here: bo."
    );
    let uploaded: Vec<Value> = stand_in
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] == "web")
        .collect();
    assert_eq!(
        at(nth(&uploaded, 0), &["content"]),
        ARCHIVE,
        "the archive's bytes arrive whole"
    );
    assert_eq!(
        at(nth(&stand_in.commands("import_archive"), 0), &["args"]),
        &json!({ "transfer": "t-up" })
    );

    let empty = home.path().join("empty.tar");
    std::fs::write(&empty, "").unwrap();
    let refused = run(&stand_in, home.path(), &["import", empty.to_str().unwrap()]);
    assert!(!refused.status.success(), "{refused:?}");
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains("there was nothing to upload"),
        "{refused:?}"
    );
}

#[test]
fn a_backup_whose_download_is_damaged_is_refused_before_the_folder_changes() {
    let stand_in = daemon(ARCHIVE, ARCHIVE.len());
    let home = tempfile::tempdir().unwrap();
    let folder = home.path().join("backup");
    let backed_up = run(
        &stand_in,
        home.path(),
        &["export", "--all", "--output", folder.to_str().unwrap()],
    );
    assert!(!backed_up.status.success(), "{backed_up:?}");
    assert_eq!(
        at(nth(&stand_in.commands("export_backup"), 0), &["args"]),
        &json!({}),
        "a first backup has no base"
    );
    let fetched: Vec<Value> = stand_in
        .frames()
        .into_iter()
        .filter(|frame| frame["type"] == "web")
        .collect();
    assert_eq!(fetched.len(), 1, "it was downloaded: {fetched:?}");
    let left: Vec<_> = std::fs::read_dir(&folder)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
                .collect()
        })
        .unwrap_or_default();
    assert!(left.is_empty(), "the folder gained nothing: {left:?}");
}

const DATABASE: &str = "the database, small enough to be one block";

fn block_hash(bytes: &[u8]) -> String {
    use sha2::Digest as _;
    sha2::Sha256::digest(bytes)
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn listed(files: &[(&str, &str, &str)], secrets_left_out: bool) -> Value {
    let entries: Vec<Value> = files
        .iter()
        .map(|(path, text, mtime)| json!({ "path": path, "kind": "file", "mode": 420, "size": text.len(), "mtime": mtime }))
        .collect();
    let mut manifest = json!({
        "format": "shore-backup", "version": 2, "created_at": "2026-10-21T00:00:00Z", "characters": ["ada"],
        "source": { "data": "/srv/data", "cache": "/srv/cache" }, "entries": entries,
        "database": { "bytes": DATABASE.len(), "block_bytes": 4096, "blocks": [block_hash(DATABASE.as_bytes())] },
    });
    if secrets_left_out && let Some(fields) = manifest.as_object_mut() {
        let _flag = fields.insert("secrets_left_out".to_owned(), json!(true));
    }
    manifest
}

fn packed(parts: &[(&str, &str)]) -> String {
    let mut builder = tar::Builder::new(Vec::new());
    for (name, text) in parts {
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Regular);
        header.set_size(u64::try_from(text.len()).unwrap());
        header.set_mode(0o644);
        builder
            .append_data(&mut header, name, text.as_bytes())
            .unwrap();
    }
    String::from_utf8(builder.into_inner().unwrap()).unwrap()
}

fn backing_up(packed_delta: String, answer: Value) -> StandIn {
    let delta: &'static str = Box::leak(packed_delta.into_boxed_str());
    StandIn::start(&["ada"], None, move |_, frame| {
        if frame["type"] == "hello" {
            return vec![hello()];
        }
        let name = frame.get("name").and_then(Value::as_str);
        let path = frame.get("path").and_then(Value::as_str);
        match (name, path) {
            (Some("export_backup"), _) => {
                let mut data = answer.clone();
                if let Some(fields) = data.as_object_mut() {
                    let _sized = fields.insert("bytes".to_owned(), json!(delta.len()));
                }
                output(frame, data)
            }
            (Some("import_archive"), _) => output(
                frame,
                json!({ "characters": ["ada"], "skipped": [], "restored": [], "kept": [] }),
            ),
            (_, Some("/api/transfers/t-down")) => {
                vec![json!({ "type": "http", "status": 200, "raw": delta })]
            }
            (_, Some("/api/transfers")) => vec![json!({
                "type": "http", "status": 200,
                "body": { "transfer": "t-up", "bytes": frame["content"].as_str().map_or(0, str::len) },
            })],
            _ => Vec::new(),
        }
    })
}

#[test]
fn a_backup_downloads_everything_once_then_only_what_changed_and_the_folder_imports_whole() {
    let home = tempfile::tempdir().unwrap();
    let folder = home.path().join("backup");
    let target = folder.to_str().unwrap();
    let first_files = [
        (
            "workspace/ada/SOUL.md",
            "You are ada.\n",
            "1700000000000000000",
        ),
        ("workspace/ada/notes.md", "one\n", "1700000000000000001"),
    ];
    let first_manifest = listed(&first_files, true).to_string();
    let first = backing_up(
        packed(&[
            ("workspace/ada/SOUL.md", "You are ada.\n"),
            ("workspace/ada/notes.md", "one\n"),
            ("data/shore.db", DATABASE),
            ("manifest.json", &first_manifest),
        ]),
        json!({ "characters": ["ada"], "archive": "/spool/backup.tar", "transfer": "t-down", "files": 2, "files_sent": 2, "blocks": 1, "blocks_sent": 1, "secrets_left_out": true }),
    );
    let fresh = run(
        &first,
        home.path(),
        &["export", "--all", "--output", target],
    );
    assert!(fresh.status.success(), "{fresh:?}");
    assert_eq!(
        String::from_utf8_lossy(&fresh.stdout),
        format!(
            "Backed up ada and the global configuration to {target}.\n\
             Downloaded everything (0 MB); exporting to this folder again only sends what changed.\n\
             The provider keys stored on the daemon were left out; --include-secrets backs them up too, in plain text.\n"
        )
    );
    assert_eq!(String::from_utf8_lossy(&fresh.stderr), "");
    assert_eq!(
        std::fs::read_to_string(folder.join("workspace/ada/notes.md")).unwrap(),
        "one\n"
    );

    let later_files = [
        (
            "workspace/ada/SOUL.md",
            "You are ada.\n",
            "1700000000000000000",
        ),
        (
            "workspace/ada/notes.md",
            "two, longer\n",
            "1700000000000000005",
        ),
    ];
    let later_manifest = listed(&later_files, false).to_string();
    let later = backing_up(
        packed(&[
            ("workspace/ada/notes.md", "two, longer\n"),
            ("manifest.json", &later_manifest),
        ]),
        json!({ "characters": ["ada"], "archive": "/spool/backup.tar", "transfer": "t-down", "files": 2, "files_sent": 1, "blocks": 1, "blocks_sent": 0 }),
    );
    let again = run(
        &later,
        home.path(),
        &["export", "--all", "--output", target],
    );
    assert!(again.status.success(), "{again:?}");
    assert_eq!(
        String::from_utf8_lossy(&again.stdout),
        format!(
            "Backed up ada and the global configuration to {target}.\n\
             Changed since the last export: 1 of 2 files and 0 of 1 database blocks (0 MB downloaded).\n"
        )
    );
    assert_eq!(
        at(nth(&later.commands("export_backup"), 0), &["args"]),
        &json!({ "base": "t-up" }),
        "the folder's own listing goes up first"
    );
    let base: Value = serde_json::from_str(
        at(nth(&later.frames(), 1), &["content"])
            .as_str()
            .unwrap_or_default(),
    )
    .unwrap();
    assert_eq!(
        (at(&base, &["entries"]), at(&base, &["database"])),
        (
            at(&listed(&first_files, false), &["entries"]),
            at(&listed(&first_files, false), &["database"])
        ),
        "{base}"
    );
    assert_eq!(
        std::fs::read_to_string(folder.join("workspace/ada/notes.md")).unwrap(),
        "two, longer\n"
    );

    let imported = run(&later, home.path(), &["import", target]);
    assert!(imported.status.success(), "{imported:?}");
    assert_eq!(
        at(nth(&later.commands("import_archive"), 0), &["args"]),
        &json!({ "transfer": "t-up" })
    );
    let uploads: Vec<Value> = later
        .frames()
        .into_iter()
        .filter(|frame| frame["path"] == "/api/transfers")
        .collect();
    let restored = at(nth(&uploads, 1), &["content"])
        .as_str()
        .unwrap_or_default();
    let mut names: Vec<String> = tar::Archive::new(restored.as_bytes())
        .entries()
        .unwrap()
        .map(|entry| entry.unwrap().path().unwrap().display().to_string())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "data/shore.db",
            "manifest.json",
            "workspace/ada/SOUL.md",
            "workspace/ada/notes.md"
        ]
    );
}

#[cfg(target_os = "linux")]
#[test]
fn on_a_terminal_a_transfer_says_what_it_is_doing_and_how_far_it_has_got() {
    let stand_in = daemon(ARCHIVE, ARCHIVE.len());
    let home = tempfile::tempdir().unwrap();
    let target = home.path().join("ada.shore.tar");
    let mut down = shore_in(home.path(), &stand_in.addr);
    let _down = down.args(["export", "ada", "--output", target.to_str().unwrap()]);
    let (saved, shown) = support::Terminal::run(down).finish();
    assert!(saved.success(), "{shown:?}");
    assert!(
        shown.starts_with(
            "Packing ada on the daemon...\r\n\rDownloading 0 of 0 MB (100%)\r\nExported ada to "
        ),
        "{shown:?}"
    );
    let archive = home.path().join("up.tar");
    std::fs::write(&archive, ARCHIVE).unwrap();
    let mut up = shore_in(home.path(), &stand_in.addr);
    let _up = up.args(["import", archive.to_str().unwrap()]);
    let (imported, sent) = support::Terminal::run(up).finish();
    assert!(imported.success(), "{sent:?}");
    assert_eq!(
        sent,
        "\rUploading 0 of 0 MB (100%)\r\nImported character ada.\r\nLeft alone, already here: bo.\r\n"
    );
}
