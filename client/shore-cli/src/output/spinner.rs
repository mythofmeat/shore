use std::io::Write;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use crossterm::terminal::{Clear, ClearType};
use tokio::task::JoinHandle;

use super::abbreviate_model;

struct SpinnerState {
    phase: String,
    model: Option<String>,
    start: Instant,
    active: bool,
}

fn lock_state(state: &Mutex<SpinnerState>) -> MutexGuard<'_, SpinnerState> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct StreamSpinner {
    state: Arc<Mutex<SpinnerState>>,
    handle: Option<JoinHandle<()>>,
    is_terminal: bool,
    cleared: bool,
}

fn format_spinner_line(phase: &str, model: Option<&str>, elapsed_secs: f64) -> String {
    let label = match phase {
        "thinking" => "thinking...",
        "" => "generating...",
        other => other,
    };
    match model {
        Some(m) => format!("({label} {elapsed_secs:.1}s \u{00b7} {m}) "),
        None => format!("({label} {elapsed_secs:.1}s) "),
    }
}

fn line_of(state: &Mutex<SpinnerState>) -> Option<String> {
    let s = lock_state(state);
    if !s.active {
        return None;
    }
    let elapsed = s.start.elapsed().as_secs_f64();
    let model_abbrev = s.model.as_deref().map(abbreviate_model);
    Some(format_spinner_line(&s.phase, model_abbrev, elapsed))
}

impl StreamSpinner {
    pub(crate) fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(SpinnerState {
                phase: String::new(),
                model: None,
                start: Instant::now(),
                active: false,
            })),
            handle: None,
            is_terminal: crate::output::stdout().is_terminal(),
            cleared: false,
        }
    }

    pub(crate) fn start(&mut self) {
        if !self.is_terminal {
            return;
        }
        self.cleared = false;
        {
            let mut s = lock_state(&self.state);
            s.start = Instant::now();
            s.active = true;
        }

        let state = Arc::clone(&self.state);
        self.handle = Some(tokio::spawn(async move {
            let mut first = true;
            loop {
                if first {
                    first = false;
                } else {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
                let Some(line) = line_of(&state) else {
                    break;
                };
                let stdout = crate::output::stdout();
                let mut out = stdout.lock();
                let _ignored = write!(out, "\r");
                _ = crossterm::execute!(out, Clear(ClearType::CurrentLine));
                super::vocab::paint(&mut out, super::vocab::Tone::Muted, &line);
                _ = out.flush();
            }
        }));
    }

    pub(crate) fn set_phase(&self, phase: &str) {
        let mut s = lock_state(&self.state);
        phase.clone_into(&mut s.phase);
    }

    pub(crate) fn set_model(&self, model: Option<String>) {
        let mut s = lock_state(&self.state);
        s.model = model;
    }

    pub(crate) fn is_active(&self) -> bool {
        lock_state(&self.state).active
    }

    pub(crate) async fn clear(&mut self) {
        if self.cleared {
            return;
        }
        self.cleared = true;
        {
            let mut s = lock_state(&self.state);
            s.active = false;
        }
        if let Some(h) = self.handle.take() {
            let _ignored = h.await;
        }
        if self.is_terminal {
            let stdout = crate::output::stdout();
            let mut out = stdout.lock();
            let _ignored = write!(out, "\r");
            _ = crossterm::execute!(out, Clear(ClearType::CurrentLine));
            _ = out.flush();
        }
    }

    pub(crate) async fn stop(&mut self) {
        self.clear().await;
    }

    pub(crate) fn restart(&mut self) {
        self.cleared = false;
        self.start();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spinner_line_names_the_phase_how_long_it_has_run_and_the_model() {
        assert_eq!(
            format_spinner_line("thinking", Some("opus"), 1.26),
            "(thinking... 1.3s \u{00b7} opus) "
        );
        assert_eq!(format_spinner_line("", None, 0.0), "(generating... 0.0s) ");
        assert_eq!(format_spinner_line("tool", None, 12.0), "(tool 12.0s) ");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_started_spinner_shows_the_latest_phase_and_model() {
        let mut spinner = StreamSpinner {
            is_terminal: true,
            ..StreamSpinner::new()
        };
        assert_eq!(line_of(&spinner.state), None, "not started yet");
        assert!(!spinner.is_active());
        spinner.start();
        assert!(spinner.is_active());
        assert!(
            line_of(&spinner.state).is_some_and(|line| line.starts_with("(generating... ")),
            "it starts out generating"
        );
        spinner.set_phase("thinking");
        spinner.set_model(Some("claude-opus-4-20250514".to_owned()));
        let line = line_of(&spinner.state).unwrap_or_default();
        assert!(
            line.starts_with("(thinking... ") && line.ends_with("s \u{00b7} claude-opus-4) "),
            "{line:?}"
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_spinner_never_starts_where_output_is_not_a_terminal() {
        let mut spinner = StreamSpinner {
            is_terminal: false,
            ..StreamSpinner::new()
        };
        spinner.start();
        assert!(!spinner.is_active());
        assert_eq!(line_of(&spinner.state), None);
    }
}
