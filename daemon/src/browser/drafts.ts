import { randomUUID } from "./platform.ts";
import { restoredDraft, type Attachment } from "./request_forms.ts";

export interface DraftContent { text: string; images: Attachment[]; options?: Record<string, unknown> }
interface InlineFile { filename: string; mime_type?: string | null; data: string }
interface KeepsFiles { files?: string[]; attachment?: string | null }
interface StoredDraft extends KeepsFiles {
  id: string; conversation: string; revision: number; text: string; updated: number; options?: Record<string, unknown>;
}
export interface SentMessage { rid: string; conversation: string; tab: string | null; text: string; sent: number }
interface SendingMessage extends SentMessage { images: Attachment[] }
interface StoredMessage extends SentMessage, KeepsFiles { images?: InlineFile[] }
const MAX_DRAFTS = 64;
const IDLE_FILES_MS = 30 * 24 * 60 * 60_000;
const TAB_LOCK = "shore.draft.tab.";
const OWNER = "shore.draft.owner.v2.";
const unsentWatchers = new Set<() => void>();
let database: Promise<IDBDatabase> | undefined;
let ownership: Promise<boolean> | undefined;
let tab: string | null = null;
const sendingHere = new Set<string>();
const sessions = new Map<string, BrowserDraft>();
const unsavedDrafts = new Set<BrowserDraft>();
const fileKeys = new WeakMap<Attachment, string>();
const unstorable = new WeakSet<Attachment>();
let watchingUnload = false;

export function browserDraft(conversation: string): BrowserDraft {
  if (!watchingUnload) {
    watchingUnload = true;
    window.addEventListener("beforeunload", (event) => { if (unsavedDrafts.size > 0) event.preventDefault(); });
  }
  let session = sessions.get(conversation);
  if (session === undefined) { session = new BrowserDraft(conversation); sessions.set(conversation, session); }
  return session;
}

function separateClonedTab(): Promise<boolean> {
  ownership ??= (async () => {
    const prior = sessionStorage.getItem("shore.draft.tab");
    const owner = prior ?? randomUUID();
    if (navigator.locks === undefined) return true;
    const claim = async (id: string): Promise<boolean> => await new Promise((resolve, reject) => {
      void navigator.locks.request(`${TAB_LOCK}${id}`, { ifAvailable: true }, async (lock) => {
        resolve(lock !== null);
        if (lock !== null) await new Promise<void>(() => {});
      }).catch(reject);
    });
    if (await claim(owner)) { sessionStorage.setItem("shore.draft.tab", owner); tab = owner; return false; }
    const fresh = randomUUID();
    await claim(fresh);
    sessionStorage.setItem("shore.draft.tab", fresh);
    tab = fresh;
    return true;
  })();
  return ownership;
}

function open(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("shore-drafts", 2);
    request.onupgradeneeded = () => {
      const stores = request.result.objectStoreNames;
      if (!stores.contains("drafts")) request.result.createObjectStore("drafts", { keyPath: "id" });
      if (!stores.contains("attachments")) request.result.createObjectStore("attachments");
      if (!stores.contains("sending")) request.result.createObjectStore("sending", { keyPath: "rid" });
    };
    request.onerror = () => { reject(request.error ?? new Error("Draft storage unavailable")); };
    request.onblocked = () => { reject(new Error("Close older Shore tabs to open draft storage")); };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
  });
  const pending = database;
  void pending.catch(() => { if (database === pending) database = undefined; });
  return pending;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not read saved draft"));
  });
}

async function hasDrafts(conversation: string): Promise<boolean> {
  const db = await open();
  const rows = await result(db.transaction("drafts").objectStore("drafts").getAll()) as StoredDraft[];
  return rows.some((row) => row.conversation === conversation);
}

function filesOf(row: KeepsFiles): string[] {
  return row.files ?? (typeof row.attachment === "string" ? [row.attachment] : []);
}

function fromInline({ filename, mime_type, data }: InlineFile): Attachment {
  const type = mime_type ?? "";
  return { filename, mime_type: type, file: new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type }) };
}

async function readFiles(tx: IDBTransaction, row: KeepsFiles): Promise<Attachment[] | undefined> {
  const store = tx.objectStore("attachments");
  const files: Attachment[] = [];
  for (const key of filesOf(row)) {
    const stored = await result(store.get(key)) as Attachment | InlineFile[] | undefined;
    if (stored === undefined) return undefined;
    if (Array.isArray(stored)) files.push(...stored.map(fromInline));
    else { fileKeys.set(stored, key); files.push(stored); }
  }
  return files;
}

export async function unsentConversations(): Promise<Set<string>> {
  const db = await open();
  const rows = await result(db.transaction("drafts").objectStore("drafts").getAll()) as StoredDraft[];
  return new Set(rows.filter((row) => (row.text !== "" || filesOf(row).length > 0) && sessionStorage.getItem(`${OWNER}${row.conversation}`) === row.id).map((row) => row.conversation));
}

