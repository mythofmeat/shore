use std::path::{Path, PathBuf};

use serde::Deserialize;
use tracing::{debug, warn};

use crate::swp_client::connection::ServerAddr;
use crate::swp_client::error::{ClientError, DiscoveryKind, Result};

#[derive(Deserialize, Debug, Clone)]
pub(crate) struct InstanceEntry {
    #[serde(default)]
    pub id: Option<String>,
    pub addr: String,
    #[serde(default)]
    pub pid: Option<u32>,
}

type InstancesFile = Vec<InstanceEntry>;

pub(crate) fn instances_path() -> PathBuf {
    crate::dirs::runtime_dir().join("instances.json")
}

fn read_instances_from_path(path: &Path) -> Result<Vec<InstanceEntry>> {
    debug!(path = %path.display(), "reading instances file");
    let data = std::fs::read_to_string(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            ClientError::Discovery {
                kind: DiscoveryKind::RegistryMissing,
                message: format!("instances registry not found at {}", path.display()),
            }
        } else {
            ClientError::Discovery {
                kind: DiscoveryKind::Io,
                message: format!("cannot read instances registry {}: {e}", path.display()),
            }
        }
    })?;
    if data.trim().is_empty() {
        return Ok(Vec::new());
    }
    let entries: InstancesFile =
        serde_json::from_str(&data).map_err(|e| ClientError::Discovery {
            kind: DiscoveryKind::RegistryCorrupt,
            message: format!("corrupt instances registry {}: {e}", path.display()),
        })?;
    let total = entries.len();
    let live: Vec<_> = entries
        .into_iter()
        .filter(|entry| !entry.addr.is_empty() && entry_alive(entry))
        .collect();
    debug!(total, live = live.len(), "discovered daemon instances");
    Ok(live)
}

fn entry_alive(entry: &InstanceEntry) -> bool {
    entry.pid.is_none_or(|pid| !process_is_gone(pid))
}

#[cfg_attr(
    unix,
    expect(
        unsafe_code,
        reason = "process liveness probe uses libc::kill(pid, 0), which has no safe std wrapper"
    )
)]
fn process_is_gone(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid_t) = libc::pid_t::try_from(pid) else {
            return true;
        };
        // SAFETY: signal 0 performs permission/existence checking only. `pid_t`
        let rc = unsafe { libc::kill(pid_t, 0) };
        rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }
    #[cfg(not(unix))]
    {
        _ = pid;
        false
    }
}

fn discover_from_path(path: &Path) -> Result<ServerAddr> {
    let entries = read_instances_from_path(path)?;
    match entries.as_slice() {
        [] => Err(ClientError::Discovery {
            kind: DiscoveryKind::RegistryEmpty,
            message: "instances registry has no live entries".into(),
        }),
        [only] => Ok(ServerAddr(only.addr.clone())),
        several => Err(ClientError::Discovery {
            kind: DiscoveryKind::Ambiguous,
            message: format!(
                "{} daemons are running ({}) — name one with --addr or SHORE_ADDR, \
                 or set default_address in client.toml",
                several.len(),
                describe_instances(several)
            ),
        }),
    }
}

