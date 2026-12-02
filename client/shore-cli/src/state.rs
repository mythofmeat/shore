pub(crate) use shore_common::active_character::{
    clear_active_character, clear_active_thread, read_active_character, read_active_thread,
    write_active_character, write_active_thread,
};

pub(crate) fn resolve_display_character(
    daemon_selected: Option<&str>,
    requested: Option<&str>,
) -> String {
    daemon_selected
        .filter(|s| !s.is_empty())
        .or(requested.filter(|s| !s.is_empty()))
        .unwrap_or("Assistant")
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::resolve_display_character;

    #[test]
    fn the_character_shown_is_the_one_the_daemon_serves_else_the_one_asked_for_else_assistant() {
        assert_eq!(resolve_display_character(Some("ada"), Some("bo")), "ada");
        assert_eq!(resolve_display_character(Some(""), Some("bo")), "bo");
        assert_eq!(resolve_display_character(None, Some("bo")), "bo");
        assert_eq!(resolve_display_character(Some(""), Some("")), "Assistant");
        assert_eq!(resolve_display_character(None, None), "Assistant");
    }
}
