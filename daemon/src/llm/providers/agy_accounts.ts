import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { shoreLog } from "../../log.ts";
import { required } from "../../util/required.ts";
import { describeError } from "../errors.ts";

export const AGY_UNNAMED_LOGIN = "google";

const PROFILE = ".gemini";
const STORE = join(PROFILE, "antigravity-cli");
const TOKEN = join(STORE, "antigravity-oauth-token");
const BESIDE_TOKEN = ["acp-auth-state.json", "onboarding.json"].map((name) => join(STORE, "cache", name));
const SIGNING_IN = ".signing-in-";
const BOOK_VERSION = 1;

interface Login {
  id: string;
  name: string;
  email?: string;
}

interface Book {
  accounts: Login[];
  using?: string | undefined;
  next?: string | undefined;
}

export interface AgyLoginState extends Login {
  inUse: boolean;
  next: boolean;
  signedIn: boolean;
}

export function agyProfileIn(home: string): string {
  return join(home, PROFILE);
}

export function isSignedIn(home: string): boolean {
  return existsSync(join(home, TOKEN));
}

export function emailSignedIn(home: string): string | undefined {
  try {
    const { id_token_email: email } = JSON.parse(readFileSync(join(home, TOKEN), "utf8")) as { id_token_email?: unknown };
    return typeof email === "string" && email !== "" ? email : undefined;
  } catch {
    return undefined;
  }
}

export function sameName(one: string | undefined, other: string | undefined): boolean {
  return one !== undefined && one.toLowerCase() === other?.toLowerCase();
}

function move(from: string, to: string, files: readonly string[]): void {
  for (const file of files) {
    if (!existsSync(join(from, file))) continue;
    mkdirSync(dirname(join(to, file)), { recursive: true, mode: 0o700 });
    renameSync(join(from, file), join(to, file));
  }
}

function readBook(path: string): Book {
  if (!existsSync(path)) return { accounts: [] };
  try {
    const { version, accounts, using, next } = JSON.parse(readFileSync(path, "utf8")) as Partial<Book> & { version?: unknown };
    if (version !== BOOK_VERSION || !Array.isArray(accounts)) throw new Error("it was written by another version of Shore");
    const kept = (id: string | undefined): string | undefined => accounts.find((login) => login.id === id)?.id;
    return { accounts, using: kept(using), next: kept(next) };
  } catch (error) {
    shoreLog.warn(`agy: could not read ${path} (${describeError(error)}), so agy's logins are called after their email addresses again`);
    return { accounts: [] };
  }
}

export class AgyAccounts {
  readonly #home: string;
  readonly #folder: string;
  readonly #path: string;
  readonly #book: Book;

  constructor(home: string, data: string) {
    this.#home = home;
    this.#folder = join(data, "accounts");
    this.#path = join(data, "accounts.json");
    this.#book = readBook(this.#path);
    this.#lookInFolders();
    this.#lookInHome();
    const wanted = this.#book.next ?? this.#book.using;
    if (wanted !== undefined) this.#pick(wanted);
  }

  get logins(): readonly AgyLoginState[] {
    const { accounts, using, next } = this.#book;
    return accounts.map((login) => ({ ...login, inUse: login.id === using, next: login.id === next && next !== using, signedIn: isSignedIn(this.homeOf(login.id)) }));
  }

  get using(): string | undefined {
    return this.#book.using;
  }

  get waiting(): boolean {
    return this.#book.next !== undefined;
  }

  homeOf(id: string): string {
    const folder = this.#folderOf(id);
    return id === this.#book.using && !isSignedIn(folder) ? this.#home : folder;
  }

