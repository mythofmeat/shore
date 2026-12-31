import { byName } from "../sidebar/order.ts";
import type { ProjectLine } from "./ProjectsPage.tsx";
import { wakesADay, type Wake } from "./wakes.ts";

type Order = "ascending" | "descending";

export const COLUMNS = [
  { by: "name", label: "Project", first: "ascending" },
  { by: "threads", label: "Threads", first: "descending" },
  { by: "background", label: "In the background", first: "descending" },
  { by: "last", label: "Last active", first: "descending" },
] as const;

export type Column = (typeof COLUMNS)[number]["by"];
export interface Sort { by: Column; order: Order }

const NEWEST: Sort = { by: "last", order: "descending" };

export function parseSort(stored: string): Sort {
  const [by, order] = stored.split(" ");
  const column = COLUMNS.find((each) => each.by === by);
  return column === undefined || (order !== "ascending" && order !== "descending") ? NEWEST : { by: column.by, order };
}

export function sortText({ by, order }: Sort): string {
  return `${by} ${order}`;
}

export function sortedBy(now: Sort, by: Column): Sort {
  if (now.by === by) return { by, order: now.order === "ascending" ? "descending" : "ascending" };
  return { by, order: COLUMNS.find((each) => each.by === by)?.first ?? "ascending" };
}

export function sortLines(lines: readonly ProjectLine[], { by, order }: Sort, wakes: readonly Wake[], now: number): ProjectLine[] {
  const turn = order === "ascending" ? 1 : -1;
  if (by === "name") return lines.toSorted((a, b) => turn * byName(a.project.name, b.project.name));
  const values = new Map(lines.map((line) => [line, by === "threads" ? line.heard.length
    : by === "last" ? (line.last === undefined ? undefined : Date.parse(line.last))
    : line.reminders.length === 0 ? undefined : wakesADay(line.reminders, wakes, now)]));
  return lines.toSorted((a, b) => {
    const [one, other] = [values.get(a), values.get(b)];
    return one === undefined || other === undefined ? Number(one === undefined) - Number(other === undefined) : turn * (one - other);
  });
}
