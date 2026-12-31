const SIGN_MS = 5_000;
const SIGNS = ["pointerdown", "wheel", "keydown"] as const;

function onTouchScreen(): boolean {
  return matchMedia("(hover: none)").matches;
}

export function lookedAt(): boolean {
  return document.visibilityState === "visible" && (document.hasFocus() || onTouchScreen());
}

export class Presence {
  #last = -Infinity;

  here = (): boolean => lookedAt() && (onTouchScreen() || this.#justHere());

  sign(): void {
    this.#last = Date.now();
  }

  watch(cameBack: () => void): () => void {
    const watching = new AbortController();
    const { signal } = watching;
    const back = () => {
      this.sign();
      cameBack();
    };
    const signed = () => {
      if (this.#justHere()) this.sign();
      else back();
    };
    let pointer = "";
    const moved = ({ screenX, screenY }: PointerEvent) => {
      const at = `${String(screenX)} ${String(screenY)}`;
      const still = pointer === "" || pointer === at;
      pointer = at;
      if (!still) signed();
    };
    for (const type of SIGNS) document.addEventListener(type, signed, { capture: true, passive: true, signal });
    document.addEventListener("pointermove", moved, { capture: true, signal });
    document.addEventListener("visibilitychange", back, { signal });
    addEventListener("focus", back, { signal });
    back();
    return () => { watching.abort(); };
  }

  #justHere(): boolean {
    return Date.now() - this.#last < SIGN_MS;
  }
}
