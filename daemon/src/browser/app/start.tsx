import { createRoot, type Root } from "react-dom/client";
import { keepEditedDrafts } from "../chat/text_editor.ts";
import { App } from "./App.tsx";

export function startApp(): Root {
  const element = document.getElementById("root");
  if (element === null) throw new Error("Missing Shore application root");
  keepEditedDrafts();
  const root = createRoot(element);
  root.render(<App />);
  return root;
}
