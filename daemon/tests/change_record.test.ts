import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ChangeRecord, keptAt, type Running, type SeenFile } from "../src/autonomy/change_record.ts";
import { restoreTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

afterAll(restoreTestEnv);

const T0 = Date.UTC(2026, 9, 30, 12);
const MINUTE = 60_000;
const NOBODY: Running = { replies: [] };
const REPLY: Running = { replies: ["main"] };
const MAIL = "---\nscheduled:\n  at: 08:00\n---\nRead the mail.\n";
const EARLY = MAIL.replace("08:00", "03:00");

const file = (name: string, content: string): SeenFile => ({ file: name, content });

// git as anyone but Shore would run it on the record.
function git(dir: string, ...args: string[]): string {
  const ran = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", `--git-dir=${join(dir, "schedule-changes.git")}`, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" },
  });
  if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr.toString()}`);
  return ran.stdout.toString();
}

// Something other than Shore takes the newest entry out of the record.
const takenBack = (dir: string): string => git(dir, "update-ref", "refs/heads/main", "main~1");

async function made(options: { remote?: () => string | undefined; git?: string; gitLimitMs?: number } = {}): Promise<{ dir: string; record: ChangeRecord; clock: { now: number }; again: () => ChangeRecord }> {
  const dir = await mkdtemp(testTmp("shore-record-"));
  const clock = { now: T0 };
  const again = (): ChangeRecord => new ChangeRecord({ dir, now: () => clock.now, ...options });
  return { dir, record: again(), clock, again };
}

async function remoteAt(prefix: string, ...settings: string[]): Promise<{ remote: string; there: () => string[] }> {
  const remote = await mkdtemp(testTmp(prefix));
  Bun.spawnSync(["git", "init", "--quiet", "--bare", "--initial-branch=main", remote]);
  for (const setting of settings) Bun.spawnSync(["git", `--git-dir=${remote}`, "config", setting, "true"]);
  return { remote, there: () => Bun.spawnSync(["git", `--git-dir=${remote}`, "log", "--format=%s", "main"]).stdout.toString().trim().split("\n").reverse() };
}

const lines = async (record: ChangeRecord): Promise<string[]> => (await record.entries()).map((each) => [each.what, ...each.during.map((during) => `during ${during}`), ...(each.found === undefined ? [] : [`found ${each.found}`])].join(" | ")).reverse();

test("an edit that was read and then taken back is in the record, with what was running each time", async () => {
  const { dir, record, clock } = await made();
  await record.seen([], NOBODY);
  expect(await lines(record)).toEqual([]);
  // Nothing is made for a character without a schedule.
  expect(await readdir(dir)).toEqual([]);

  clock.now = T0 + MINUTE;
  await record.seen([file("mail.md", MAIL)], REPLY);
  clock.now = T0 + 2 * MINUTE;
  await record.seen([file("mail.md", EARLY)], { replies: [], wake: 'a wake of "mail"' });
  clock.now = T0 + 3 * MINUTE;
  await record.seen([file("mail.md", MAIL)], { replies: ["main", "garden"], wake: "wake 2, which was asked for" });
  await record.seen([file("mail.md", MAIL)], REPLY);
  clock.now = T0 + 4 * MINUTE;
  await record.seen([], NOBODY);

  expect(await lines(record)).toEqual([
    "Shore began this record",
    'added mail.md | during a reply in "main"',
    'changed mail.md | during a wake of "mail"',
    'changed mail.md | during a reply in "main" | during a reply in "garden" | during wake 2, which was asked for',
    "removed mail.md",
  ]);
  const entries = await record.entries();
  expect(entries.map((each) => each.at)).toEqual([T0 + 4 * MINUTE, T0 + 3 * MINUTE, T0 + 2 * MINUTE, T0 + MINUTE, T0 + MINUTE]);
  expect(entries[2]?.files).toEqual([{ path: "mail.md", how: "changed" }]);
  // The entry holds the file as it was read, so the time it ran at for a minute can be read back.
  expect(git(dir, "show", `${entries[2]?.id ?? ""}:workspace/mail.md`)).toBe(EARLY);
  expect(git(dir, "log", "--format=%an <%ae> %cn <%ce>").trim().split("\n")).toEqual(Array.from({ length: 5 }, () => "shore <shore@shore.local> shore <shore@shore.local>"));
  // What git itself says each entry changed is what the entry says, and the file that went is out of the record.
  expect(entries.map((each) => each.files.map((changed) => `${changed.how} ${changed.path}`).join(", "))).toEqual(["removed mail.md", "changed mail.md", "changed mail.md", "added mail.md", ""]);
  expect(git(dir, "ls-tree", "-r", "--name-only", "main")).toBe("");
  // The record is one repository and nothing else: no copy of the files lies beside it.
  expect(await readdir(dir)).toEqual(["schedule-changes.git"]);
  expect(git(dir, "fsck", "--strict")).toBe("");
});

test("files that are there when the record begins are not put down to whoever is running", async () => {
  const { record } = await made();
  const sixteen = Array.from({ length: 16 }, (_, index) => file(`notes/${String(index)}.md`, MAIL));
  await record.seen(sixteen, REPLY);
  expect(await lines(record)).toEqual(["Shore began this record", "added 16 schedule files | found when the record began"]);
  await record.seen([...sixteen.slice(2), file("/mnt/shared/README.md", MAIL), file("../escape.md", MAIL)], REPLY);
  expect((await record.entries())[0]).toMatchObject({
    what: "added /mnt/shared/README.md, removed notes/0.md, removed notes/1.md", during: ['a reply in "main"'],
    files: [{ path: "/mnt/shared/README.md", how: "added" }, { path: "notes/0.md", how: "removed" }, { path: "notes/1.md", how: "removed" }],
  });
  expect(keptAt("/mnt/shared/README.md")).toBe("outside/mnt/shared/README.md");
  expect(keptAt("../escape.md")).toBeUndefined();
  expect(keptAt("./notes//a.md")).toBe("workspace/notes/a.md");
  expect(keptAt("")).toBeUndefined();
});

test("a file is kept byte for byte, whatever its name and whatever it holds", async () => {
  const { dir, record } = await made();
  const odd = [
    file('notes/früh "stück".md', "---\nscheduled:\n  at: 08:00\n---\nKein Zeilenende"),
    file("notes/back\\slash and space.md", "---\nscheduled:\n---\ndata 5\ncommit refs/heads/main\n\n\n"),
    file("notes/line\nbreak.md", "---\nscheduled:\n---\n\u{1F56F}️\r\n"),
  ];
  await record.seen(odd, NOBODY);
  for (const each of odd) expect(git(dir, "show", `main:workspace/${each.file}`)).toBe(each.content);
  expect((await record.entries())[0]?.files.map((each) => each.how)).toEqual(["added", "added", "added"]);
  // Read again after a start, the same files are no change.
  const restarted = new ChangeRecord({ dir, now: () => T0 });
  await restarted.seen(odd, REPLY);
  expect(await lines(restarted)).toHaveLength(2);
});

test("what is in no file is an entry that changes no file, and it holds no words of hers", async () => {
  const { dir, record } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.note({ what: "asked", number: 1, thread: "main", due: T0 + 60 * MINUTE }, REPLY);
  await record.note({ what: "asked", number: 3, thread: "garden", schedule: "mail" }, { replies: [], wake: 'a wake of "lamp"' });
  await record.note({ what: "called off", number: 1, by: "her" }, REPLY);
  await record.note({ what: "called off", number: 3, by: "the user" }, NOBODY);
  await record.note({ what: "paused", schedule: "mail", until: T0 + 24 * 60 * MINUTE }, NOBODY);
  await record.note({ what: "paused", schedule: "lamp" }, NOBODY);
  await record.note({ what: "resumed", schedule: "mail" }, NOBODY);
  expect((await lines(record)).slice(2)).toEqual([
    'asked for wake 1 | during a reply in "main"',
    'asked for wake 3 of "mail" | during a wake of "lamp"',
    'called off wake 1 | during a reply in "main"',
    "the user called off wake 3",
    'the user paused "mail"',
    'the user paused "lamp"',
    'the user resumed "mail"',
  ]);
  const entries = (await record.entries()).reverse().slice(2);
  expect(entries.map((each) => each.facts)).toEqual([{ thread: "main", due: "2026-10-30T13:00:00.000Z" }, { thread: "garden" }, {}, {}, { until: "2026-10-31T12:00:00.000Z" }, {}, {}]);
  expect(entries.flatMap((each) => each.files)).toEqual([]);
  // The schedule files stay as they were through every one of them.
  expect(git(dir, "ls-tree", "-r", "--name-only", "main")).toBe("workspace/mail.md\n");
});

test("a record that something else rewrote says so, and an entry the user saw before is no longer in it", async () => {
  const { dir, record, clock } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.seen([file("mail.md", EARLY)], REPLY);
  const seen = (await record.entries())[0]?.id ?? "";
  expect(await record.has(seen)).toBe(true);
  expect(await record.has("0".repeat(40))).toBe(false);
  expect(await record.has("not an id")).toBe(false);
  expect(await record.state()).toEqual({ remote: false });

  takenBack(dir);
  clock.now = T0 + 5 * MINUTE;
  const state = await record.state();
  expect(state.touched).toMatchObject({ at: T0 + 5 * MINUTE, was: seen, rewritten: true });
  expect(await record.has(seen)).toBe(false);
  expect((await lines(record)).at(-1)).toBe("this record was rewritten by something other than Shore");
  // The entry that says so changes no file.
  expect((await record.entries())[0]?.files).toEqual([]);

  // The next look puts the file back in the record as it is, and doesn't say what was running.
  await record.seen([file("mail.md", EARLY)], REPLY);
  expect((await lines(record)).at(-1)).toBe("changed mail.md | found after the record was changed from outside");
  expect(git(dir, "show", "main:workspace/mail.md")).toBe(EARLY);
  // After that an entry names what is running again.
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect((await lines(record)).at(-1)).toBe('changed mail.md | during a reply in "main"');
});

test("a record whose branch was deleted begins again and says so", async () => {
  const { dir, record } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  git(dir, "update-ref", "-d", "refs/heads/main");
  // A look that finds her files unchanged runs no git, so this is seen when the state is asked for or the next change comes.
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await lines(record)).toEqual([]);
  expect((await record.state()).touched).toMatchObject({ is: "", rewritten: true });
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await lines(record)).toEqual(["this record was rewritten by something other than Shore", "added mail.md | found after the record was changed from outside"]);
});

test("an entry put on top by something else is told apart from a rewrite", async () => {
  const { dir, record } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  const top = git(dir, "commit-tree", git(dir, "rev-parse", "main^{tree}").trim(), "-p", "main", "-m", "nothing to see").trim();
  git(dir, "update-ref", "refs/heads/main", top);
  expect((await record.state()).touched).toMatchObject({ rewritten: false });
  expect((await lines(record)).slice(-2)).toEqual(["nothing to see", "this record was added to by something other than Shore"]);
});

test("a file slipped into the record by something else is taken out by the next look, which says how it was found", async () => {
  const { dir, record } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  // Something else enters a file Shore never read, as if it had always been a schedule.
  const planted = Bun.spawnSync(["git", `--git-dir=${join(dir, "schedule-changes.git")}`, "fast-import", "--quiet"], {
    stdin: Buffer.from(`commit refs/heads/main\ncommitter x <x@x> 0 +0000\ndata 5\nquiet\nfrom refs/heads/main^0\nM 100644 inline workspace/planted.md\ndata ${String(MAIL.length)}\n${MAIL}\n`),
  });
  expect(planted.exitCode).toBe(0);
  await record.seen([file("mail.md", MAIL)], REPLY);
  // A look that finds her files unchanged runs no git, so this is seen when the state is asked for or the next change comes.
  expect((await record.state()).touched).toMatchObject({ rewritten: false });
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect((await lines(record)).slice(-3)).toEqual(["quiet", "this record was added to by something other than Shore", "removed planted.md | found after the record was changed from outside"]);
});

test("after a restart nothing is entered twice, and what changed meanwhile is found, not put down to a turn", async () => {
  const { record, again } = await made();
  await record.seen([file("mail.md", MAIL)], REPLY);
  const restarted = again();
  await restarted.seen([file("mail.md", MAIL)], REPLY);
  expect(await lines(restarted)).toHaveLength(2);
  const once = again();
  await once.seen([file("mail.md", MAIL.replace("08:00", "09:00")), file("lamp.md", MAIL)], REPLY);
  expect((await lines(once)).at(-1)).toBe("added lamp.md, changed mail.md | found when Shore started");
  // And an event after a start goes on top of what is there.
  const later = again();
  await later.note({ what: "resumed", schedule: "mail" }, NOBODY);
  expect(await lines(later)).toHaveLength(4);
});

test("every entry goes to a remote that refuses rewritten history, and a record rewritten here no longer goes there", async () => {
  const { remote, there } = await remoteAt("shore-record-remote-", "receive.denyNonFastForwards", "receive.denyDeletes");
  const { dir, record, clock } = await made({ remote: () => remote });

  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.seen([file("mail.md", EARLY)], REPLY);
  await record.pushed();
  expect(there()).toEqual(["Shore began this record", "added mail.md", "changed mail.md"]);
  expect(await record.state()).toEqual({ remote: true });

  takenBack(dir);
  clock.now = T0 + 5 * MINUTE;
  expect((await record.state()).touched?.rewritten).toBe(true);
  await record.pushed();
  expect((await record.state()).unpushed).toEqual({ since: T0 + 5 * MINUTE, why: "the remote has entries this record doesn't: the record here was rewritten, or something else pushed there" });
  // The remote keeps what it had, and nothing Shore does later replaces it.
  await record.seen([file("mail.md", EARLY)], REPLY);
  clock.now = T0 + 10 * MINUTE;
  await record.seen([file("mail.md", EARLY)], REPLY);
  await record.pushed();
  expect(there()).toEqual(["Shore began this record", "added mail.md", "changed mail.md"]);
  expect((await record.state()).unpushed?.since).toBe(T0 + 5 * MINUTE);
});

test("Shore never forces a push, so even a remote that would take rewritten history keeps what it had", async () => {
  const { remote, there } = await remoteAt("shore-record-open-");
  const { dir, record } = await made({ remote: () => remote });
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.seen([file("mail.md", EARLY)], REPLY);
  await record.pushed();
  takenBack(dir);
  await record.seen([file("mail.md", MAIL)], REPLY);
  await record.seen([file("lamp.md", MAIL)], REPLY);
  await record.pushed();
  expect(there()).toEqual(["Shore began this record", "added mail.md", "changed mail.md"]);
  expect((await record.state()).unpushed).toBeDefined();
});

test("a remote that can't be reached keeps nothing from being recorded, and gets the entries once it can", async () => {
  const root = await mkdtemp(testTmp("shore-record-late-"));
  const remote = join(root, "later.git");
  const { record, clock } = await made({ remote: () => remote });
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.pushed();
  expect((await record.state()).unpushed?.since).toBe(T0);
  expect(await lines(record)).toEqual(["Shore began this record", "added mail.md | found when the record began"]);

  Bun.spawnSync(["git", "init", "--quiet", "--bare", "--initial-branch=main", remote]);
  // Within a minute of the last try nothing is pushed again.
  clock.now = T0 + 30_000;
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.pushed();
  expect((await record.state()).unpushed).toBeDefined();
  clock.now = T0 + 2 * MINUTE;
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.pushed();
  expect(await record.state()).toEqual({ remote: true });
  expect(Bun.spawnSync(["git", `--git-dir=${remote}`, "log", "--format=%s", "main"]).stdout.toString().trim().split("\n")).toHaveLength(2);
});

test("a git that hangs holds a look for no longer than its limit, and the record says so and goes on once git answers", async () => {
  const root = await mkdtemp(testTmp("shore-record-hunggit-"));
  const own = join(root, "git");
  const go = join(root, "go");
  // A git that hangs when it is to write an entry, until it is let go. Left alone it gives up after ten seconds, so nothing is left running.
  await writeFile(own, `#!/bin/sh\nfor each in "$@"; do if [ "$each" = fast-import ] && [ ! -e ${go} ]; then for i in $(seq 100); do [ -e ${go} ] && break; sleep 0.1; done; fi; done\nexec git "$@"\n`);
  await chmod(own, 0o755);
  const { record, clock } = await made({ git: own, gitLimitMs: 300 });
  const from = performance.now();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  // The look was held for the limit and not for as long as git hung.
  expect(performance.now() - from).toBeLessThan(3_000);
  expect((await record.state()).failing?.why).toContain("timed out");
  expect(await record.entries()).toEqual([]);
  await writeFile(go, "");
  clock.now = T0 + 5 * MINUTE;
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await lines(record)).toEqual(["Shore began this record", "added mail.md | found after a time when the record could not be written"]);
  // The first entry made after it says for how long nothing could be entered, and why.
  expect((await record.entries()).map((each) => each.gap)).toEqual([undefined, `Shore could not write this record from ${new Date(T0).toISOString()} to ${new Date(T0 + 5 * MINUTE).toISOString()}: The operation timed out.`]);
  expect(await record.state()).toEqual({ remote: false });
});

