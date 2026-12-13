import type { WebArchiveInfo, WebRequestInfo } from "../../protocol/web.ts";

export function parsePairs(text: string): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const index = line.indexOf("=");
    if (index <= 0) throw new Error(`Use key=value on each line: “${line.trim()}”`);
    pairs[line.slice(0, index).trim()] = line.slice(index + 1);
  }
  return pairs;
}

export function requestStatus(request: WebRequestInfo): { text: string; tone: "ok" | "wait" | "bad" } {
  switch (request.phase) {
    case "running": return { text: "Still running", tone: "wait" };
    case "uncertain": return { text: "Outcome unknown: the connection dropped before it finished. Check the affected thread or setting before trying again.", tone: "bad" };
    case "completed": return { text: "Completed", tone: "ok" };
    case "failed": return { text: request.error?.message ?? "Failed", tone: "bad" };
    case "cancelled": return { text: "Cancelled", tone: "wait" };
    case "superseded": return { text: "Replaced by newer work", tone: "wait" };
  }
}

export function archiveStatus(archive: WebArchiveInfo): { text: string; tone: "ok" | "wait" | "bad" } {
  switch (archive.phase) {
    case "uploading": return { text: "Uploading…", tone: "wait" };
    case "exporting": return { text: "Preparing the export…", tone: "wait" };
    case "importing": return { text: "Importing…", tone: "wait" };
    case "ready": return { text: archive.downloadable ? "Ready to download" : "Uploaded, ready to import", tone: "ok" };
    case "imported": return { text: archive.result?.name === "import_character" ? `Imported ${archive.result.data.character}` : "Imported", tone: "ok" };
    case "failed": return { text: archive.error ?? "Failed", tone: "bad" };
    case "uncertain": return { text: "The import may or may not have finished. Check the character list before trying again.", tone: "bad" };
  }
}

export function sourceLabel(source: string | null | undefined, character: string | null): string | undefined {
  if (source === null || source === undefined || source === "") return undefined;
  if (source === "character") return `Chosen for ${character ?? "this character"}`;
  if (source.startsWith("inherits chat")) return `Same as chat${source.slice("inherits chat".length)}`;
  if (source.startsWith("thread ")) return `Chosen for thread ${source.slice(7)}`;
  if (source.startsWith("project ")) return `Chosen for project ${source.slice(8)}`;
  if (source.startsWith("inherits project ")) return `Same as project ${source.slice(17)}`;
  if (source === "first in catalog") return "First model in the catalog";
  if (source === "thread-default") return `Uses ${character ?? "the character"}’s default`;
  if (/^[\w.]+\.model$/.test(source)) return `From the configuration (${source})`;
  return source;
}

const CALL_TYPES: Readonly<Record<string, string>> = {
  message: "Reply", tool_loop: "Reply, after a tool", wake: "Wake", wake_tool_loop: "Wake, after a tool", compaction: "Compaction", label: "Segment label",
  subagent: "Subagent", keepalive: "Cache keepalive", memory_query: "Memory search", dreaming: "Dreaming", dreaming_tool_loop: "Dreaming, after a tool",
  message_with_tools: "Reply that used tools", message_no_tools: "Reply without tools",
};

export function callTypeLabel(type: string): string {
  return CALL_TYPES[type] ?? type;
}

const COST_SOURCES: Readonly<Record<string, string>> = { provider_reported: "Reported by the provider", subscription: "Subscription", pricing_catalog: "Price list", unknown: "Unknown" };

export function costSourceLabel(source: string): string {
  return COST_SOURCES[source] ?? source;
}

function hourText(hour: number): string {
  return `${String(hour % 24).padStart(2, "0")}:00`;
}

export function hourRanges(on: readonly boolean[]): string[] {
  if (on.every(Boolean)) return ["all day"];
  const start = on.findIndex((value) => !value);
  const ranges: string[] = [];
  let from: number | undefined;
  for (let step = 1; step <= on.length; step++) {
    const hour = (start + step) % on.length;
    if (on[hour] === true && from === undefined) from = hour;
    if (on[hour] !== true && from !== undefined) { ranges.push(`${hourText(from)}–${hourText(hour)}`); from = undefined; }
  }
  return ranges;
}
