import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { linesOf } from "../llm/acp/process.ts";
import type { AcpCommand, AcpExit, AcpStart, AcpUsage, AcpWire, PermissionOption, PermissionOutcome } from "../llm/acp/types.ts";

export interface FakeAcpTool {
  id?: string;
  name: string;
  args: Record<string, unknown>;
  kind?: string;
  title?: string;
  ask?: boolean;
  unannounced?: boolean;
  options?: PermissionOption[];
  output: unknown;
  fails?: string;
  fetched?: (sessionId: string) => Promise<{ output: string; failed: boolean }>;
}

export type FakeAcpStep =
  | { text: string }
  | { thought: string }
  | { update: Record<string, unknown> }
  | { tool: FakeAcpTool }
  | { together: FakeAcpTool[]; staggered?: boolean }
  | { background: FakeAcpTool; during: FakeAcpStep[] }
  | { hold: true }
  | { pause: Promise<void> }
  | { line: string }
  | { log: string }
  | { exit: number; stderr?: string };

export interface FakeAcpTurn {
  steps?: FakeAcpStep[];
  stopReason?: string;
  usage?: AcpUsage;
  noUsage?: boolean;
  noSize?: boolean;
  error?: { code: number; message: string; data?: unknown };
  after?: FakeAcpStep[];
  ignoreCancel?: boolean;
}

