import { describe, expect, test } from "bun:test";

import type { Screen } from "../src/cli/drawing.ts";
import { bytes, count, empty, fixed, hidden, index, indentTo, keyLine, Meter, money, note, padEnd, padStart, row, Rows, section, Table, tinted, warning } from "../src/cli/vocab.ts";

const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };
const ESC = String.fromCharCode(27);

describe("output vocabulary", () => {
  test("a toned text is wrapped in its colour and plain text is left bare", () => {
    expect(tinted(COLOURED, "good", "ok")).toBe(`${ESC}[38;5;10mok${ESC}[0m`);
    expect(tinted(COLOURED, "plain", "ok")).toBe("ok");
    expect(tinted(PLAIN, "good", "ok")).toBe("ok");
  });

  test("hidden rows are counted only when there are some", () => {
    expect(hidden(PLAIN, 3, "--all")).toBe("  3 hidden · --all to include\n");
    expect(hidden(PLAIN, 0, "--all")).toBe("");
  });

  test("a section rules out to the terminal's width, but never less than eight", () => {
    expect(section(PLAIN, "threads")).toBe(`── threads ${"─".repeat(69)}\n`);
    expect(section(PLAIN, "threads", "ada")).toBe(`── threads · ada ${"─".repeat(63)}\n`);
    expect(section({ ...PLAIN, width: 10 }, "threads")).toBe(`── threads ${"─".repeat(8)}\n`);
    expect(section(COLOURED, "x")).toBe(`${ESC}[38;5;15m── x ${"─".repeat(75)}${ESC}[0m\n`);
  });

  test("empty, note and warning lines sit in the gutter", () => {
    expect(empty(PLAIN, "no threads")).toBe("  (no threads)\n");
    expect(note(PLAIN, "a note")).toBe("  a note\n");
    expect(warning(PLAIN, "careful")).toBe("  ! careful\n");
    expect(warning(COLOURED, "careful")).toBe(`  ${ESC}[38;5;11m!${ESC}[0m careful\n`);
    expect(empty(COLOURED, "none")).toBe(`  ${ESC}[38;5;8m(none)${ESC}[0m\n`);
    expect(keyLine(PLAIN, 1, "limits")).toBe("    limits:\n");
    expect(keyLine(COLOURED, 0, "limits")).toBe(`  ${ESC}[38;5;15mlimits${ESC}[0m:\n`);
    expect([indentTo(0), indentTo(2)]).toEqual(["  ", "      "]);
  });

  test("an index lists what a bare command can do, under a blurb", () => {
    expect(index(PLAIN, "trace", "what happened", [["trace calls", "model calls"], ["trace wakes", "wakes"]])).toBe(
      `── trace ${"─".repeat(71)}\n  what happened\n\n  trace calls  model calls\n  trace wakes  wakes\n`,
    );
  });

  test("rows line up their values, mark each row when any is marked and indent by depth", () => {
    const rows = new Rows(1);
    expect(rows.empty).toBe(true);
    rows.add("read", "librarian", { mark: "on" });
    rows.add("write_file", "", { mark: "warn" });
    rows.add("search", "web");
    expect(rows.empty).toBe(false);
    expect(rows.drawn(PLAIN)).toBe(["    ✓ read        librarian", "    ! write_file", "      search      web", ""].join("\n"));
  });

  test("a row's note lines up past the widest noted value, and an unmarked label is muted", () => {
    const rows = new Rows();
    rows.add("main", "home", { note: "daily", mark: "active", tone: "active" });
    rows.add("side", "in work · 2 new", { note: "planning" });
    rows.add("plain", "a very long value without a note");
    expect(rows.drawn(PLAIN)).toBe("  * main   home             daily\n    side   in work · 2 new  planning\n    plain  a very long value without a note\n");
    const coloured = new Rows();
    coloured.add("key", "value", { tone: "good" });
    coloured.add("off", "x", { mark: "off", tone: "warn" });
    expect(coloured.drawn(COLOURED)).toBe(
      `    ${ESC}[38;5;8mkey${ESC}[0m  ${ESC}[38;5;10mvalue${ESC}[0m\n  ${ESC}[38;5;8m·${ESC}[0m ${ESC}[38;5;11moff${ESC}[0m  ${ESC}[38;5;11mx${ESC}[0m\n`,
    );
    expect(new Rows().drawn(PLAIN)).toBe("");
    const unlabelled = new Rows();
    unlabelled.add("", "v");
    expect(unlabelled.drawn(PLAIN)).toBe("    v\n");
  });

  test("a table sizes each column to its widest cell, including the total", () => {
    const table = new Table(["model", "cost"], ["left", "right"]);
    expect(table.empty).toBe(true);
    table.row(["opus", "$1.00"]);
    table.row(["haiku", "$0.10"], "warn");
    table.total(["all models", "$12.10"]);
    expect(table.empty).toBe(false);
    expect(table.drawn(PLAIN)).toBe(["  MODEL         COST", "  opus         $1.00", "  haiku        $0.10", "  all models  $12.10", ""].join("\n"));
    expect(table.drawn(COLOURED)).toContain(`\n  ${ESC}[38;5;11mhaiku        $0.10${ESC}[0m\n`);
    expect(table.drawn(COLOURED)).toContain(`\n  ${ESC}[38;5;8mall models  $12.10${ESC}[0m\n`);
  });

  test("a cell too long for a table is cut short, and a table without a total ends at its last row", () => {
    const table = new Table(["name"], ["left"]);
    table.row(["x".repeat(40)]);
    expect(table.drawn(PLAIN)).toBe(`  NAME\n  ${"x".repeat(35)}…\n`);
    const ragged = new Table(["a", "b"], []);
    ragged.row(["one"]);
    expect(ragged.drawn(PLAIN)).toBe("  A    B\n  one\n");
  });

  test("a meter fills with the share used and overflows past the limit", () => {
    const meter = (current: number, limit: number): string => new Meter(current, limit).bar(PLAIN);
    expect(meter(50, 100)).toBe(`${"█".repeat(10)}${"░".repeat(10)}    `);
    expect(meter(100, 100)).toBe(`${"█".repeat(20)}    `);
    expect(meter(110, 100)).toBe(`${"█".repeat(20)}${"▸".repeat(2)}  `);
    expect(meter(500, 100)).toBe(`${"█".repeat(20)}${"▸".repeat(4)}`);
    expect(meter(5, 0)).toBe(`${"░".repeat(20)}    `);
    expect(meter(-5, 100)).toBe(`${"░".repeat(20)}    `);
    expect(meter(Number.NaN, 100)).toBe(`${"░".repeat(20)}    `);
    expect(meter(5, Number.NaN)).toBe(`${"░".repeat(20)}    `);
    expect(meter(1e300, 1e-300)).toBe(`${"█".repeat(20)}    `);
    expect(new Meter(110, 100).bar(COLOURED)).toBe(`${ESC}[38;5;9m${"█".repeat(20)}${ESC}[0m${ESC}[38;5;9m▸▸${ESC}[0m  `);
  });

  test("a meter is over at its limit and warns from 85 percent", () => {
    expect([new Meter(0.035, 1).filled, new Meter(1.5, 1).filled, new Meter(1.035, 1).over, new Meter(0.007, 1).percent]).toEqual([1, 20, 1, 1]);
    expect(new Meter(1.05, 1).bar(PLAIN)).toBe(`${"█".repeat(20)}▸   `);
    expect(new Meter(84, 100).isOver).toBe(false);
    expect(new Meter(100, 100).isOver).toBe(true);
    expect(new Meter(150, 100).isOver).toBe(true);
    expect(new Meter(5e306, 1).isOver).toBe(true);
    expect(new Meter(1e300, 1e-300).isOver).toBe(false);
    expect([new Meter(84, 100).tone, new Meter(85, 100).tone, new Meter(100, 100).tone]).toEqual(["good", "warn", "bad"]);
    expect([new Meter(42.4, 100).percent, new Meter(42.5, 100).percent, new Meter(4e10, 1).percent]).toEqual([42, 43, 9_999_999]);
  });

  test("a meter row gives the label, the bar, the detail and the percent", () => {
    expect(new Meter(42, 100).row(PLAIN, "spend", 7, "$4.20 of $10")).toBe(`  spend    ${"█".repeat(8)}${"░".repeat(12)}${" ".repeat(12)}$4.20 of $10    42%\n`);
    expect(new Meter(1e300, 1e-300).row(PLAIN, "spend", 5, "")).toBe(`  spend  ${"█".repeat(20)}${" ".repeat(29)}0%\n`);
    expect(new Meter(42, 100).bar(COLOURED)).not.toContain(`${ESC}[38;5;9m`);
    expect(new Meter(90, 100).row(COLOURED, "s", 1, "d")).toEndWith(`${ESC}[38;5;11m    90%${ESC}[0m\n`);
  });

  test("counts are a dash for none and shortened past a thousand", () => {
    expect([count(0), count(999), count(1_000), count(1_250), count(1_350), count(999_999), count(1_000_000), count(2_250_000)]).toEqual(["—", "999", "1.0K", "1.2K", "1.4K", "1000.0K", "1.0M", "2.2M"]);
    expect(count(1_050_000)).toBe("1.1M");
  });

  test("sizes are whole bytes below a kilobyte, then kilobytes and megabytes of 1024 to one decimal", () => {
    expect([bytes(0), bytes(1_023), bytes(1_024), bytes(1_076), bytes(1_048_575), bytes(1_048_576), bytes(1_101_005)]).toEqual(["0 B", "1023 B", "1.0 KB", "1.1 KB", "1024.0 KB", "1.0 MB", "1.1 MB"]);
  });

  test("money shows cents and says less than a cent for a sliver", () => {
    expect([money(0), money(0.005), money(0.01), money(5), money(-0.5), money(Number.NaN), money(Infinity), money(0.125)]).toEqual(["$0.00", "<$0.01", "$0.01", "$5.00", "$-0.50", "$0.00", "$0.00", "$0.12"]);
  });

  test("a fixed-point number rounds its exact value, and a tie goes to the even digit, as Rust's formatting does", () => {
    const cases: [number, number, string][] = [
      [1.25, 1, "1.2"], [0.125, 2, "0.12"], [2.5, 0, "2"], [3.5, 0, "4"], [0.35, 1, "0.3"], [12.45, 1, "12.4"],
      [-0.5, 2, "-0.50"], [-0.001, 2, "-0.00"], [-0, 2, "-0.00"], [1.15, 1, "1.1"], [1e-320, 2, "0.00"],
      [123_456_789.125, 2, "123456789.12"], [0.005, 2, "0.01"], [5, 2, "5.00"], [1149.999, 1, "1150.0"], [9.95, 1, "9.9"],
      [0, 0, "0"], [1e22, 1, "10000000000000000000000.0"], [0.75, 1, "0.8"], [7, 0, "7"],
    ];
    for (const [value, digits, shown] of cases) expect([value, digits, fixed(value, digits)]).toEqual([value, digits, shown]);
    expect(fixed(Number.MIN_VALUE, 324)).toBe(`0.${"0".repeat(323)}5`);
    expect(fixed(2.2250738585072014e-308, 308)).toBe(`0.${"0".repeat(307)}2`);
  });

  test("a row label is padded to a column and a long one gets a space", () => {
    expect(row(PLAIN, "cost", "$1")).toBe("  cost         $1\n");
    expect(row(PLAIN, "thirteen char", "$1")).toBe("  thirteen char $1\n");
    expect(row(PLAIN, "twelve chars", "$1")).toBe("  twelve chars $1\n");
    expect(row(COLOURED, "cost", "$1", "good")).toBe(`${ESC}[38;5;8m  cost         ${ESC}[0m${ESC}[38;5;10m$1${ESC}[0m\n`);
  });

  test("padding counts characters, not code units", () => {
    expect(padEnd("é→", 4)).toBe("é→  ");
    expect(padStart("é→", 4)).toBe("  é→");
    expect(padStart("longer", 2)).toBe("longer");
  });
});