test("an entry doesn't wait for the remote, and what is entered while a push is under way is pushed after it", async () => {
  const { remote, there } = await remoteAt("shore-record-slow-");
  const root = await mkdtemp(testTmp("shore-record-slowgit-"));
  const own = join(root, "git");
  const go = join(root, "go");
  // A git whose push hangs until it is let go. Left alone it gives up after ten seconds, so a failing test leaves nothing running.
  await writeFile(own, `#!/bin/sh\nfor each in "$@"; do if [ "$each" = push ]; then for i in $(seq 500); do [ -e ${go} ] && break; sleep 0.02; done; fi; done\nexec git "$@"\n`);
  await chmod(own, 0o755);
  const { record } = await made({ remote: () => remote, git: own });
  await record.seen([file("mail.md", MAIL)], NOBODY);
  await record.seen([file("mail.md", EARLY)], REPLY);
  await record.note({ what: "resumed", schedule: "mail" }, NOBODY);
  // All of it is in the record while the first push still hangs.
  expect(await lines(record)).toHaveLength(4);
  expect(there()).toEqual([""]);
  await writeFile(go, "");
  await record.pushed();
  expect(there()).toHaveLength(4);
  expect(await record.state()).toEqual({ remote: true });
});

test("without git nothing is recorded, the state says why, and the first entry after says for how long", async () => {
  const root = await mkdtemp(testTmp("shore-record-nogit-"));
  const own = join(root, "git");
  const { record, clock } = await made({ git: own });
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await record.state()).toEqual({ remote: false, failing: { since: T0, why: "git isn't installed where Shore runs" } });
  expect(await record.entries()).toEqual([]);
  clock.now = T0 + 3 * MINUTE;
  await record.note({ what: "resumed", schedule: "mail" }, NOBODY);
  expect((await record.state()).failing?.since).toBe(T0);

  await writeFile(own, '#!/bin/sh\nexec git "$@"\n');
  await chmod(own, 0o755);
  clock.now = T0 + 10 * MINUTE;
  await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await record.state()).toEqual({ remote: false });
  const entries = await record.entries();
  expect(await lines(record)).toEqual(["Shore began this record", "added mail.md | found after a time when the record could not be written"]);
  expect(entries[1]?.gap).toBe("Shore could not write this record from 2026-10-30T12:00:00.000Z to 2026-10-30T12:10:00.000Z: git isn't installed where Shore runs");
  expect(entries[0]?.gap).toBeUndefined();
});

