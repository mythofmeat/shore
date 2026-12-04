import { readFileSync } from "node:fs";
import { join } from "node:path";

import { resolveShoreDirs } from "../config/dirs.ts";
import { DaemonError } from "./failure.ts";
import { printWarning, type Env, type Terminal } from "./terminal.ts";

export const DEFAULT_WEB_PORT = 7340;
export const DEFAULT_ADDR = `http://127.0.0.1:${String(DEFAULT_WEB_PORT)}`;

function namesAPort(authority: string): boolean {
  return authority.slice(authority.lastIndexOf("]") + 1).includes(":");
}

export function baseUrl(addr: string): string {
  const trimmed = addr.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  const slash = trimmed.indexOf("/");
  const authority = slash === -1 ? trimmed : trimmed.slice(0, slash);
  return namesAPort(authority) ? `http://${trimmed}` : `http://${authority}:${String(DEFAULT_WEB_PORT)}${trimmed.slice(authority.length)}`;
}

export function originOf(addr: string): string {
  const base = baseUrl(addr);
  return URL.canParse(base) ? new URL(base).origin : base;
}

interface Instance {
  readonly id?: string;
  readonly addr: string;
  readonly pid?: number;
}

function anInstance(entry: unknown): entry is Instance {
  const { id, addr, pid } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
  return typeof addr === "string" && (id === undefined || typeof id === "string") && (pid === undefined || (Number.isInteger(pid) && (pid as number) >= 0));
}

function alive(pid: number): boolean {
  if (pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function liveInstances(path: string): Instance[] | undefined {
  let text: string | undefined;
  try {
    text = readText(path);
  } catch (error) {
    throw new DaemonError("discovery", `cannot read instances registry ${path}: ${String(error)}`);
  }
  if (text === undefined) return undefined;
  if (text.trim() === "") return [];
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch (error) {
    throw new DaemonError("discovery", `corrupt instances registry ${path}: ${String(error)}`);
  }
  if (!Array.isArray(entries) || !entries.every(anInstance)) throw new DaemonError("discovery", `corrupt instances registry ${path}: it isn't a list of daemons with their addresses`);
  return entries.filter((entry) => entry.addr !== "" && (entry.pid === undefined || alive(entry.pid)));
}

interface ClientDefault {
  readonly address?: string | undefined;
  readonly problem?: string;
}

function readClientDefault(path: string): ClientDefault {
  let text: string | undefined;
  try {
    text = readText(path);
  } catch (error) {
    return { problem: `cannot read ${path}: ${String(error)}` };
  }
  if (text === undefined) return {};
  try {
    const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
    const unknown = Object.keys(parsed).find((key) => key !== "default_address");
    if (unknown !== undefined) throw new Error(`unknown field \`${unknown}\`, expected \`default_address\``);
    const address = parsed["default_address"];
    if (address !== undefined && typeof address !== "string") throw new Error("default_address is not a string");
    return { address };
  } catch (error) {
    return { problem: `invalid ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function clientDefault(path: string, terminal: Terminal): string | undefined {
  const { address, problem } = readClientDefault(path);
  if (problem !== undefined) printWarning(terminal, problem);
  return address;
}

export function instancesPath(env: Env): string {
  return join(resolveShoreDirs(env).runtime, "instances.json");
}

export function discoverAddress(terminal: Terminal): string {
  const configured = clientDefault(join(resolveShoreDirs(terminal.env).config, "client.toml"), terminal);
  if (configured !== undefined) return configured;
  const live = liveInstances(instancesPath(terminal.env)) ?? [];
  const [only, ...others] = live;
  if (only === undefined) return DEFAULT_ADDR;
  if (others.length === 0) return only.addr;
  const described = live.map((entry) => (entry.id === undefined ? entry.addr : `${entry.id} at ${entry.addr}`)).join(", ");
  throw new DaemonError("discovery", `${String(live.length)} daemons are running (${described}) — name one with --addr or SHORE_ADDR, or set default_address in client.toml`);
}

export function chosenAddress(given: string | undefined, terminal: Terminal): string {
  return given ?? discoverAddress(terminal);
}
