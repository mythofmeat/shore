import { useState } from "react";
import { Dialog } from "../ui/controls.tsx";
import { toasts } from "../ui/toast.tsx";
import { navigate } from "../app/route.ts";
import { workspace } from "../app/state.ts";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function NewCharacterDialog({ close }: { close: () => void }) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const trimmed = name.trim();
      const soul = prompt.trim();
      await workspace.actions.run("create_character", soul === "" ? { name: trimmed } : { name: trimmed, prompt: soul });
      await workspace.refreshNavigation();
      await workspace.actions.run("switch_character", { name: trimmed });
      navigate({ view: "chat" });
      toasts.show(`Created ${trimmed}`);
      close();
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
  };
  return <Dialog title="New character" close={close}>
    <form className="form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="field"><span>System prompt <span className="muted">(optional)</span></span><textarea className="input textarea" rows={4} placeholder="Who is this character? You can edit this anytime in Settings › Characters." value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
      {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className="button primary" disabled={busy || name.trim() === ""}>{busy ? "Creating…" : "Create"}</button></div>
    </form>
  </Dialog>;
}
