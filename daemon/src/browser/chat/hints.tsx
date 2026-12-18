import { useKeyBindings } from "../app/key_bindings.ts";
import { chordParts, type ShortcutId } from "../app/shortcuts.ts";

const HINTS: readonly (readonly [string, readonly ShortcutId[]])[] = [
  ["move", ["next-message", "previous-message"]],
  ["copy", ["copy-message"]],
  ["quote", ["quote-message"]],
  ["edit", ["edit-message"]],
];

export function MessageHints() {
  const [bindings] = useKeyBindings();
  const hints = [...HINTS.map(([words, ids]) => [words, ids.flatMap((id) => bindings[id][0] ?? [])] as const), ["back", ["Escape"]] as const];
  return <span className="message-hints" aria-hidden="true">
    {hints.filter(([, chords]) => chords.length > 0).map(([words, chords]) => <span key={words}>{chords.flatMap((chord) => chordParts(chord)).map((part, index) => <kbd key={index}>{part}</kbd>)}{words}</span>)}
  </span>;
}
