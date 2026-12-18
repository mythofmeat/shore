import { chordParts, chordText } from "../app/shortcuts.ts";

export function Keys({ keys }: { keys: readonly string[] }) {
  if (keys.length === 0) return <span className="setting-description">Unassigned</span>;
  return <>{keys.map((chord) => <span key={chord} className="chord" aria-label={chordText(chord)}>{chordParts(chord).map((part, index) => <kbd key={index}>{part}</kbd>)}</span>)}</>;
}

export function withKeys(label: string, chord: string | undefined): string {
  return chord === undefined ? label : `${label} (${chordText(chord)})`;
}
