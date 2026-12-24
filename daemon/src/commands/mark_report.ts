import { parseLastPeriod, weekOf, type UsageOptions } from "../ledger/usage.ts";
import { ledgerFor } from "../ledger/record.ts";
import type { MarkCounts, MarkKind, MarkReport, MarkReportGrouping, MarkReportRow, MarkTagCount } from "../protocol/operations.ts";
import type { OperationInput } from "../operations/types.ts";
import { internalError, invalidRequest } from "./errors.ts";

export interface MarkReportContext {
  ledger: string;
  timezone: string;
  now?: number;
  options?: UsageOptions;
}

const IN_PERIOD = "r.asked IS NOT NULL AND (?1 IS NULL OR r.character = ?1) AND (?2 IS NULL OR julianday(r.created_at) >= julianday(?2))";

const SAME_ATTEMPT = "m.character = r.character AND m.thread = r.thread AND m.attempt = r.attempt";

const ATTEMPTS = `SELECT r.created_at AS at,
  (SELECT c.model FROM calls c WHERE c.attempt = r.attempt ORDER BY c.id LIMIT 1) AS model,
  (SELECT c.reasoning_effort FROM calls c WHERE c.attempt = r.attempt ORDER BY c.id LIMIT 1) AS effort,
  EXISTS (SELECT 1 FROM reply_attempts n WHERE n.character = r.character AND n.thread = r.thread AND n.replaces = r.attempt) AS regenerated,
  EXISTS (SELECT 1 FROM reply_marks m WHERE ${SAME_ATTEMPT} AND m.phrase IS NULL AND m.kind = 'like') AS liked,
  EXISTS (SELECT 1 FROM reply_marks m WHERE ${SAME_ATTEMPT} AND m.phrase IS NULL AND m.kind = 'dislike') AS disliked
FROM reply_attempts r WHERE ${IN_PERIOD} ORDER BY r.created_at`;

const TAGS = `SELECT m.kind, t.value AS tag, count(*) AS count
FROM reply_attempts r JOIN reply_marks m ON ${SAME_ATTEMPT} JOIN json_each(m.tags) t
WHERE ${IN_PERIOD} GROUP BY m.kind, t.value ORDER BY m.kind DESC, count(*) DESC, t.value`;

const PERIODS = "today, week, month, all, or a duration such as 4h, 7d, 2w, or 1M";

interface AttemptRow {
  at: string;
  model: string | null;
  effort: string | null;
  regenerated: number;
  liked: number;
  disliked: number;
}

function counted(rows: readonly AttemptRow[]): MarkCounts {
  return {
    attempts: rows.length,
    regenerated: rows.filter((row) => row.regenerated === 1).length,
    liked: rows.filter((row) => row.liked === 1).length,
    disliked: rows.filter((row) => row.disliked === 1).length,
  };
}

function grouped(rows: readonly AttemptRow[], by: MarkReportGrouping, context: MarkReportContext): MarkReportRow[] {
  const groups = new Map<string, { label: Omit<MarkReportRow, keyof MarkCounts>; rows: AttemptRow[] }>();
  for (const row of rows) {
    const label = by === "week"
      ? { model: null, effort: null, week: weekOf(Date.parse(row.at), context.timezone, context.options) }
      : { model: row.model, effort: row.effort, week: null };
    const key = JSON.stringify(label);
    const group = groups.get(key) ?? { label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const made = [...groups.values()].map((group) => ({ ...group.label, ...counted(group.rows) }));
  return by === "week" ? made : made.sort((a, b) => b.attempts - a.attempts);
}

export function markReport(context: MarkReportContext, args: OperationInput<"mark_report">): MarkReport {
  const last = args.last ?? "all";
  const since = last === "all" ? null : parseLastPeriod(last, context.now ?? Date.now(), context.timezone, context.options);
  if (since === undefined) throw invalidRequest(`Unknown period ${JSON.stringify(last)}; expected ${PERIODS}`);
  const ledger = ledgerFor(context.ledger);
  if (ledger === null) throw internalError(`Failed to open usage ledger at ${context.ledger}`);
  const character = args.character ?? null;
  const by = args.by ?? "model";
  const rows = ledger.database.query(ATTEMPTS).all(character, since) as AttemptRow[];
  const tags = ledger.database.query(TAGS).all(character, since) as { kind: MarkKind; tag: string; count: number }[];
  return { last, since, by, rows: grouped(rows, by, context), total: counted(rows), tags: tags satisfies MarkTagCount[] };
}
