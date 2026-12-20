import { applyFontSize, storedFontSize } from "./font_size.ts";
import { ASKS_FOR_V3, INTERFACE_KEY, redirection } from "./interface_version.ts";
import { readStored, writeStored } from "./stored.ts";
import { applyTheme, storedTheme } from "./theme.ts";

function pageStorage(): Storage | undefined {
  try { return localStorage; } catch { return undefined; }
}

const storage = pageStorage();
const root = document.documentElement;
applyTheme(storedTheme(storage), root);
applyFontSize(storedFontSize(storage), root);
if (storage?.getItem("shore.message-font") === "sans") root.dataset["messageFont"] = "sans";
if (location.search === ASKS_FOR_V3) writeStored(INTERFACE_KEY, "v3");
const elsewhere = redirection(readStored(INTERFACE_KEY), location);
if (elsewhere !== undefined) location.replace(elsewhere);
