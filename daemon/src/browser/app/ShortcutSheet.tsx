import { Dialog } from "../ui/controls.tsx";
import { Keys } from "../ui/keys.tsx";
import { useKeyBindings } from "./key_bindings.ts";
import { navigate } from "./route.ts";
import { PLACE_NOTES, SHORTCUT_PLACES, shortcutRows } from "./shortcuts.ts";
import { enterSends, vimMode } from "./state.ts";

export function ShortcutSheet({ close }: { close: () => void }) {
  const [bindings] = useKeyBindings();
  const rows = shortcutRows(bindings, enterSends(), vimMode());
  return <Dialog title="Keyboard shortcuts" close={close} wide footer={<button type="button" className="button" onClick={() => { close(); navigate({ view: "settings", page: "keyboard" }); }}>Change shortcuts…</button>}>
    <div className="shortcut-sheet">
      {SHORTCUT_PLACES.map((place) => <section key={place} aria-label={place}>
        <h3>{place}</h3>
        {PLACE_NOTES[place] === undefined ? null : <p className="form-hint">{PLACE_NOTES[place]}</p>}
        <dl>{rows.filter((row) => row.where === place && row.keys.length > 0).map((row) => <div key={row.description}><dt>{row.description}</dt><dd className="keys"><Keys keys={row.keys} /></dd></div>)}</dl>
      </section>)}
    </div>
  </Dialog>;
}
