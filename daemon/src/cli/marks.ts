import type { MarkReportGrouping } from "../protocol/operations.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { field, listed, text, textOr, whole } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, text as given, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { empty, Rows, section, Table } from "./vocab.ts";

const GROUPINGS: readonly MarkReportGrouping[] = ["model", "week"];
const RECEIVED = ["regenerated", "liked", "disliked"] as const;

function number(value: number): string {
  return value === 0 ? "—" : String(value);
}

function share(part: number, all: number): string {
  return part === 0 ? "" : `${String(Math.round((part / all) * 100))}%`;
}

function counts(row: unknown): string[] {
  const attempts = whole(row, "attempts");
  return [number(attempts), ...RECEIVED.flatMap((key) => [number(whole(row, key)), share(whole(row, key), attempts)])];
}

function tagRows(screen: Screen, data: unknown, kind: string): string {
  const tags = listed(data, "tags").filter((tag) => text(tag, "kind") === kind);
  if (tags.length === 0) return "";
  const rows = new Rows();
  for (const tag of tags) rows.add(text(tag, "tag"), String(whole(tag, "count")));
  return `\n${section(screen, `${kind} tags`)}${rows.drawn(screen)}`;
}

export function marksText(screen: Screen, data: unknown): string {
  const byWeek = text(data, "by") === "week";
  const heading = section(screen, "marks", text(data, "last"));
  const rows = listed(data, "rows");
  if (rows.length === 0) return heading + empty(screen, "no replies recorded in this period");
  const labels = byWeek ? ["week of"] : ["model", "effort"];
  const columns = ["attempts", ...RECEIVED.flatMap((key) => [key, ""])];
  const table = new Table([...labels, ...columns], [...labels.map(() => "left" as const), ...columns.map(() => "right" as const)]);
  for (const row of rows) table.row([...(byWeek ? [text(row, "week")] : [textOr(row, "model", "unknown"), textOr(row, "effort", "—")]), ...counts(row)]);
  table.total([...labels.map((_label, at) => at === 0 ? "total" : ""), ...counts(field(data, "total"))]);
  return heading + table.drawn(screen) + tagRows(screen, data, "dislike") + tagRows(screen, data, "like");
}

async function showMarks(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const by = GROUPINGS.find((grouping) => grouping === given(invocation, "by"));
  const data = await connection.operation("mark_report", {
    last: given(invocation, "last") ?? null,
    character: invocation.leading.character ?? null,
    by: by ?? null,
  }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(marksText(screenOf(terminal), data));
}

export const MARKS: CommandSpec = {
  name: "marks",
  about: "Count how often replies were regenerated, liked or disliked, by model or by week",
  more: "Each attempt at a reply to your message counts once, under the model and effort of its first call. It counts as liked or disliked when the whole attempt was; a mark on words picked out counts only with its tags. Replies from before Shore recorded how each attempt was asked for are left out.",
  examples: ["shore marks", "shore marks --by week --last 2M", "shore -c ada marks --json"],
  options: [
    { long: "by", value: "GROUPING", choices: GROUPINGS, help: "Count by model and effort, or by the week the attempt was written in; defaults to model" },
    { long: "last", value: "PERIOD", suggests: ["today", "week", "month", "all"], help: "Period to count: today, week, month, all, or a span back such as 7d, 2w or 1M; defaults to all" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: showMarks,
};