test("a record that fails once says so in its next entry, and the files it missed are in that entry", async () => {
  const { dir, record, clock } = await made();
  await record.seen([file("mail.md", MAIL)], NOBODY);
  const objects = join(dir, "schedule-changes.git", "objects");
  await rename(objects, `${objects}.away`);
  await writeFile(objects, "in the way\n");
  clock.now = T0 + MINUTE;
  await record.seen([file("mail.md", EARLY)], REPLY);
  expect((await record.state()).failing?.since).toBe(T0 + MINUTE);
  // The same files again while it fails: it is tried again, since they are not in the record.
  clock.now = T0 + 2 * MINUTE;
  await record.seen([file("mail.md", EARLY)], REPLY);
  expect((await record.state()).failing?.since).toBe(T0 + MINUTE);

  await rm(objects);
  await rename(`${objects}.away`, objects);
  clock.now = T0 + 3 * MINUTE;
  await record.seen([file("mail.md", EARLY)], REPLY);
  expect(await record.state()).toEqual({ remote: false });
  expect((await lines(record)).at(-1)).toBe("changed mail.md | found after a time when the record could not be written");
  expect((await record.entries())[0]?.gap).toStartWith("Shore could not write this record from 2026-10-30T12:01:00.000Z to 2026-10-30T12:03:00.000Z: ");
});