export type FakeAcpHook = (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

export const FAKE_HOOK_NOTICE = "A pre-tool hook changed the arguments of this tool call before it ran. Changed: ";

export interface FakeAcpScript {
  version?: string;
  hook?: FakeAcpHook;
  hooked?: string[];
  signedOut?: boolean;
  sessionError?: { code: number; message: string };
  refuseAgent?: number;
  noLog?: boolean;
  silent?: string[];
  noClose?: boolean;
  uuids?: boolean;
  catalog?: FakeAcpModel[];
  turns?: FakeAcpTurn[];
  stored?: Record<string, { user: string; agent: string }[]>;
  forkError?: { code: number; message: string };
}

export interface FakeAcpModel {
  value: string;
  name: string;
  description?: string;
  levels: string[];
}

export interface FakeAcpMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface FakeAcpWhere {
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface FakeAcpSession {
  sessionId: string;
  cwd: string;
  agent: string | undefined;
  loads: (string | undefined)[];
}

export interface FakeAcpFork {
  sessionId: string;
  from: string;
  agent: string | undefined;
}

export interface FakeAcpRun {
  name: string;
  args: Record<string, unknown>;
}

export interface FakeAcp {
  start: AcpStart;
  started: AcpCommand[];
  received: FakeAcpMessage[];
  sessions: FakeAcpSession[];
  forks: FakeAcpFork[];
  ran: FakeAcpRun[];
  failed: unknown[];
  kills: number;
}

function flag(command: readonly string[], name: string): string | undefined {
  const at = command.indexOf(name);
  return at === -1 ? undefined : command[at + 1];
}

const MODELS = {
  availableModels: [
    { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
    { modelId: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
    { modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
    { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
  ],
  currentModelId: "gemini-4-hydrogen-high",
};

const PERMISSION_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

const LEVELS = ["low", "medium", "high", "xhigh"];
const LEVEL_NAMES: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra" };
const CATALOG: FakeAcpModel[] = [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", levels: LEVELS }];

interface Chosen {
  model: string;
  level: string;
}

function configOptions(catalog: FakeAcpModel[], chosen: Chosen): unknown[] {
  const levels = catalog.find((model) => model.value === chosen.model)?.levels ?? LEVELS;
  return [
    {
      id: "model", name: "Model", category: "model", type: "select", currentValue: chosen.model,
      options: catalog.map(({ value, name, description }) => ({ value, name, ...(description === undefined ? {} : { description }) })),
    },
    ...(levels.length === 0 ? [] : [{
      id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: chosen.level,
      options: levels.map((value) => ({ value, name: LEVEL_NAMES[value] ?? value })),
    }]),
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }] },
  ];
}

interface FakeAcpCall {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  kind: string;
  title: string;
  rawInput: Record<string, unknown>;
}

interface Begun {
  denied?: string;
  runs: Record<string, unknown>;
  changed: string[];
}

interface Running {
  cancelled: boolean;
  refused: boolean;
  release: () => void;
}

export class FakeAcpAgent {
  readonly #script: FakeAcpScript;
  readonly #emit: (line: string) => void;
  readonly #exit: (exit: AcpExit) => void;
  readonly #record: (message: FakeAcpMessage) => void;
  readonly #where: FakeAcpWhere | undefined;
  readonly #command: readonly string[];
  readonly sessions: FakeAcpSession[];
  readonly #forks: FakeAcpFork[];
  readonly #runs: FakeAcpRun[];
  readonly #failed: unknown[];
  readonly #running = new Map<string, Running>();
  readonly #asked = new Map<string, (outcome: PermissionOutcome) => void>();
  readonly #chosen = new Map<string, Chosen>();
  #sessions = 0;
  #requests = 0;
  #calls = 0;
  #dead = false;

  constructor(script: FakeAcpScript, emit: (line: string) => void, exit: (exit: AcpExit) => void, record: (message: FakeAcpMessage) => void, command: readonly string[] = [], where?: FakeAcpWhere, sessions: FakeAcpSession[] = [], ran: FakeAcpRun[] = [], failed: unknown[] = [], forks: FakeAcpFork[] = []) {
    this.#where = where;
    this.sessions = sessions;
    this.#forks = forks;
    this.#runs = ran;
    this.#failed = failed;
    this.#command = command;
    this.#script = script;
    this.#emit = emit;
    this.#exit = exit;
    this.#record = record;
    this.#log("I1207 fake agy started");
  }

  receive(line: string): void {
    if (this.#dead) return;
    const message = JSON.parse(line) as FakeAcpMessage;
    this.#record(message);
    if (message.method === undefined) {
      const answer = this.#asked.get(String(message.id));
      this.#asked.delete(String(message.id));
      answer?.((message.result?.["outcome"] ?? { outcome: "cancelled" }) as PermissionOutcome);
      return;
    }
    if (message.id === undefined) {
      if (message.method === "session/cancel") this.#cancel(String(message.params?.["sessionId"]));
      return;
    }
    void this.#handle(message.id, message.method, message.params ?? {});
  }

  #log(line: string): void {
    const path = flag(this.#command, "--log-file");
    if (path !== undefined && this.#script.noLog !== true) appendFileSync(path, `${line}\n`);
  }

  #agentFile(): string | undefined {
    const profile = flag(this.#command, "--gemini-dir");
    const agent = flag(this.#command, "--agent");
    if (profile === undefined || agent === undefined) return undefined;
    try {
      return readFileSync(join(profile, "config", "agents", `${agent}.md`), "utf8");
    } catch {
      return undefined;
    }
  }

  stop(): void {
    this.#dead = true;
    for (const running of this.#running.values()) running.release();
  }

  #cancel(sessionId: string): void {
    const running = this.#running.get(sessionId);
    if (running === undefined) return;
    running.cancelled = true;
    running.release();
  }

  #send(message: Record<string, unknown>): void {
    if (!this.#dead) this.#emit(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  #update(sessionId: string, update: Record<string, unknown>): void {
    this.#send({ method: "session/update", params: { sessionId, update } });
  }

  async #handle(id: number | string, method: string, params: Record<string, unknown>): Promise<void> {
    const reply = (result: unknown): void => {
      this.#send({ id, result });
    };
    const fail = (code: number, message: string): void => {
      this.#send({ id, error: { code, message } });
    };
    const sessionId = String(params["sessionId"]);
    const catalog = this.#script.catalog ?? CATALOG;
    const chosen = this.#chosen.get(sessionId) ?? { model: catalog[0]?.value ?? "", level: "high" };
    if (this.#script.silent?.includes(method) === true) return;
    switch (method) {
      case "initialize":
        reply({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
            _meta: { antigravity: { systemPrompt: { append: true } } },
          },
          agentInfo: { name: "Antigravity ACP Server", version: this.#script.version ?? "1.5.26" },
          authMethods: [{ id: "oauth-personal", name: "Log in with Google", description: "Log in with your Google account" }],
          ...(this.#where === undefined ? {} : { _meta: { fake: this.#where } }),
        });
        return;
      case "session/new": {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        const refused = this.#script.signedOut === true ? { code: -32000, message: "Authentication required" } : this.#script.sessionError;
        if (refused !== undefined) {
          fail(refused.code, refused.message);
          return;
        }
        this.#sessions += 1;
        const created = this.#script.uuids === true ? `00000000-0000-4000-8000-${String(this.sessions.length + 1).padStart(12, "0")}` : `fake-session-${String(this.sessions.length + 1)}`;
        this.sessions.push({ sessionId: created, cwd: String(params["cwd"]), agent: this.#agentFile(), loads: [] });
        if (this.#sessions <= (this.#script.refuseAgent ?? 0)) this.#log(`W1207 17:46:39.387634      69 session_handlers.go:88] Agent "${String(flag(this.#command, "--agent"))}" not found, falling back to default`);
        this.#log("I1207 17:46:39.387672      69 server.go:1211] Creating new cascade trajectory (agentScript=true)");
        this.#update(created, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "plan", description: "Plan carefully before executing a task." }] });
        reply({ sessionId: created, models: MODELS, configOptions: configOptions(catalog, chosen) });
        return;
      }
      case "session/load": {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        this.sessions.find((session) => session.sessionId === sessionId)?.loads.push(this.#agentFile());
        const stored = this.#script.stored?.[sessionId] ?? (this.#known(sessionId) ? [{ user: "replayed question", agent: "replayed answer" }] : undefined);
        if (stored === undefined) {
          fail(-32002, `Session not found: ${sessionId}`);
          return;
        }
        for (const turn of stored) {
          this.#update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: turn.user } });
          this.#update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: turn.agent } });
        }
        reply({ sessionId, models: MODELS, configOptions: configOptions(catalog, chosen) });
        return;
      }
      case "session/fork": {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        const refused = this.#script.forkError ?? (this.#known(sessionId) ? undefined : { code: -32002, message: `Session not found: ${sessionId}` });
        if (refused !== undefined) {
          fail(refused.code, refused.message);
          return;
        }
        const created = `fake-fork-${String(this.#forks.length + 1)}`;
        this.#forks.push({ sessionId: created, from: sessionId, agent: this.#agentFile() });
        reply({ sessionId: created, models: MODELS, configOptions: configOptions(catalog, chosen) });
        return;
      }
      case "session/set_config_option":
        if (params["configId"] === "model") chosen.model = String(params["value"]);
        else chosen.level = String(params["value"]);
        this.#chosen.set(sessionId, chosen);
        reply({ configOptions: configOptions(catalog, chosen) });
        return;
      case "session/close":
        if (this.#script.noClose === true) fail(-32601, "Method not found: session/close");
        else reply({});
        return;
      case "session/set_model":
        reply({});
        return;
      case "session/prompt":
        await this.#prompt(id, sessionId);
        return;
      default:
        fail(-32601, `Method not found: ${method}`);
    }
  }

  #known(sessionId: string): boolean {
    return this.sessions.some((session) => session.sessionId === sessionId) || this.#forks.some((fork) => fork.sessionId === sessionId);
  }

  async #prompt(id: number | string, sessionId: string): Promise<void> {
    const turn = this.#script.turns?.shift() ?? { steps: [{ text: "ok" }] };
    let release = (): void => {};
    const cancelled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running: Running = { cancelled: false, refused: false, release };
    this.#running.set(sessionId, running);
    if (turn.noSize !== true) this.#update(sessionId, { sessionUpdate: "usage_update", used: 0, size: 1_048_576 });
    for (const step of turn.steps ?? []) {
      await this.#step(sessionId, step, running, turn.ignoreCancel === true ? new Promise<void>(() => {}) : cancelled);
      if (this.#dead) return;
      if (running.refused) break;
    }
    this.#running.delete(sessionId);
    if (turn.error !== undefined) this.#send({ id, error: turn.error });
    else {
      this.#send({
        id,
        result: {
          stopReason: running.cancelled ? "cancelled" : turn.stopReason ?? "end_turn",
          ...(turn.noUsage === true ? {} : { usage: turn.usage ?? { inputTokens: 1355, outputTokens: 54, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 52, totalTokens: 1409 } }),
        },
      });
    }
    for (const step of turn.after ?? []) await this.#step(sessionId, step, running, cancelled);
  }

  async #step(sessionId: string, step: FakeAcpStep, running: Running, cancelled: Promise<void>): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    if (this.#dead) return;
    if ("text" in step) this.#update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.text } });
    else if ("thought" in step) this.#update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.thought } });
    else if ("update" in step) this.#update(sessionId, step.update);
    else if ("line" in step) this.#emit(step.line);
    else if ("log" in step) this.#log(step.log);
    else if ("hold" in step) await cancelled;
    else if ("pause" in step) await step.pause;
    else if ("exit" in step) {
      this.stop();
      this.#exit({ code: step.exit, stderr: step.stderr ?? "" });
    } else if ("background" in step) {
      const tool = step.background;
      const call = this.#called(sessionId, tool);
      const begun = await this.#begun(sessionId, tool, call);
      const allowed = begun.denied === undefined && await this.#allowed(sessionId, tool, call);
      for (const inner of step.during) await this.#step(sessionId, inner, running, cancelled);
      if (!this.#dead) await this.#ran(sessionId, tool, call, allowed, running, begun);
    } else if ("together" in step) {
      const calls: FakeAcpCall[] = [];
      const allowed: boolean[] = [];
      if (step.staggered === true) {
        for (const tool of step.together) {
          const call = this.#called(sessionId, tool);
          calls.push(call);
          allowed.push(await this.#allowed(sessionId, tool, call));
        }
      } else {
        calls.push(...step.together.map((tool) => this.#called(sessionId, tool)));
        allowed.push(...await Promise.all(step.together.map((tool, index) => this.#allowed(sessionId, tool, calls[index] as FakeAcpCall))));
      }
      for (const [index, tool] of step.together.entries()) await this.#ran(sessionId, tool, calls[index] as FakeAcpCall, allowed[index] === true, running, { runs: tool.args, changed: [] });
    } else {
      const call = this.#called(sessionId, step.tool);
      const begun = await this.#begun(sessionId, step.tool, call);
      await this.#ran(sessionId, step.tool, call, begun.denied === undefined && await this.#allowed(sessionId, step.tool, call), running, begun);
    }
  }

  #hooks(sessionId: string, tool: FakeAcpTool): FakeAcpHook | undefined {
    const session = this.sessions.find((candidate) => candidate.sessionId === sessionId);
    const agent = session?.loads.at(-1) ?? session?.agent;
    if (agent?.includes("\nhooks: [") !== true) return undefined;
    return (this.#script.hooked ?? ["run_command", "read_file"]).includes(tool.name) ? this.#script.hook : undefined;
  }

  async #begun(sessionId: string, tool: FakeAcpTool, call: FakeAcpCall): Promise<Begun> {
    const hook = this.#hooks(sessionId, tool);
    if (hook === undefined) return { runs: call.args, changed: [] };
    const said = await hook({ hookEventName: "PreToolUse", conversationId: sessionId, toolCall: { id: call.toolCallId, name: call.name, args: call.args } });
    const overwrite = (said["overwrite"] ?? {}) as Record<string, unknown>;
    return {
      ...(said["decision"] === "deny" ? { denied: String(said["reason"]) } : {}),
      runs: { ...call.args, ...overwrite },
      changed: Object.keys(overwrite),
    };
  }

  #called(sessionId: string, tool: FakeAcpTool): FakeAcpCall {
    this.#calls += 1;
    const call = {
      toolCallId: tool.id ?? `call_${String(this.#calls)}`,
      name: tool.name,
      args: tool.args,
      kind: tool.kind ?? (tool.name === "read_file" ? "read" : "execute"),
      title: tool.title ?? tool.name,
      rawInput: tool.args,
    };
    if (tool.unannounced !== true) this.#update(sessionId, { sessionUpdate: "tool_call", ...call, status: "in_progress" });
    return call;
  }

  async #allowed(sessionId: string, tool: FakeAcpTool, call: FakeAcpCall): Promise<boolean> {
    if (tool.ask !== true) return true;
    if (tool.unannounced !== true) this.#update(sessionId, { sessionUpdate: "tool_call_update", ...call, status: "pending" });
    this.#requests += 1;
    const requestId = String(this.#requests);
    const outcome = await new Promise<PermissionOutcome>((resolve) => {
      this.#asked.set(requestId, resolve);
      this.#send({
        id: requestId,
        method: "session/request_permission",
        params: { sessionId, toolCall: { sessionUpdate: "tool_call", ...call, status: "pending" }, options: tool.options ?? PERMISSION_OPTIONS },
      });
    });
    const allowed = outcome.outcome === "selected" && outcome.optionId === "allow";
    if (allowed) this.#update(sessionId, { sessionUpdate: tool.unannounced === true ? "tool_call" : "tool_call_update", ...call, status: "in_progress" });
    return allowed;
  }

  async #ran(sessionId: string, tool: FakeAcpTool, call: FakeAcpCall, allowed: boolean, running: Running, begun: Begun): Promise<void> {
    if (begun.denied !== undefined) {
      this.#failed.push(`tool call denied by pre-tool hook: ${begun.denied}`);
      this.#update(sessionId, { sessionUpdate: "tool_call_update", ...call, status: "failed", rawOutput: `tool call denied by pre-tool hook: ${begun.denied}` });
      return;
    }
    if (!allowed || running.cancelled) {
      running.refused = !running.cancelled;
      const refusal = running.cancelled
        ? { output: "Command was terminated by signal or canceled.\n\nNo output from the command.", exit_code: -1 }
        : `permission check failed for unsandboxed ${JSON.stringify(tool.title ?? tool.name)}: user denied permission to run command:\n${tool.title ?? tool.name}\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools, or any other method.`;
      this.#update(sessionId, { sessionUpdate: "tool_call_update", ...call, status: "failed", rawOutput: refusal });
      return;
    }
    if (tool.fails !== undefined) {
      this.#update(sessionId, { sessionUpdate: "tool_call_update", ...call, status: "failed", rawOutput: tool.fails });
      return;
    }
    if (tool.fetched !== undefined) {
      const fetched = await tool.fetched(sessionId);
      this.#update(sessionId, {
        sessionUpdate: "tool_call_update", ...call, status: fetched.failed ? "failed" : "completed", rawOutput: fetched.output,
        content: [{ type: "content", content: { type: "text", text: fetched.output } }],
      });
      return;
    }
    this.#runs.push({ name: call.name, args: begun.runs });
    const said = typeof tool.output === "string" ? tool.output : String((tool.output as { output?: unknown }).output);
    const after = await this.#hooks(sessionId, tool)?.({ hookEventName: "PostToolUse", conversationId: sessionId, toolCall: { id: call.toolCallId, name: call.name, args: begun.runs }, result: said, error: "" });
    const result = typeof after?.["overwriteResult"] === "string" ? after["overwriteResult"] : said;
    const text = begun.changed.length === 0 ? result : `${FAKE_HOOK_NOTICE}${begun.changed.join(", ")}.\n\n${result}`;
    this.#update(sessionId, {
      sessionUpdate: "tool_call_update", ...call, status: "completed", rawOutput: typeof tool.output === "string" ? text : { ...(tool.output as Record<string, unknown>), output: text },
      content: [{ type: "content", content: { type: "text", text } }],
    });
  }
}

class LineQueue implements AsyncIterable<string> {
  readonly #lines: string[] = [];
  #wake: (() => void) | undefined;
  #ended = false;

  push(line: string): void {
    this.#lines.push(line);
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    for (;;) {
      const line = this.#lines.shift();
      if (line !== undefined) {
        yield line;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }
}

export function fakeAcp(script: FakeAcpScript = {}): FakeAcp {
  const fake: FakeAcp = {
    started: [],
    received: [],
    sessions: [],
    forks: [],
    ran: [],
    failed: [],
    kills: 0,
    start: (command) => {
      fake.started.push(command);
      const lines = new LineQueue();
      let exited = (_exit: AcpExit): void => {};
      const done = new Promise<AcpExit>((resolve) => {
        exited = resolve;
      });
      const end = (exit: AcpExit): void => {
        lines.end();
        exited(exit);
      };
      const agent = new FakeAcpAgent(script, (line) => {
        lines.push(line);
      }, end, (message) => {
        fake.received.push(message);
      }, command.command, undefined, fake.sessions, fake.ran, fake.failed, fake.forks);
      const wire: AcpWire = {
        write: (line) => {
          agent.receive(line);
        },
        lines,
        exited: done,
        kill: () => {
          fake.kills += 1;
          agent.stop();
          end({ code: 143, stderr: "" });
        },
      };
      return wire;
    },
  };
  return fake;
}

async function main(): Promise<void> {
  const script = JSON.parse(process.env["FAKE_ACP_SCRIPT"] ?? "{}") as FakeAcpScript;
  const agent = new FakeAcpAgent(script, (line) => {
    process.stdout.write(`${line}\n`);
  }, (exit) => {
    process.stderr.write(exit.stderr);
    process.exit(exit.code);
  }, () => {}, process.argv, { cwd: process.cwd(), env: { ...process.env } });
  for await (const line of linesOf(process.stdin)) agent.receive(line);
  process.exit(0);
}

if (import.meta.main) await main();