export function watchUnsent(listener: () => void): () => void {
  unsentWatchers.add(listener);
  return () => { unsentWatchers.delete(listener); };
}

async function readDraft(id: string, conversation: string): Promise<{ record: StoredDraft; content: DraftContent } | undefined> {
  const db = await open();
  const tx = db.transaction(["drafts", "attachments"]);
  const record = await result(tx.objectStore("drafts").get(id)) as StoredDraft | undefined;
  if (record === undefined || record.conversation !== conversation) return undefined;
  const images = await readFiles(tx, record);
  if (images === undefined) throw new Error("Saved attachments are missing. The draft was kept for recovery.");
  return { record, content: { text: record.text, images, ...(record.options === undefined ? {} : { options: record.options }) } };
}

function cleanAttachments(tx: IDBTransaction): void {
  const store = tx.objectStore("attachments");
  const drafts = tx.objectStore("drafts").getAll() as IDBRequest<KeepsFiles[]>;
  const sending = tx.objectStore("sending").getAll() as IDBRequest<KeepsFiles[]>;
  const keys = store.getAllKeys();
  keys.onsuccess = () => {
    const used = new Set<IDBValidKey>([...drafts.result, ...sending.result].flatMap(filesOf));
    for (const key of keys.result) if (!used.has(key)) store.delete(key);
  };
}

class SendingTaken extends Error {
  constructor() { super("Another tab already restored this message to its draft"); }
}

async function readSending(rid: string): Promise<SendingMessage | undefined> {
  const db = await open();
  const tx = db.transaction(["sending", "attachments"]);
  const row = await result(tx.objectStore("sending").get(rid)) as StoredMessage | undefined;
  return row === undefined ? undefined : { ...row, images: row.images?.map(fromInline) ?? await readFiles(tx, row) ?? [] };
}

export async function forgetSending(rid: string): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["drafts", "attachments", "sending"], "readwrite", { durability: "strict" });
    tx.objectStore("sending").delete(rid);
    cleanAttachments(tx);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Could not update sent message state"));
  });
}

export function handOverSending(rid: string): void { sendingHere.delete(rid); }

export async function unclaimedSending(): Promise<SentMessage[]> {
  await separateClonedTab();
  const db = await open();
  const rows = (await result(db.transaction("sending").objectStore("sending").getAll()) as StoredMessage[]).filter((row) => !sendingHere.has(row.rid));
  if (rows.length === 0 || navigator.locks === undefined) return rows;
  const held = new Set(((await navigator.locks.query()).held ?? []).map((lock) => lock.name));
  return rows.filter((row) => row.tab === null || row.tab === tab || !held.has(`${TAB_LOCK}${row.tab}`));
}

export async function withSendingLock<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks === undefined ? await work() : await navigator.locks.request("shore.draft.sending", work);
}

interface Sending { put?: SendingMessage; take?: string }
interface Write { content: DraftContent; latest: object; sending: Sending | undefined }
interface Waiting { write: Write; saved: Promise<void> }