test("a look that finds nothing changed runs no git at all", async () => {
  const root = await mkdtemp(testTmp("shore-record-count-"));
  const own = join(root, "git");
  const count = join(root, "count");
  await writeFile(own, `#!/bin/sh\necho "$*" >> ${count}\nexec git "$@"\n`);
  await chmod(own, 0o755);
  const ran = async (): Promise<string[]> => (await readFile(count, "utf8")).trim().split("\n").map((line) => line.replace(/-c \S+ /gu, "").replace(/--git-dir=\S+ /u, "").split(" ")[0] ?? "");
  const { record, again } = await made({ git: own });
  await record.seen([file("mail.md", MAIL)], NOBODY);
  // The first entries: the repository, its beginning, and the files.
  expect(await ran()).toEqual(["init", "rev-parse", "fast-import", "rev-parse", "fast-import"]);
  for (let index = 0; index < 20; index += 1) await record.seen([file("mail.md", MAIL)], REPLY);
  expect(await ran()).toHaveLength(5);
  // One change is two runs of git: is the newest entry still Shore's, and the entry.
  await record.seen([file("mail.md", EARLY)], REPLY);
  expect((await ran()).slice(5)).toEqual(["rev-parse", "fast-import"]);
  // After a start, the first look reads what the record holds, and from then on nothing again.
  const restarted = again();
  for (let index = 0; index < 20; index += 1) await restarted.seen([file("mail.md", EARLY)], REPLY);
  expect((await ran()).slice(7)).toEqual(["rev-parse", "ls-tree", "gc", "rev-parse"]);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
});

