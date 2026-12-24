import { hostname } from "node:os";

import type { WebDevice, WebDeviceList, WebLoginCode, WebSignInGranted, WebSignInState } from "../protocol/web.ts";
import { baseUrl, clientConfigPath, discoverAddress, originOf, saveClientDefaultIfUnset } from "./address.ts";
import { answeredStatus, reach, type Fetch } from "./connection.ts";
import { screenOf, type Screen } from "./drawing.ts";
import { DaemonError } from "./failure.ts";
import { connect } from "./session.ts";
import { saveSignIn, signInsPath } from "./sign_ins.ts";
import { flag, text, type Invocation } from "./spec.ts";
import type { Terminal } from "./terminal.ts";
import { empty, Rows, section } from "./vocab.ts";

type Check<T> = (value: unknown) => value is T;

async function validators(): Promise<typeof import("../browser/validators.generated.js")> {
  return await import("../browser/validators.generated.js");
}

function read<T>(value: unknown, valid: Check<T>, what: string): T {
  if (!valid(value)) throw new DaemonError("protocol", `invalid ${what} response from daemon`);
  return value;
}

async function answered(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) return body;
  const message = typeof body === "object" && body !== null ? (body as { message?: unknown }).message : undefined;
  throw new DaemonError("refused", typeof message === "string" ? message : answeredStatus(response.status));
}

function posted(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export function thisComputer(name: string = hostname()): string {
  const trimmed = name.trim();
  return trimmed === "" ? "CLI" : trimmed;
}

async function password(terminal: Terminal, fromInput: boolean, prompt: string): Promise<string> {
  if (fromInput) return (await terminal.readInput()).replace(/[\r\n]+$/, "");
  if (!terminal.inIsTerminal) throw new Error("no interactive terminal available for password prompt; pass it via --stdin");
  return await terminal.readSecret(prompt);
}

async function chosenPassword(terminal: Terminal, base: string, origin: string, fromInput: boolean, fetcher: Fetch): Promise<string> {
  terminal.err(`${origin} has no password yet. Set an initial password for all browsers and CLIs:\n`);
  const chosen = await password(terminal, fromInput, "New password (input hidden): ");
  if (!fromInput && (await password(terminal, false, "Confirm password: ")) !== chosen) throw new Error("passwords do not match; no changes made");
  await answered(await reach(fetcher, `${base}/api/password`, posted({ password: chosen })));
  return chosen;
}

export async function signIn(invocation: Invocation, fetcher: Fetch = fetch): Promise<void> {
  const { terminal } = invocation;
  const address = text(invocation, "address") ?? invocation.leading.addr ?? discoverAddress(terminal);
  const fromInput = flag(invocation, "stdin");
  const base = baseUrl(address);
  const origin = originOf(address);
  const { validWebSignInState, validWebSignInGranted } = await validators();
  const state: WebSignInState = read(await answered(await reach(fetcher, `${base}/api/sign-in`, {})), validWebSignInState, "sign-in state");
  const given = state.password_set ? await password(terminal, fromInput, "Password (input hidden): ") : await chosenPassword(terminal, base, origin, fromInput, fetcher);
  const called = text(invocation, "name") ?? thisComputer();
  const granted: WebSignInGranted = read(await answered(await reach(fetcher, `${base}/api/sign-in`, posted({ name: called, password: given }))), validWebSignInGranted, "sign-in");
  const path = signInsPath(terminal.env);
  saveSignIn(path, origin, granted.token);
  const savedDefault = saveClientDefaultIfUnset(terminal.env, origin);
  const next = savedDefault
    ? `Saved ${origin} as default_address in ${clientConfigPath(terminal.env)}`
    : `To skip --addr, set SHORE_ADDR=${origin} or default_address in client.toml`;
  terminal.out(`Signed in to ${origin}; credentials saved to ${path}\n${next}\n`);
}

const pad = (part: number): string => String(part).padStart(2, "0");

export function usedAt(at: number | undefined): string {
  if (at === undefined || at <= 0) return "never used";
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return "invalid timestamp";
  return `last used ${String(when.getFullYear())}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
}

function kindOf(device: WebDevice): string {
  if (device.kind === "browser") return "browser";
  if (device.kind === "cli") return "CLI";
  const operations = device.operations ?? [];
  return operations.length === 0 ? "automation key" : `automation key (${operations.join(", ")})`;
}

export function deviceLines(screen: Screen, list: WebDeviceList): string {
  const rows = new Rows();
  for (const device of list.devices) rows.add(device.id, `${device.name} · ${kindOf(device)} · ${usedAt(device.last_used_at)}`, device.current ? { mark: "active", note: "current", tone: "active" } : {});
  return `${section(screen, "devices")}${rows.empty ? empty(screen, "no signed-in devices") : rows.drawn(screen)}`;
}

const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export async function devices(invocation: Invocation, fetcher: Fetch = fetch): Promise<void> {
  const { connection } = await connect(invocation, fetcher);
  const { validWebDeviceList } = await validators();
  const list = read(await connection.postWeb("/api/devices/list", {}), validWebDeviceList, "device list");
  invocation.terminal.out(flag(invocation, "json") ? pretty(list) : deviceLines(screenOf(invocation.terminal), list));
}

export async function signOut(invocation: Invocation, fetcher: Fetch = fetch): Promise<void> {
  const { connection } = await connect(invocation, fetcher);
  const id = text(invocation, "id") ?? "";
  await connection.postWeb("/api/devices/revoke", { id });
  invocation.terminal.out(flag(invocation, "json") ? pretty({ revoked: id }) : `Signed out ${id}\n`);
}

export async function link(invocation: Invocation, fetcher: Fetch = fetch): Promise<void> {
  const { connection } = await connect(invocation, fetcher);
  const { validWebLoginCode } = await validators();
  const code: WebLoginCode = read(await connection.postWeb("/api/login-code", {}), validWebLoginCode, "sign-in code");
  const given = text(invocation, "address");
  const origin = given === undefined ? connection.origin : originOf(given);
  const url = `${origin}/#login=${code.code}`;
  invocation.terminal.out(flag(invocation, "json")
    ? pretty({ link: url, code: code.code, expires_at: code.expires_at })
    : `${url}\nOpen this one-time link in a browser within 5 minutes to sign in without a password.\n`);
}