  staging(): string {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(this.#folder, SIGNING_IN));
  }

  add(staging: string, name?: string): string {
    const id = this.#freeId();
    this.#enter(id, emailSignedIn(staging), name);
    renameSync(staging, this.#folderOf(id));
    this.choose(this.#book.next ?? this.#book.using ?? id);
    return id;
  }

  renew(id: string, staging: string): void {
    const email = emailSignedIn(staging);
    if (email !== undefined) this.#find(id).email = email;
    move(staging, this.#folderOf(id), [...BESIDE_TOKEN, TOKEN]);
    rmSync(staging, { recursive: true });
    this.choose(this.#book.next ?? this.#book.using ?? id);
  }

  choose(id: string): void {
    this.#pick(id);
    this.#save();
  }

  switch(): void {
    const { using, next } = this.#book;
    if (next === undefined) return;
    if (using !== undefined && using !== next) this.#takeOut(using);
    this.#book.using = next;
    this.#book.next = undefined;
    this.#save();
    this.#putIn(next);
  }

  rename(id: string, name: string): void {
    this.#find(id).name = name;
    this.#save();
  }

  remove(id: string, instead?: string): void {
    if (id === this.#book.using) {
      this.#clearHome();
      this.#book.using = undefined;
    }
    if (id === this.#book.next) this.#book.next = undefined;
    rmSync(this.#folderOf(id), { recursive: true, force: true });
    this.#book.accounts = this.#book.accounts.filter((login) => login.id !== id);
    if (instead === undefined) this.#save();
    else this.choose(instead);
  }

  #folderOf(id: string): string {
    return join(this.#folder, id);
  }

  #pick(id: string): void {
    this.#book.next = id === this.#book.using && !isSignedIn(this.#folderOf(id)) ? undefined : id;
  }

  #find(id: string): Login {
    return required(this.#book.accounts.find((login) => login.id === id));
  }

  #freeId(): string {
    let n = 1;
    while (this.#book.accounts.some(({ id }) => id === `login-${String(n)}`) || existsSync(this.#folderOf(`login-${String(n)}`))) n += 1;
    return `login-${String(n)}`;
  }

  #enter(id: string, email: string | undefined, wanted?: string): void {
    const name = [wanted, email, AGY_UNNAMED_LOGIN].find((each) => each !== undefined && !this.#book.accounts.some((login) => sameName(login.name, each))) ?? id;
    this.#book.accounts.push({ id, name, ...(email === undefined ? {} : { email }) });
  }

  #lookInFolders(): void {
    if (!existsSync(this.#folder)) return;
    for (const id of readdirSync(this.#folder).sort()) {
      const folder = this.#folderOf(id);
      if (id.startsWith(SIGNING_IN)) rmSync(folder, { recursive: true });
      else if (isSignedIn(folder) && !this.#book.accounts.some((login) => login.id === id)) this.#enter(id, emailSignedIn(folder));
    }
  }

  #lookInHome(): void {
    if (!isSignedIn(this.#home)) return;
    const email = emailSignedIn(this.#home);
    const using = this.#book.accounts.find(({ id }) => id === this.#book.using);
    if (using !== undefined && email !== undefined) using.email ??= email;
    if (using !== undefined && (email === undefined || sameName(using.email, email))) return;
    const known = this.#book.accounts.find((login) => sameName(login.email, email));
    const id = known?.id ?? this.#freeId();
    if (known === undefined) this.#enter(id, email);
    this.#book.using = id;
  }

  #clearHome(): void {
    for (const file of [TOKEN, ...BESIDE_TOKEN]) rmSync(join(this.#home, file), { force: true });
  }

  #takeOut(id: string): void {
    const folder = this.#folderOf(id);
    if (isSignedIn(folder)) this.#clearHome();
    else move(this.#home, folder, [TOKEN, ...BESIDE_TOKEN]);
  }

  #putIn(id: string): void {
    const folder = this.#folderOf(id);
    if (isSignedIn(folder)) move(folder, this.#home, [...BESIDE_TOKEN, TOKEN]);
  }

  #save(): void {
    writeFileSync(`${this.#path}.tmp`, JSON.stringify({ version: BOOK_VERSION, ...this.#book }), { mode: 0o600 });
    renameSync(`${this.#path}.tmp`, this.#path);
  }
}