export class BrowserDraft {
  #id: string = randomUUID();
  #revision = 0;
  #queue: Promise<void> = Promise.resolve();
  #next: Waiting | undefined;
  #current: DraftContent | undefined;
  #saving = false;
  readonly #listeners = new Set<(content: DraftContent) => void>();
  #latest: object = {};
  readonly #key: string;
  constructor(readonly conversation: string) { this.#key = `${OWNER}${conversation}`; }

  async load(): Promise<DraftContent> {
    if (this.#current !== undefined) return this.#current;
    const latest = this.#latest;
    const cloned = await separateClonedTab();
    const id = sessionStorage.getItem(this.#key);
    const saved = id === null ? undefined : await readDraft(id, this.conversation);
    if (latest !== this.#latest) return await this.load();
    if (saved !== undefined) {
      if (cloned) await this.save(saved.content);
      else { this.#id = saved.record.id; this.#revision = saved.record.revision; }
      return saved.content;
    }
    const legacy = localStorage.getItem(`shore.draft.v1.${this.conversation}`) ?? "";
    const content: DraftContent = { text: legacy, images: [] };
    if (legacy !== "" && !await hasDrafts(this.conversation)) {
      await this.save(content);
      localStorage.removeItem(`shore.draft.v1.${this.conversation}`);
      return content;
    }
    return { text: "", images: [] };
  }

  save(content: DraftContent): Promise<void> { return this.#save(content); }

  send(rid: string, sent: DraftContent): Promise<void> {
    sendingHere.add(rid);
    const message: SendingMessage = { rid, conversation: this.conversation, tab, text: sent.text, images: sent.images, sent: Date.now() };
    return this.#save({ ...sent, text: "", images: [] }, { put: message });
  }

  async restore(rid: string, held?: DraftContent, kept = true): Promise<{ restored: boolean; dropped: number }> {
    const loaded = await this.load();
    const stored = kept ? await readSending(rid) : undefined;
    const sent = kept && stored === undefined ? undefined : held ?? stored;
    if (sent === undefined) { sendingHere.delete(rid); return { restored: false, dropped: 0 }; }
    const before = this.#current ?? loaded;
    const { content, dropped } = restoredDraft(sent, before);
    try { await this.#save(content, stored === undefined ? undefined : { take: rid }); } catch (error) {
      if (!(error instanceof SendingTaken)) throw error;
      sendingHere.delete(rid);
      if (this.#current === content) await this.#save(before);
      return { restored: false, dropped: 0 };
    }
    sendingHere.delete(rid);
    return { restored: true, dropped };
  }

  #save(content: DraftContent, sending?: Sending): Promise<void> {
    this.#current = content;
    const latest = {};
    this.#latest = latest;
    this.#saving = true;
    unsavedDrafts.add(this);
    const waiting = sending?.take === undefined ? this.#next : undefined;
    if (waiting !== undefined) Object.assign(waiting.write, { content, latest, sending });
    const queued = waiting ?? this.#enqueue({ content, latest, sending });
    this.#next = sending === undefined ? queued : undefined;
    for (const listener of this.#listeners) listener(content);
    return queued.saved;
  }

  #enqueue(write: Write): Waiting {
    const saved = this.#queue.then(async () => {
      if (this.#next?.write === write) this.#next = undefined;
      try {
        await this.#write(write.content, write.sending);
        if (write.latest === this.#latest && !write.content.images.some((image) => unstorable.has(image))) unsavedDrafts.delete(this);
        for (const watcher of unsentWatchers) watcher();
      } finally {
        if (write.latest === this.#latest) {
          this.#saving = false;
          for (const listener of this.#listeners) listener(write.content);
        }
      }
    });
    this.#queue = saved.catch(() => {});
    return { write, saved };
  }

  get current(): DraftContent | undefined { return this.#current; }
  get saving(): boolean { return this.#saving; }

  subscribe(listener: (content: DraftContent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  get unsaved(): boolean { return unsavedDrafts.has(this); }

  async #write(content: DraftContent, sending: Sending | undefined): Promise<void> {
    const db = await open();
    const saved = await new Promise<StoredDraft | undefined>((resolve, reject) => {
      const tx = db.transaction(["drafts", "attachments", "sending"], "readwrite", { durability: "strict" });
      let failure: Error | undefined;
      let next: StoredDraft | undefined;
      const drafts = tx.objectStore("drafts");
      const files = tx.objectStore("attachments");
      const unsent = tx.objectStore("sending");
      const adding: Attachment[] = [];
      const kept = files.getAllKeys();
      const keep = (images: readonly Attachment[]): string[] => images.filter((image) => !unstorable.has(image)).map((image) => {
        const key = fileKeys.get(image) ?? randomUUID();
        fileKeys.set(image, key);
        if (!kept.result.includes(key)) { adding.push(image); files.put(image, key); }
        return key;
      });
      const taken = sending?.take === undefined ? undefined : unsent.get(sending.take);
      const all = drafts.getAll();
      all.onsuccess = () => {
        try {
          if (taken !== undefined && taken.result === undefined) throw new SendingTaken();
          const rows = all.result as StoredDraft[];
          const previous = rows.find((row) => row.id === this.#id);
          const conflict = (previous?.revision ?? 0) !== this.#revision;
          const id = conflict ? randomUUID() : this.#id;
          const others = rows.filter((row) => row.id !== id);
          if (content.text !== "" || content.images.length > 0 || Object.keys(content.options ?? {}).length > 0) {
            if (others.length >= MAX_DRAFTS) {
              throw new Error("Draft storage is full. Discard a saved draft to save this one; your current text and attachments remain open.");
            }
            next = { id, conversation: this.conversation, revision: conflict ? 1 : this.#revision + 1,
              text: content.text, files: keep(content.images), updated: Date.now(), ...(content.options === undefined ? {} : { options: content.options }) };
            drafts.put(next);
          } else if (!conflict) drafts.delete(id);
          for (const row of others) if (row.updated < Date.now() - IDLE_FILES_MS && filesOf(row).length > 0) drafts.put({ ...row, files: [] });
          if (sending?.put !== undefined) {
            const { images, ...message } = sending.put;
            unsent.put({ ...message, files: keep(images) });
          }
          if (sending?.take !== undefined) unsent.delete(sending.take);
          cleanAttachments(tx);
        } catch (error) { failure = error instanceof Error ? error : new Error(String(error)); tx.abort(); }
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => {
        for (const image of adding) unstorable.add(image);
        reject(failure ?? tx.error ?? new Error("Could not save the draft"));
      };
    });
    this.#id = saved?.id ?? randomUUID(); this.#revision = saved?.revision ?? 0;
    sessionStorage.setItem(this.#key, this.#id);
  }
}