test("a file Shore couldn't read stays in the record as it was, beside a change in another, and a change found in it afterwards is put down to nobody", async () => {
  const { dir, record, clock } = await made();
  await record.seen([file("mail.md", MAIL), file("lamp.md", MAIL), file("/srv/notes/boat.md", MAIL)], NOBODY);
  clock.now = T0 + MINUTE;
  await record.seen([file("lamp.md", EARLY)], REPLY, { unread: ["mail.md", "/srv/notes/boat.md", "never-read.md"] });
  expect((await record.entries(1))[0]).toMatchObject({ what: "changed lamp.md", during: ['a reply in "main"'], files: [{ path: "lamp.md", how: "changed" }] });
  expect([git(dir, "show", "main:workspace/mail.md"), git(dir, "show", "main:outside/srv/notes/boat.md"), git(dir, "show", "main:workspace/lamp.md")]).toEqual([MAIL, MAIL, EARLY]);
  expect(git(dir, "ls-tree", "-r", "--name-only", "main").trim().split("\n")).toEqual(["outside/srv/notes/boat.md", "workspace/lamp.md", "workspace/mail.md"]);

  // Still unread and nothing else changed: no entry. Read again as it was: no entry either.
  await record.seen([file("lamp.md", EARLY)], REPLY, { unread: ["mail.md", "/srv/notes/boat.md"] });
  await record.seen([file("mail.md", MAIL), file("lamp.md", EARLY), file("/srv/notes/boat.md", MAIL)], REPLY, { unseen: () => true });
  expect(await lines(record)).toHaveLength(3);

  // Changed while it couldn't be read: found. A change in a file Shore could read all along is put down to what was running.
  clock.now = T0 + 2 * MINUTE;
  await record.seen([file("mail.md", EARLY), file("lamp.md", EARLY), file("/srv/notes/boat.md", MAIL)], REPLY, { unseen: (name) => name === "mail.md" });
  clock.now = T0 + 3 * MINUTE;
  await record.seen([file("mail.md", EARLY), file("lamp.md", MAIL), file("/srv/notes/boat.md", MAIL)], REPLY, { unseen: (name) => name === "mail.md" });
  expect((await lines(record)).slice(3)).toEqual(["changed mail.md | found after Shore could not read some of the schedule files", 'changed lamp.md | during a reply in "main"']);

  // Given as read and as unread at once, what was read counts.
  clock.now = T0 + 4 * MINUTE;
  await record.seen([file("mail.md", MAIL), file("lamp.md", MAIL), file("/srv/notes/boat.md", MAIL)], NOBODY, { unread: ["mail.md"] });
  expect([(await lines(record)).at(-1), git(dir, "show", "main:workspace/mail.md")]).toEqual(["changed mail.md", MAIL]);
});
