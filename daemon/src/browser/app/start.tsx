import { createRoot, type Root } from "react-dom/client";
import { App } from "./App.tsx";

export function startApp(): Root {
  const element = document.getElementById("root");
  if (element === null) throw new Error("Missing Shore application root");
  const root = createRoot(element);
  root.render(<App />);
  return root;
}
