import { describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { typed } from "../src/cli/keys.ts";
import { colourFor, paint, printConfigWarning, printError, printServerError, printJson, printWarning, processTerminal, readInterruptibly, readLine, readSecret, type KeyInput } from "../src/cli/terminal.ts";
import { captured } from "./support/cli.ts";
import { rejectionOf } from "./support/outcome.ts";

const ESC = String.fromCharCode(27);

describe("colour", () => {
  test("a terminal is coloured and a pipe isn't, unless FORCE_COLOR says so, and NO_COLOR beats both", () => {
    expect(colourFor({}, true)).toBe(true);
    expect(colourFor({}, false)).toBe(false);
    expect(colourFor({ FORCE_COLOR: "1" }, false)).toBe(true);
    expect(colourFor({ FORCE_COLOR: "" }, false)).toBe(false);
    expect(colourFor({ NO_COLOR: "1", FORCE_COLOR: "1" }, true)).toBe(false);
    expect(colourFor({ NO_COLOR: "" }, true)).toBe(true);
  });

  test("painted text is wrapped in the tone's 256-colour code and a reset", () => {
    expect(paint(true, "bad", "error")).toBe(`${ESC}[38;5;9merror${ESC}[0m`);
    expect([paint(true, "muted", "x"), paint(true, "heading", "x"), paint(true, "active", "x"), paint(true, "good", "x"), paint(true, "warn", "x"), paint(true, "thinking", "x")])
      .toEqual([8, 15, 14, 10, 11, 13].map((code) => `${ESC}[38;5;${String(code)}mx${ESC}[0m`));
    expect(paint(false, "bad", "error")).toBe("error");
  });

  test("errors and warnings go to stderr, coloured only when stderr is a terminal", () => {
    const plain = captured({});
    printError(plain, "it broke");
    printWarning(plain, "careful");
    printServerError(plain, "No such thing");
    printConfigWarning(plain, { path: "shore.toml", message: "bad key" });
    printConfigWarning(plain, { path: "prompt.md", character: "ada", message: "too long" });
    printConfigWarning(plain, { path: "x.toml", character: null, message: "odd" });
    expect(plain.stdout).toBe("");
    expect(plain.stderr).toBe([
      "error: it broke",
      "warning: careful",
      "error: no such thing",
      "warning: shore.toml not applied: bad key; keeping previous configuration",
      "warning: prompt.md for ada not applied: too long; keeping previous configuration",
      "warning: x.toml not applied: odd; keeping previous configuration",
      "",
    ].join("\n"));
    const coloured = captured({}, { errTerminal: true });
    printError(coloured, "it broke");
    printWarning(coloured, "careful");
    printServerError(coloured, "y");
    printConfigWarning(coloured, { path: "p", message: "m" });
    expect(coloured.stderr).toBe(`${ESC}[38;5;9merror${ESC}[0m: it broke\n${ESC}[38;5;11mwarning${ESC}[0m: careful\n${ESC}[38;5;9merror${ESC}[0m: y\n${ESC}[38;5;11mwarning${ESC}[0m: p not applied: m; keeping previous configuration\n`);
  });
});

describe("typing a password", () => {
  test("characters gather until Enter, Backspace takes the last one back and Ctrl-U clears them", () => {
    expect(typed("", "ab")).toEqual({ kind: "typing", secret: "ab" });
    expect(typed("ab", "c\r")).toEqual({ kind: "entered", secret: "abc" });
    expect(typed("", "pass\nword")).toEqual({ kind: "entered", secret: "pass" });
    expect(typed("ab😀", "\u007F")).toEqual({ kind: "typing", secret: "ab" });
    expect(typed("ab", "\bc")).toEqual({ kind: "typing", secret: "ac" });
    expect(typed("", "\u007F")).toEqual({ kind: "typing", secret: "" });
    expect(typed("abc", "\u0015d")).toEqual({ kind: "typing", secret: "d" });
    expect(typed("", "a\tb\u0001c")).toEqual({ kind: "typing", secret: "abc" });
    expect(typed("", "a b~")).toEqual({ kind: "typing", secret: "a b~" });
  });

  test("Ctrl-C, Ctrl-D or a lone Escape cancels, and arrow and function keys are ignored", () => {
    expect(typed("ab", "\u0003")).toEqual({ kind: "cancelled" });
    expect(typed("ab", "\u0004")).toEqual({ kind: "cancelled" });
    expect(typed("ab", ESC)).toEqual({ kind: "cancelled" });
    expect(typed("", `a${ESC}[Ab${ESC}[1;5Cc${ESC}OPd`)).toEqual({ kind: "typing", secret: "abcd" });
    expect(typed("", `${ESC}xy`)).toEqual({ kind: "typing", secret: "xy" });
    expect(typed("", `${ESC}[1;5`)).toEqual({ kind: "typing", secret: "" });
  });

  class Keys extends EventEmitter implements KeyInput {
    readonly raw: boolean[] = [];
    paused = true;
    setRawMode(raw: boolean): this {
      this.raw.push(raw);
      return this;
    }
    resume(): this {
      this.paused = false;
      return this;
    }
    pause(): this {
      this.paused = true;
      return this;
    }
  }

  test("the prompt is written, the keys are read raw, and the terminal is put back after Enter", async () => {
    const keys = new Keys();
    let written = "";
    const reading = readSecret(keys, (text) => { written += text; }, "Password: ");
    expect([written, keys.raw, keys.paused]).toEqual(["Password: ", [true], false]);
    keys.emit("data", Buffer.from("hun"));
    keys.emit("data", "ter2\r");
    expect(await reading).toBe("hunter2");
    expect([written, keys.raw, keys.paused, keys.listenerCount("data"), keys.listenerCount("end")]).toEqual(["Password: \n", [true, false], true, 0, 0]);
  });

  test("cancelling or running out of input refuses, and still puts the terminal back", async () => {
    for (const ending of [(keys: Keys) => keys.emit("data", "ab\u0003"), (keys: Keys) => keys.emit("end")]) {
      const keys = new Keys();
      let written = "";
      const reading = readSecret(keys, (text) => { written += text; }, "> ");
      ending(keys);
      expect((await rejectionOf(reading) as Error).message).toBe("cancelled; no changes made");
      expect([written, keys.raw, keys.paused, keys.listenerCount("data"), keys.listenerCount("end")]).toEqual(["> \n", [true, false], true, 0, 0]);
    }
  });
});

describe("reading a line", () => {
  test("gives the first line typed, without its ending", async () => {
    const input = new PassThrough();
    const line = readLine(input);
    input.write("bo\r\nnot this\n");
    expect(await line).toBe("bo");
    expect([input.isPaused(), input.listenerCount("data")]).toEqual([true, 0]);
  });

  test("gives an empty line when the input ends first, and the start of a line cut off", async () => {
    const closed = new PassThrough();
    const nothing = readLine(closed);
    closed.end();
    expect(await nothing).toBe("");
    const cut = new PassThrough();
    const partial = readLine(cut);
    cut.end("b");
    expect(await partial).toBe("b");
  });

  test("an interrupt gives no line at all, and either way stops listening for it and to the input", async () => {
    const signals = new EventEmitter();
    const pasted = new PassThrough();
    const line = readInterruptibly(signals, pasted);
    expect(signals.listenerCount("SIGINT")).toBe(1);
    pasted.write("code\n");
    expect(await line).toBe("code");
    expect(signals.listenerCount("SIGINT")).toBe(0);
    const waiting = new PassThrough();
    const stopped = readInterruptibly(signals, waiting);
    signals.emit("SIGINT");
    expect(await stopped).toBeUndefined();
    expect([signals.listenerCount("SIGINT"), waiting.listenerCount("data")]).toEqual([0, 0]);
  });
});

describe("JSON", () => {
  test("is printed indented by two spaces, on its own line", () => {
    const terminal = captured({});
    printJson(terminal, { a: [1] });
    expect(terminal.stdout).toBe('{\n  "a": [\n    1\n  ]\n}\n');
  });

  test("leaves out a call that was cut off when a character asks from its own shell, and only then", () => {
    const reply = { messages: [{ content: "Now.", cut_off: [{ name: "bash", input: {} }] }] };
    const own = captured({ SHORE_TURN: "http://127.0.0.1:1/x" });
    printJson(own, reply);
    expect(JSON.parse(own.stdout)).toStrictEqual({ messages: [{ content: "Now." }] });
    const user = captured({});
    printJson(user, reply);
    expect(JSON.parse(user.stdout)).toStrictEqual(reply);
  });
});

describe("the process's own terminal", () => {
  test("writes to stdout and stderr, and says which of them are terminals", () => {
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const terminal = processTerminal();
      terminal.out("to out");
      terminal.err("to err");
      expect(out.mock.calls).toEqual([["to out"]]);
      expect(err.mock.calls).toEqual([["to err"]]);
      expect(terminal.env).toBe(process.env);
      expect([terminal.outIsTerminal, terminal.errIsTerminal, terminal.inIsTerminal]).toEqual([process.stdout.isTTY, process.stderr.isTTY, process.stdin.isTTY]);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  test("reads its input from stdin, and a password from stdin's keys", async () => {
    const text = spyOn(Bun.stdin, "text").mockResolvedValue("piped\n");
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    const stdin = process.stdin as { setRawMode?: (raw: boolean) => unknown };
    const ownRawMode = Object.getOwnPropertyDescriptor(stdin, "setRawMode");
    const raw: boolean[] = [];
    stdin.setRawMode = (mode) => raw.push(mode);
    try {
      const terminal = processTerminal();
      expect(await terminal.readInput()).toBe("piped\n");
      const reading = terminal.readSecret("Password: ");
      process.stdin.emit("data", Buffer.from("typed\r"));
      expect(await reading).toBe("typed");
      expect(err.mock.calls).toEqual([["Password: "], ["\n"]]);
      expect(raw).toEqual([true, false]);
    } finally {
      if (ownRawMode === undefined) delete stdin.setRawMode;
      else Object.defineProperty(stdin, "setRawMode", ownRawMode);
      text.mockRestore();
      err.mockRestore();
    }
  });
});
