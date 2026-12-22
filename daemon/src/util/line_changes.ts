import { required } from "./required.ts";

const COMPARED_CELLS = 4_000_000;

type Step = readonly [" " | "-" | "+", string];

function middleSteps(before: readonly string[], after: readonly string[]): Step[] {
  const replaced = (): Step[] => [...before.map((line): Step => ["-", line]), ...after.map((line): Step => ["+", line])];
  if (before.length === 0 || after.length === 0 || before.length * after.length > COMPARED_CELLS) return replaced();
  const width = after.length + 1;
  const common = new Uint32Array((before.length + 1) * width);
  const at = (row: number, column: number): number => required(common[row * width + column]);
  for (let row = before.length - 1; row >= 0; row--) {
    for (let column = after.length - 1; column >= 0; column--) {
      common[row * width + column] = before[row] === after[column] ? at(row + 1, column + 1) + 1 : Math.max(at(row + 1, column), at(row, column + 1));
    }
  }
  const steps: Step[] = [];
  let row = 0;
  let column = 0;
  while (row < before.length && column < after.length) {
    if (before[row] === after[column]) {
      steps.push([" ", required(before[row])]);
      row += 1;
      column += 1;
    } else if (at(row + 1, column) >= at(row, column + 1)) steps.push(["-", required(before[row++])]);
    else steps.push(["+", required(after[column++])]);
  }
  return [...steps, ...before.slice(row).map((line): Step => ["-", line]), ...after.slice(column).map((line): Step => ["+", line])];
}

export function lineChanges(before: string, after: string): string | undefined {
  if (before === after) return undefined;
  const old = before === "" ? [] : before.split("\n");
  const now = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  const steps: Step[] = [
    ...(start === 0 ? [] : [[" ", required(old[start - 1])] as const]),
    ...middleSteps(old.slice(start, old.length - end), now.slice(start, now.length - end)),
  ];
  const shown: string[] = [];
  for (const [index, [kind, line]] of steps.entries()) {
    const leads = kind === " " && steps[index + 1] !== undefined && steps[index + 1]?.[0] !== " ";
    if (kind !== " " || leads) shown.push(`${kind} ${line}`.trimEnd());
  }
  return shown.join("\n");
}
