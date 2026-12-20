import { applyFontSize, storedFontSize } from "./font_size.ts";
import { INTERFACE_KEY, redirection } from "./interface_version.ts";
import { applyTheme, storedTheme } from "./theme.ts";

function pageStorage(): Storage | undefined {
  try { return localStorage; } catch { return undefined; }
}

const storage = pageStorage();
const root = document.documentElement;
applyTheme(storedTheme(storage), root);
applyFontSize(storedFontSize(storage), root);
if (storage?.getItem("shore.message-font") === "sans") root.dataset["messageFont"] = "sans";
const elsewhere = redirection(storage?.getItem(INTERFACE_KEY) ?? null, location);
if (elsewhere !== undefined) location.replace(elsewhere);
