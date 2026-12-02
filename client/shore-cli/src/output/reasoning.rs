fn continues_the_line(first: char, second: Option<char>) -> bool {
    match first {
        ' ' => second.is_some_and(|c| !c.is_whitespace() && !matches!(c, '-' | '*' | '+')),
        ',' | '.' | ';' | ':' | '!' | '?' => second.is_none_or(char::is_whitespace),
        _ => false,
    }
}

fn looks_like_fragment_separator_stream(text: &str) -> bool {
    let mut long_breaks = 0_usize;
    let mut break_len = 0_usize;

    for c in text.chars() {
        if c == '\n' {
            break_len = break_len.saturating_add(1);
        } else {
            if break_len >= 3 {
                long_breaks = long_breaks.saturating_add(1);
            }
            break_len = 0;
        }
    }
    if break_len >= 3 {
        long_breaks = long_breaks.saturating_add(1);
    }

    let fragments = text.split('\n').filter(|line| !line.is_empty()).count();
    let short_fragments = text
        .split('\n')
        .filter(|line| !line.is_empty() && line.trim().chars().count() <= 24)
        .count();

    fragments >= 8
        && long_breaks >= 6
        && short_fragments.saturating_mul(4) >= fragments.saturating_mul(3)
        && long_breaks.saturating_mul(4) >= fragments
}

fn last_word_is_uppercase(text: &str) -> bool {
    let word: Vec<char> = text
        .trim_end_matches('.')
        .chars()
        .rev()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    word.iter().any(|c| c.is_alphabetic())
        && word
            .iter()
            .filter(|c| c.is_alphabetic())
            .all(|c| c.is_uppercase())
}

fn rejoin_fragment_separator_stream(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for fragment in text.split('\n').filter(|line| !line.is_empty()) {
        let first = fragment.chars().next();
        let prior = out.chars().next_back();
        let sentence_break = prior.is_some_and(|c| matches!(c, '.' | '!' | '?' | ';' | ':'));
        let filename_extension = prior == Some('.') && last_word_is_uppercase(&out);
        if first.is_some_and(char::is_alphanumeric) && sentence_break && !filename_extension {
            out.push(' ');
        }
        out.push_str(fragment);
    }
    out
}

pub(crate) fn reflow_reasoning(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    if looks_like_fragment_separator_stream(&normalized) {
        return rejoin_fragment_separator_stream(&normalized);
    }

    let mut out = String::with_capacity(text.len());
    let mut breaks = String::new();
    let mut chars = normalized.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\n' {
            breaks.push(c);
            continue;
        }
        if !breaks.is_empty() {
            if !continues_the_line(c, chars.peek().copied()) {
                out.push_str(&breaks);
            }
            breaks.clear();
        }
        out.push(c);
    }
    out.push_str(&breaks);
    out
}

pub(crate) fn settled_reasoning(text: &str) -> String {
    reflow_reasoning(text).trim_end_matches('\n').to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_broken_mid_sentence_is_joined_and_paragraphs_and_lists_keep_their_breaks() {
        assert_eq!(
            reflow_reasoning("Thinking about\n the cache\n.\r\n\r\nNext:\n - check"),
            "Thinking about the cache.\n\nNext:\n - check"
        );
        assert_eq!(settled_reasoning("Done.\n\n"), "Done.");
    }

    #[test]
    fn reasoning_streamed_as_short_fragments_between_blank_runs_is_joined_back_into_sentences() {
        let fragments = [
            "The user",
            " asks about",
            " the light",
            "house.",
            " It is",
            " lit.",
            "Check",
            " README.",
            "md",
            " first:",
            "then",
            " answer.",
        ];
        assert_eq!(
            reflow_reasoning(&fragments.join("\n\n\n")),
            "The user asks about the lighthouse. It is lit. Check README.md first: then answer."
        );
    }

    #[test]
    fn reasoning_that_only_looks_a_little_like_a_fragment_stream_keeps_its_breaks() {
        let words = [
            "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight",
        ];
        let unchanged = |text: String| assert_eq!(reflow_reasoning(&text), text);
        unchanged(words.join("\n"));
        unchanged(format!(
            "{}\n{}\n{}",
            words.get(..6).unwrap_or_default().join("\n\n\n"),
            "Seven",
            "Eight"
        ));
        unchanged(words.get(..7).unwrap_or_default().join("\n\n\n"));
        unchanged(
            words
                .map(|word| format!("{word} is a line too long to be a fragment"))
                .join("\n\n\n"),
        );
    }
}