fn describe_instances(entries: &[InstanceEntry]) -> String {
    entries
        .iter()
        .map(|e| match e.id.as_deref() {
            Some(id) => format!("{id} at {}", e.addr),
            None => e.addr.clone(),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

pub(crate) const DEFAULT_ADDR: &str = "http://127.0.0.1:7340";

pub fn discover_or_default() -> Result<ServerAddr> {
    let client_default =
        crate::swp_client::client_config::load_client_config().and_then(|cfg| cfg.default_address);
    discover_or_default_from_path(&instances_path(), client_default)
}

fn discover_or_default_from_path(
    path: &Path,
    client_default_address: Option<String>,
) -> Result<ServerAddr> {
    if let Some(addr) = client_default_address {
        debug!(addr = %addr, "using address from client.toml");
        return Ok(ServerAddr(addr));
    }

    match discover_from_path(path) {
        Ok(addr) => {
            debug!(addr = ?addr, "resolved daemon via instance discovery");
            Ok(addr)
        }
        Err(e) if should_fallback_to_default(&e) => {
            warn!(error = %e, fallback = DEFAULT_ADDR, "instance discovery failed, using default address");
            Ok(ServerAddr(DEFAULT_ADDR.to_owned()))
        }
        Err(e) => Err(e),
    }
}

fn should_fallback_to_default(err: &ClientError) -> bool {
    matches!(
        err,
        ClientError::Discovery { kind, .. }
            if matches!(kind, DiscoveryKind::RegistryMissing | DiscoveryKind::RegistryEmpty)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_refuses_to_choose_between_live_daemons() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("instances.json");
        std::fs::write(
            &path,
            serde_json::json!([
                { "id": "work", "addr": "http://127.0.0.1:7340" },
                { "id": "play", "addr": "http://127.0.0.1:7341" },
                { "id": "quiet", "addr": "" },
            ])
            .to_string(),
        )
        .unwrap();

        let err = discover_from_path(&path).expect_err("two daemons should not resolve");
        let ClientError::Discovery { kind, message } = err else {
            panic!("expected a discovery error");
        };
        assert_eq!(kind, DiscoveryKind::Ambiguous);
        assert!(
            message.contains("work at http://127.0.0.1:7340"),
            "{message}"
        );
        assert!(
            message.contains("play at http://127.0.0.1:7341"),
            "{message}"
        );
        assert!(
            message.starts_with("2 daemons"),
            "a daemon with no listener isn't counted: {message}"
        );
    }

    fn registry(contents: &str) -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("instances.json");
        std::fs::write(&path, contents).unwrap();
        (tmp, path)
    }

    fn kind_of<T: std::fmt::Debug>(result: Result<T>) -> DiscoveryKind {
        match result {
            Err(ClientError::Discovery { kind, .. }) => kind,
            other => panic!("expected a discovery error, got {other:?}"),
        }
    }

    #[test]
    fn a_daemon_whose_process_has_gone_is_not_counted_and_one_without_a_pid_is() {
        let mut finished = std::process::Command::new("true").spawn().unwrap();
        let gone = finished.id();
        let _status = finished.wait().unwrap();
        let (_tmp, path) = registry(
            &serde_json::json!([
                { "id": "gone", "addr": "http://127.0.0.1:7341", "pid": gone },
                { "id": "impossible", "addr": "http://127.0.0.1:7342", "pid": u32::MAX },
                { "id": "here", "addr": "http://127.0.0.1:7343", "pid": std::process::id() },
                { "id": "unknown", "addr": "http://127.0.0.1:7344" },
            ])
            .to_string(),
        );
        let live: Vec<String> = read_instances_from_path(&path)
            .unwrap()
            .into_iter()
            .map(|entry| entry.addr)
            .collect();
        assert_eq!(live, ["http://127.0.0.1:7343", "http://127.0.0.1:7344"]);
    }

    #[test]
    fn a_registry_that_cannot_be_read_says_whether_it_is_missing_unreadable_or_corrupt() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(
            kind_of(read_instances_from_path(&tmp.path().join("instances.json"))),
            DiscoveryKind::RegistryMissing
        );
        assert_eq!(
            kind_of(read_instances_from_path(tmp.path())),
            DiscoveryKind::Io
        );
        let (_corrupt, corrupt) = registry("[{");
        assert_eq!(
            kind_of(read_instances_from_path(&corrupt)),
            DiscoveryKind::RegistryCorrupt
        );
        let (_blank, blank) = registry("  \n");
        assert!(read_instances_from_path(&blank).unwrap().is_empty());
    }

    #[test]
    fn the_client_s_own_default_wins_and_only_a_missing_or_empty_registry_falls_back() {
        let (_one, one) =
            registry(&serde_json::json!([{ "addr": "http://127.0.0.1:7341" }]).to_string());
        assert_eq!(
            discover_or_default_from_path(&one, Some("https://shore.example".to_owned()))
                .unwrap()
                .0,
            "https://shore.example"
        );
        assert_eq!(
            discover_or_default_from_path(&one, None).unwrap().0,
            "http://127.0.0.1:7341"
        );
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(
            discover_or_default_from_path(&tmp.path().join("instances.json"), None)
                .unwrap()
                .0,
            DEFAULT_ADDR
        );
        let (_empty, empty) = registry("[]");
        assert_eq!(
            discover_or_default_from_path(&empty, None).unwrap().0,
            DEFAULT_ADDR
        );
        let (_two, two) = registry(
            &serde_json::json!([{ "addr": "http://127.0.0.1:7341" }, { "addr": "http://127.0.0.1:7342" }])
                .to_string(),
        );
        assert_eq!(
            kind_of(discover_or_default_from_path(&two, None)),
            DiscoveryKind::Ambiguous
        );
        assert_eq!(
            kind_of(discover_or_default_from_path(tmp.path(), None)),
            DiscoveryKind::Io
        );
    }
}
