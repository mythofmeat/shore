import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { TriggerFiring } from "../src/autonomy/runner.ts";
import { readScheduleFile, type FileRead, type Schedule } from "../src/autonomy/schedule_file.ts";
import { settle } from "../src/autonomy/schedule_scan.ts";
import { runCheck, type CheckOutcome } from "../src/autonomy/trigger_check.ts";
import { CharacterTriggers } from "../src/autonomy/trigger_loop.ts";
import { checkFacts } from "../src/autonomy/trigger_service.ts";
import { loadConfig } from "../src/config/loader.ts";
import { buildToolContext } from "../src/handler/tool_context.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import type { ToolContext } from "../src/tools/dispatch.ts";
import { selfCommand } from "./support/self.ts";
import { SELF } from "../src/cli/self.ts";
import { ALL_TOOLS, renderToolDefs } from "../src/tools/registry.ts";
import { rejectionOf } from "./support/outcome.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 9, 30, 12);
const TOPICS = ["schedules", "wakes", "threads", "messages"];
const EVERY_TOOL = ALL_TOOLS.map((tool) => tool.name);
const WAKES_ON = "[wakes]\nenabled = true\n";

type Guide = (topic?: string) => Promise<string>;

interface Character {
  guide: Guide;
  root: string;
}

async function character(settings = "", tools: readonly string[] = EVERY_TOOL): Promise<Character> {
  const root = await mkdtemp(testTmp("shore-guide-"));
  await writeFile(join(root, "config.toml"), `[chat]\ndisplay_name = "eve"\n\n[tools]\nenabled = ${JSON.stringify(tools)}\n\n${settings}`);
  const env = { SHORE_CONFIG_DIR: root, SHORE_DATA_DIR: join(root, "data"), SHORE_CACHE_DIR: join(root, "cache"), SHORE_WORKSPACE_DIR: join(root, "workspace") };
  const config = loadConfig(join(root, "config.toml"), { env, onWarn: () => {} });
  const ctx = await buildToolContext(config, config.dirs.data, "ada");
  return { root, guide: async (topic) => await selfCommand("guide", topic === undefined ? {} : { topic }, ctx) };
}

async function guideWith(settings = "", tools: readonly string[] = EVERY_TOOL): Promise<Guide> {
  return (await character(settings, tools)).guide;
}

async function everyPage(guide: Guide): Promise<string[]> {
  return await Promise.all([guide(), ...TOPICS.map(async (topic) => await guide(topic))]);
}

function fenced(page: string, language: string): string[] {
  return [...page.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"))].map((match) => match[1] ?? "");
}

function scheduleOf(read: FileRead): Schedule | undefined {
  return read.kind === "schedule" ? read.schedule : undefined;
}

const EXAMPLE_FILES = ["mail.md", "week.md", "lighthouse/README.md", "gone-to-bed.md"];

async function examples(): Promise<FileRead[]> {
  const page = await (await guideWith())("schedules");
  return fenced(page, "markdown").map((block, index) => readScheduleFile(new Texts(), EXAMPLE_FILES[index] ?? "extra.md", block));
}

test("with no topic the guide lists its topics with a line on each, and every topic it lists can be read", async () => {
  const guide = await guideWith();
  const list = await guide();
  expect(list).toStartWith("Shore's guide to your schedules and wakes, and how you reach eve.");
  expect([...list.matchAll(/^- `([a-z]+)`: \S/gm)].map((match) => match[1])).toEqual(TOPICS);
  expect(await guide("")).toBe(list);

  const headings = await Promise.all(TOPICS.map(async (topic) => (await guide(topic)).split("\n")[0]));
  expect(headings).toEqual(["# Schedules and checks", "# Wakes", "# Threads", "# Messages, pushes and eve's status"]);
  expect(await guide("  wakes ")).toBe(await guide("wakes"));
});

test("a topic the guide doesn't have is refused with the ones it does, and so is the command where no guide can be made", async () => {
  const guide = await guideWith();
  expect(await rejectionOf(guide("dreams"))).toMatchObject({
    message: 'invalid args: there is no topic "dreams"; the topics are schedules, wakes, threads, messages',
  });
  expect(await rejectionOf(guide("triggers"))).toMatchObject({
    message: 'invalid args: there is no topic "triggers"; the topics are schedules, wakes, threads, messages',
  });

  const bare: ToolContext = {
    texts: new Texts(), userName: "eve",
    workspaceDir: "/nowhere", characterName: "ada", characterDataDir: "/nowhere", conversationDir: "/nowhere",
    historyDbPath: "/nowhere/shore.db", configDir: "/nowhere",
  };
  expect(await rejectionOf(selfCommand("guide", {}, bare))).toMatchObject({ message: "io: the guide is not available in this context" });
  expect(await selfCommand("guide", { topic: "wakes" }, { ...bare, dryRun: true, guide: (input) => `asked for ${String(input["topic"])}` })).toBe("asked for wakes");
});

test("shore self guide takes the topics the guide has, and bash's description names every shore self command and the chat logs", () => {
  const guide = SELF.commands?.find((command) => command.name === "guide");
  expect(guide?.args?.[0]?.choices).toEqual(TOPICS);
  const bash = renderToolDefs(new Texts(), { enabled: ["bash"] }, "Ada", "eve").find((def) => def.name === "bash")?.description ?? "";
  for (const command of SELF.commands ?? []) expect(bash).toContain(`\`shore self ${command.name}`);
  expect(bash).toContain("`$SHORE_CHAT_LOGS`");
  expect(renderToolDefs(new Texts(), { enabled: ["read"] }, "Ada", "eve")[0]?.description).not.toContain("shore self");
});

test("no page leaves a value unfilled or speaks of triggers, whatever the settings and whichever tools are on", async () => {
  const worlds = [
    await guideWith(),
    await guideWith(`[wakes]\nenabled = true\nfolders = ["/srv/notes"]\n\n[notifications]\npush_topic = "eve-phone"\n`),
    await guideWith("", ["guide"]),
  ];
  for (const guide of worlds) {
    for (const page of await everyPage(guide)) {
      expect(page).not.toContain("{{");
      expect(page).not.toContain("}}");
      expect(page).not.toContain("undefined");
      expect(page).not.toMatch(/heartbeat|set_next_wake|trigger/i);
    }
  }
});

test("every example in the guide is a schedule file Shore reads as it says, a project's README.md named for its folder", async () => {
  const read = await examples();
  expect(read.map((each) => each.kind)).toEqual(["schedule", "schedule", "schedule", "schedule"]);
  const [mail, week, lighthouse, bed] = read.map(scheduleOf);
  expect(mail).toMatchObject({
    name: "mail", when: { kind: "every", everyMs: 30 * MINUTE }, wakes: true, check: "./new-mail.sh", between: { startMinute: 8 * 60, endMinute: 23 * 60 },
    text: "New mail came in. Read it, and tell eve about anything that can't wait.",
  });
  expect(week).toMatchObject({ name: "week", when: { kind: "at", weekdays: [0], minute: 10 * 60 }, files: ["plans.md"], text: "Look over the week's plans with eve in mind." });
  expect(lighthouse).toMatchObject({ name: "lighthouse", when: { kind: "at", weekdays: [1, 5], minute: 4 * 60 }, files: ["characters.md", "!git log --oneline -10"], limitMs: HOUR, check: undefined });
  expect(lighthouse?.text).toStartWith("# The lighthouse story\n\n");
  expect(bed).toMatchObject({ name: "gone-to-bed", when: { kind: "event", event: "status_changed", afterMs: 0 }, text: "eve has gone to bed." });
  expect(bed?.check).toStartWith("if printf ");

  const page = await (await guideWith())("schedules");
  expect(page).toContain("A project's `README.md` can carry its own schedule, with the files its wakes need:");
  expect(page).toContain("- `name: mail` names it. Without it, the name is the file's name without `.md`, or the folder's name for a `README.md`.");
});

test("the guide's example files do what the guide says of them: a check that wakes only when it prints and only in its hours, and a thread's own hour on two mornings a week", async () => {
  const texts = new Texts();
  const read = await examples();
  const woke: TriggerFiring[] = [];
  const checked: [name: string, hour: number][] = [];
  const of = (name: string): TriggerFiring[] => woke.filter((firing) => firing.name === name);
  const world: { now: number; mail: CheckOutcome } = { now: T0, mail: { kind: "quiet" } };
  const triggers = new CharacterTriggers({
    characterDir: join(await mkdtemp(testTmp("shore-guide-loop-")), "ada"),
    timeZone: "UTC",
    now: () => world.now,
    settings: () => ({ enabled: true, checks: true, wakeCooldownMs: HOUR, checkLimitMs: 60_000, maxWakeLimitMs: 2 * HOUR }),
    texts: () => texts,
    dormant: () => false,
    statuses: () => [],
    scan: async ({ holders }) => ({ ...settle(texts, [read[0], read[2]].filter((each) => each !== undefined), holders), folders: [], looked: 2, unread: [] }),
    runCheck: async (trigger) => {
      checked.push([trigger.name, (world.now - T0) / HOUR]);
      return world.mail;
    },
    wake: (firing) => { woke.push(firing); },
  });
  const at = async (hours: number): Promise<void> => {
    world.now = T0 + hours * HOUR;
    await triggers.tick();
  };

  await at(0);
  await at(0.5);
  await at(11);
  await at(11.5);
  expect(checked).toEqual([["mail", 0.5]]);
  await at(20);
  expect(checked).toEqual([["mail", 0.5], ["mail", 20]]);

  await at(63.9);
  expect(of("lighthouse")).toEqual([]);
  await at(64);
  expect(of("lighthouse")).toEqual([{ name: "lighthouse", reason: required(scheduleOf(read[2] as FileRead)).text, at: T0 + 64 * HOUR, file: "lighthouse/README.md", files: ["characters.md", "!git log --oneline -10"], limitMs: HOUR }]);
  await at(88);
  await at(112);
  expect(of("lighthouse")).toHaveLength(1);
  await at(160);
  expect(of("lighthouse").map((firing) => firing.at)).toEqual([T0 + 64 * HOUR, T0 + 160 * HOUR]);

  expect(of("mail")).toEqual([]);
  world.mail = { kind: "fired", output: "2 new messages" };
  await at(165);
  expect(of("mail")).toEqual([{ name: "mail", reason: "New mail came in. Read it, and tell eve about anything that can't wait.", at: T0 + 165 * HOUR, file: "mail.md", printed: "2 new messages" }]);
});

function aroundSetting(line: string): string {
  const key = line.split(": ")[0] ?? "";
  const alone: Record<string, string[]> = { every: [line], at: [line], follows: [line], when: line === "when: user_quiet" ? [line, "after: 8h"] : [line], after: ["when: user_quiet", line], wake: ["every: 1h", "check: tide.sh", line] };
  const settings = alone[key] ?? ["every: 1h", line];
  return ["---", "scheduled:", ...settings.map((each) => `  ${each}`), "---", key === "wake" ? "" : "r", ""].join("\n");
}

test("every setting the guide writes out in passing is one Shore reads in a schedule file", async () => {
  const pages = await everyPage(await guideWith());
  const settings = [...new Set(pages.flatMap((page) => [...page.matchAll(/`([a-z]+: [^`]+)`/g)].map((match) => match[1] ?? "")))];
  for (const setting of ["every: 1h", "at: 20:00", "at: Sat 20:00", "at: Mon,Thu 09:30", "when: status_changed", "follows: another", "check: command", 'files: [notes.md, "!git log --oneline -5"]', "limit: 2h", "cooldown: 6h", "between: 10:00-03:00", "wake: false", "name: mail"]) {
    expect(settings).toContain(setting);
  }
  const refused = settings.flatMap((line) => {
    const read = readScheduleFile(new Texts(), "t.md", aroundSetting(line));
    return read.kind === "schedule" ? [] : [`${line}: ${read.kind === "problem" ? read.problem : "not a schedule"}`];
  });
  expect(refused).toEqual([]);
});

test("the guide is enough to write a check that reacts to one status going on: it names the variables, and its example wakes for that status only when it goes on", async () => {
  const page = await (await guideWith())("schedules");
  expect(page).toContain("- `SHORE_USER_STATUSES`: the statuses eve has on, one per line, oldest first, each exactly as they wrote it.");
  expect(page).toContain("- `SHORE_USER_STATUSES_ADDED`: the statuses turned on since this check last ran, one per line.");
  expect(page).toContain("A variable Shore has nothing for is empty. The last two are empty the first time a check runs, except for `when: status_changed`, whose first check is told what changed since Shore first saw the schedule. A status turned on and off again between two runs is in neither.");
  expect(page).toContain("Since any exit but 0 is a failure, write a test as an `if`.");
  expect(page).toContain("A check narrows down what a schedule waits for. This one wakes you only when eve turns one particular status on:");
  expect(page).toContain("- `when: user_quiet` with `after: 8h`: once each time eve has gone that long without writing to you, in any thread.\n- `when: status_changed`: each time eve turns a status on or off.\n- `follows: another`: after the schedule of that name has run. See below for what it waits for.\n\n`after` goes only with `when: user_quiet`, which needs it.");
  expect(page).toContain("## `follows`\n\nA follower waits for the schedule it names to run.");

  const example = scheduleOf((await examples())[3] as FileRead);
  const dir = await mkdtemp(testTmp("shore-guide-check-"));
  const at = new Date(T0 - HOUR).toISOString();
  const told = async (on: string[], before: string[] | undefined): Promise<CheckOutcome> => await runCheck({
    workspace: new CharacterWorkspace(dir),
    character: "ada",
    trigger: "gone-to-bed",
    folder: dir,
    command: example?.check ?? "",
    ...checkFacts(T0, { lastUserAt: T0 - HOUR, lastSeenAt: T0 - HOUR, statuses: on.map((status) => ({ status, set_at: at })), statusesSeen: before }, undefined),
    limitMs: 30_000,
  });
  expect(await told(["home", "asleep"], ["home"])).toEqual({ kind: "fired", output: "They have gone to bed." });
  expect(await told(["asleep"], ["home", "asleep"])).toEqual({ kind: "quiet" });
  expect(await told(["home", "asleep in the car"], ["home"])).toEqual({ kind: "quiet" });
  expect(await told(["home"], ["home", "asleep"])).toEqual({ kind: "quiet" });
  expect(await told(["asleep"], undefined)).toEqual({ kind: "quiet" });
});

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return "list";
  if (typeof value !== "object" || value === null) return "value";
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]));
}

test("the guide lists every variable a check is handed, and its example of the JSON on stdin has the shape of what arrives", async () => {
  const page = await (await guideWith())("schedules");
  const statuses = [{ status: "asleep", set_at: new Date(T0).toISOString() }];
  const handed = checkFacts(T0, { lastUserAt: T0, lastSeenAt: T0, statuses, statusesSeen: ["on the couch"] }, { messages: 1, share_of_messages_by_local_hour: [1], median_secs_between_sessions: 60 });
  const listed = [...page.matchAll(/^- `(SHORE_[A-Z_]+)`: \S/gm)].map((match) => match[1] ?? "");
  expect(listed).toEqual([
    "SHORE_SCHEDULE", "SHORE_CHAT_LOGS", "SHORE_NOW", "SHORE_USER_LAST_MESSAGE_AT", "SHORE_USER_QUIET_SECS", "SHORE_USER_LAST_SEEN_AT", "SHORE_USER_STATUSES", "SHORE_USER_STATUSES_ADDED", "SHORE_USER_STATUSES_REMOVED",
  ]);
  expect([...listed].sort()).toEqual([...Object.keys(handed.env), "SHORE_SCHEDULE", "SHORE_CHAT_LOGS"].sort());
  expect([...new Set(page.match(/SHORE_[A-Z_]+/g))].sort()).toEqual([...listed, "SHORE_WORKSPACE_DIR"].sort());
  expect(page).toContain("A check is a command line run by `bash` in the schedule file's folder, as the same user and with the same environment as your `bash` tool. `SHORE_WORKSPACE_DIR` is your workspace root.");

  const json = fenced(page, "json").map((block) => JSON.parse(block) as { activity: { share_of_messages_by_local_hour: number[] } });
  expect(json).toHaveLength(1);
  expect(shape(json[0])).toEqual(shape(handed.facts));
  expect(json.map((example) => example.activity.share_of_messages_by_local_hour.length)).toEqual([24]);
  expect(page).toContain("with `null` where a variable would be empty and `[]` where a list would be, along with when each status went on");
});

test("the guide states each thing a character could otherwise only learn by trying", async () => {
  const guide = await guideWith(WAKES_ON);
  const schedules = await guide("schedules");
  expect(schedules).toContain("- It is still running after 1m: it is stopped, and that counts as failed. eve sets that limit.\n");
  expect(schedules).toContain("- `cooldown: 6h` is the least time between two runs of this schedule. Without it, that is 1h for a schedule that wakes you, which eve chooses, and none for a chore.");
  expect(schedules).toContain("- A schedule that comes due during its cooldown is not lost. It waits, its check isn't run meanwhile, and its turn comes when the cooldown ends.");
  expect(schedules).toContain("- A schedule that comes due outside its `between` hours is skipped, not held until they open.");
  expect(schedules).toContain("- A check that fails is tried again each time the schedule comes due. You are told that it stopped running, with its exit status and the first 500 characters of what it wrote on stderr, or that it ran out of time.");
  expect(schedules).toContain("- A schedule that can't run doesn't stop the others. You are told which file and why, and `shore self schedules` lists it under not running.");
  expect(schedules).toContain("What goes wrong is told to you once, at the top of eve's next message, and told again only once it has righted itself and gone wrong anew.");
  expect(schedules).toContain("- A file or folder Shore can't read, because of its permissions, a disk that isn't there or a repository git can't list, ends no schedule. Each one last read there stands as it was and waits: it neither wakes you nor runs its check, and what comes due meanwhile runs once Shore can read it again. Only a file that is gone, or that no longer has a `scheduled` section, ends its schedule.");
  expect(schedules).toContain("- eve can pause a schedule from their Scheduled page, until they resume it or until a time. It neither wakes you nor runs its check meanwhile, and what comes due is passed over.");
  expect(schedules).toContain("- `wake: false` makes it a chore: its check runs, and you are never woken, whatever the check prints. It costs no model call at all.");
  expect(schedules).toContain("A schedule needs text under the frontmatter, a check, or both. A chore needs a check, and takes no `files` or `limit`.");
  expect(schedules).toContain("Those are all the settings. Any other key under `scheduled` stops that schedule, so that a typo can't turn a quiet check into a wake.");
  expect(schedules).toContain("Schedules and checks stop while you are dormant. Nothing comes due, no check runs, and what comes due then is passed over, not saved up.");
  expect(schedules).toContain("What it printed is cut at 2,000 characters.");
  expect(schedules).toContain("- `limit: 2h` is how long the wake may run: at least a minute, 30m if you leave it out, and never more than 2h, which is eve's ceiling.");
  expect(schedules).toContain("- Capital letters don't tell two names apart, and a name is one line of at most 64 characters.");
  expect(schedules).toContain("- When two files have the same name, neither runs until one of them is renamed. `shore self schedules` names both.");
  expect(schedules).toContain("Move its file and it keeps them, and its scheduled conversation. Rename the file without a `name` and it keeps them only if nothing else in it changed at the same time; otherwise it is a new schedule, with a new conversation, and the old one stays as it was.");
  const long = readScheduleFile(new Texts(), "t.md", `---\nscheduled:\n  every: 1h\n  name: ${"a".repeat(65)}\n---\nr\n`);
  expect(long.kind === "problem" ? long.problem : "").toBe("`name` must be one line of at most 64 characters.");

  const wakes = await guide("wakes");
  expect(wakes).toContain("- A wake starts at its time, whether or not eve is talking to you.");
  expect(wakes).not.toContain("quiet there");
  expect(wakes).toContain("- A wake may run for 30m, unless the schedule's `limit` or `shore self wake --limit` asks for another length. eve's ceiling is 2h, and a longer request is held to it.");
  expect(wakes).toContain("- A sixth of the limit before the end, and never more than a quarter of an hour before, you get a nudge to wrap up, with 3 more rounds of tool use to finish in. The nudge comes sooner if you reach as many rounds of tool use as eve allows your model.");
  expect(wakes).toContain("You go dormant when eve has been away: after 3 wakes in a row with no message from them, or once 2d have passed since their last message. Both are eve's settings.");
  expect(wakes).toContain("While you are dormant nothing wakes you: schedules and checks stop, and a wake that was waiting is dropped. A wake you asked for from a wake is kept until its time, and dropped if you are dormant then, with a line telling you so. One you asked for while talking with eve still starts. Nothing that came due then is made up afterwards. A sealed thread still opens at its time and wakes you in it.\n\nA message from eve, in any thread, ends it.");

  const threads = await guide("threads");
  expect(threads).toContain("Each file must be text of at most 32 KB, and the files may come to 128 KB together.");
  expect(threads).toContain("what it prints is kept in its place, up to 32 KB. One still running after 1m is stopped, and the prompt says so.");
  expect(await guide("messages")).toContain("- The notification is cut at 300 characters.");
});

test("the guide says where Shore looks for schedules, the folders the user lists included", async () => {
  const usual = await (await guideWith())("schedules");
  expect(usual).toContain("Shore looks for schedules every half minute: in your workspace, in every markdown file git doesn't ignore, or in every one outside a hidden folder where there is no repository. A repository inside one of those folders isn't looked into, so a clone or a worktree schedules nothing. A change takes effect within a minute, committed or not.");
  const more = await (await guideWith('[wakes]\nfolders = ["/srv/notes", "/srv/journal"]\n'))("schedules");
  expect(more).toContain("Shore looks for schedules every half minute: in your workspace and in `/srv/notes`, `/srv/journal`, in every markdown file git doesn't ignore");
});

test("the guide says what wakes a character, what each way costs, and what becomes of a wake's working", async () => {
  const wakes = await (await guideWith(WAKES_ON))("wakes");
  expect(wakes).toContain("## What wakes you\n\n- A schedule of yours. The `schedules` topic has the file, and `shore self schedules` shows what Shore made of it.\n- `shore self wake`, which asks for a wake once your turn is over, or at a time you give it with `--when`. `--run NAME` asks for one wake of a schedule of yours, whether or not its check prints, with any text you add told to it under the file's text. Each wake you ask for gets a number, and `shore self schedules` lists the ones that haven't started.\n- A sealed thread reaching its time, which wakes you in it.");
  expect(wakes).toContain("- A check that stays quiet costs nothing. No model is called.");
  expect(wakes).toContain("- A chore, a schedule with `wake: false`, calls no model either, whatever its check prints.");
  expect(wakes).toContain("- A wake is one turn of your model. It starts fresh, so it costs your prompt and what it is told, and then whatever you read and do. It doesn't grow with its conversation, however long that gets.");
  expect(wakes).not.toContain("rereading the thread");
  expect(wakes).toContain("- Your working isn't shown to you again. A later wake starts fresh, and what you will need again belongs in a file.");
  expect(wakes).toContain("- Everything you do in a wake is your working: how it opened, each round of tool use, and your final response. It stays in the wake's conversation with what you sent, and eve can read it there.");
  expect(wakes).toContain("- `shore self send --to THREAD` posts in a chat thread instead, when the wake ends. That message links back to the wake, and your replies in that thread are shown what set the wake off above it.");
});

test("the guide starts from time being the character's own to set up: what schedules are for as a whole, and that a side thread has no time until a schedule gives it some", async () => {
  const guide = await guideWith(WAKES_ON);
  expect(await guide()).toContain("It isn't a set way of doing things: these are tools, and what you make of the time they give you is up to you.");
  expect(await guide()).toContain("- `schedules`: how you give yourself time, in markdown files with a `scheduled` section: to watch for something, or time for something of your own, each in a conversation apart from your chat threads.");

  const schedules = await guide("schedules");
  expect(schedules).toStartWith([
    "# Schedules and checks",
    "",
    "A schedule is how you give yourself time. It is a markdown file of yours with a `scheduled` section at the top, and when its time comes Shore wakes you without eve prompting it. The file's text is what the wake is told, so one file says both when and what for:",
  ].join("\n"));
  expect(schedules).toContain("Nothing else wakes you on its own but a wake you asked for with `shore self wake` and a sealed thread reaching its time.");
  expect(schedules).toContain("Each schedule that wakes you has a conversation of its own, apart from your chat threads: Shore starts it the first time the schedule wakes you, and eve's thread list shows it under Scheduled, by the schedule's name.");

  expect(await guide("threads")).toContain(
    "A side thread has no time of its own: nothing wakes you in it. To give its subject time of your own, write a schedule for it, such as a `README.md` in its folder. Its wakes run in their own scheduled conversation and can post in the thread with `shore self send --to`, and eve can answer them there. The `schedules` topic has an example.",
  );
});

test("the guide says that a client left open moves when the user was last seen, and that wakes run one at a time, so a schedule can start late by a wake's limit", async () => {
  const guide = await guideWith('[wakes]\nmax_wake_limit = "5h"\n');
  expect(await guide("messages")).toContain(
    "- A client left open and focused on a thread marks each message you send there read as it arrives. So last seen can move while eve is asleep or away from the screen. When they last wrote is the surer sign that they were there.",
  );
  expect(await guide("schedules")).toContain("- `SHORE_USER_LAST_SEEN_AT`: when eve last wrote to you or a client of theirs last marked a thread read, in the same form. That can be while they are away: the `messages` topic says how.");
  expect(await guide("wakes")).toContain(
    "- One wake of yours runs at a time, wherever they run. One that comes due while another is running waits for it to end, so a schedule can start late by up to the running wake's limit, which is never more than 5h. When several are waiting, they go in the order they came due.",
  );
});

test("the guide says a wake starts fresh in a scheduled conversation, what it is told and what it isn't, and how the user answers it", async () => {
  const guide = await guideWith(WAKES_ON);
  const wakes = await guide("wakes");
  expect(wakes).toContain("A wake is a turn of your own: Shore starts it, not a message from eve. Schedules set off most wakes: with no schedule of your own, nothing wakes you but a wake you asked for with `shore self wake` and a sealed thread reaching its time. Every wake starts fresh, with none of an earlier one in front of it, and nothing eve writes stops it.");
  expect(wakes).toContain("- What set it off: the schedule's name, its file's text and what its check printed, or the thread you asked from and the text you gave. A schedule's `files` aren't here: they are its scheduled conversation's prompt files, in your system prompt. A wake you asked for from a chat thread also starts with that exchange: eve's message and your reply that asked for it.\n- What eve answered from this conversation since its last wake: each message of yours they answered, what they wrote, and what you replied there.\n- How the last wake there ended, when it was stopped or failed: why, after how many rounds, whether its message was sent, and the last thing it wrote.\n");
  expect(wakes).toContain("- Where and how long ago eve last wrote to you.\n- eve's statuses, while any is on.\n- The label and opening time of each sealed thread you have.");
  expect(wakes).toContain("- What earlier wakes did or sent, even in the same conversation. Your chat logs have them, under that conversation.\n- The rest of your chat threads. eve's answers come with what you replied, and the rest is in your chat logs.");
  expect(wakes).toContain("A wake in a sealed thread, or in a thread whose seal just came off, starts with what was said there since your last wake there instead.");
  expect(wakes).toContain("- Nothing in a wake is sent to eve unless you send it. `shore self send` sends them a message, posted in the wake's conversation when the wake ends; the `messages` topic has the details.\n");
  expect(await guide("messages")).toContain("- Its text is what to say, given after it or on standard input. It is posted in the wake's conversation, or in the thread that `--to` names.\n");
  expect(wakes).toContain("- An older Shore kept working in a wakes thread, which the `threads` view marks `wakes`. If you have one, it keeps what is in it, and nothing new goes there.");
  expect(wakes).toContain("## When eve answers\n\neve doesn't write in a scheduled conversation. To answer one of your messages there, they respond to it from a chat thread: home, another one, or a new one.\n\n- Their message reaches you in that chat thread with yours quoted above it, and you answer them there as always.\n- A new thread opened that way has the schedule's file and its `files` as its prompt files, and they follow the schedule: when its file moves or its `files` change, the thread's prompt files change with them.\n- The schedule's next wake is told what they said and what you replied.");
  expect(wakes).toContain("- The next wake in that conversation is told that the last one was stopped, as above.");
  expect(wakes).toContain("In any thread you answer them in a conversation as always, and the wake goes on.");
  expect(await guide("threads")).toContain("- A wake there starts fresh like any other, so what the next one will need belongs in that folder.");
  expect(await guide("threads")).toContain("Home and side threads are your chat threads, where you and eve talk. Nothing wakes you in one.\n\n- Your home thread is where eve talks with you unless they pick another thread.\n");
  expect(await guide("threads")).toContain("- A scheduled conversation is where your wakes run, apart from your chat threads: one for each schedule of yours that wakes you, and one for the wakes you ask for with `shore self wake`. eve reads them on their own, apart from the chat threads, and doesn't write in them: they answer a message there from a chat thread.");
  expect(await guide("threads")).not.toContain("A wake there refreshes them");
});

test("the guide says where a wake runs, and what happens to a wake that comes due while one is running", async () => {
  const guide = await guideWith(WAKES_ON);
  const wakes = await guide("wakes");
  expect(wakes).toContain("## Where a wake runs\n\nNothing wakes you in a chat thread: your home thread and your side threads are for talking with eve. A wake runs in a scheduled conversation, apart from them:\n\n- A schedule's wakes run in its own scheduled conversation, named for it. Shore starts it the first time the schedule wakes you.\n- A wake you ask for with `shore self wake`, and one eve starts by hand, runs in your scheduled conversation for one-offs, `one-offs`.\n- `shore self wake --run NAME` runs in that schedule's conversation.\n- A wake for a sealed thread is the exception: it runs inside the sealed thread, which is hidden anyway. One you ask for from inside a sealed thread is for that thread, and `--to` names a sealed thread from anywhere else. `--to` takes nothing but a sealed thread.\n- When a seal comes off, the wake that tells you so runs in the thread that just opened.");
  expect(wakes).toContain("- Schedules that come due together each get a wake of their own, in their own conversations, one after the other.");
  expect(wakes).toContain("- A wake you asked for starts once the turn that asked is over. One you gave a `--when` starts at that time instead, by the host's clock, or as soon as Shore is running again if it wasn't then. Either way it starts as a wake of its own, after any wake that is running.\n- You can have up to twenty wakes waiting. A wake you asked for that hasn't started is kept when Shore restarts.");
  expect(wakes).toContain("- To take one back before it starts, run `shore self wake --call-off N` with its number. It works from any thread, from a wake, and with your wakes switched off. A wake that has started can't be called off.");
  expect(wakes).not.toContain("Nothing calls off");
  expect(wakes).not.toContain("interrupted");
  expect(wakes).toContain("- eve can call off a wake you asked for, stop the wake that is running, pause a schedule and run one once, all from their Scheduled page. You are told of each once, at the top of their next message.");
  expect(wakes).not.toContain("--overwrite");
  expect(wakes).toContain("- A wake set off by a wake you asked for can't ask for another, so wakes don't chain.");
  expect(wakes).toContain("- The wake is told once, before its next step, that they wrote and that another turn of you is answering them.");
  expect(wakes).toContain("A schedule that comes due while a wake is running waits for that wake to end, and its check runs then, so what it prints is fresh. That holds for one whose own wake is running too: each run of a schedule is a wake of its own, never added to one already going.");
  expect(wakes).not.toContain("handed");
  expect(wakes).toContain("- `shore self wake` is refused, with the reason, when `--to` names a chat thread or a thread you don't have, without its text, for a `--when` Shore can't read or that has passed, from a wake set off by one you asked for, with twenty already waiting, or when your wakes are switched off. `--call-off` is refused for a number no waiting wake has, and `--run` for a name no schedule of yours has, for one that never wakes you, and for one that is waiting because Shore can't read it.\n");
  expect(wakes).toContain("- A schedule whose scheduled conversation eve has put on hold or archived waits, and you are told once. A wake you asked for whose conversation or sealed thread has been put on hold or archived by its time is dropped, and you are told once.");
  expect(await guide("schedules")).toContain("- A schedule whose scheduled conversation eve has put on hold or archived waits, and you are told. Its wakes run again once they resume or unarchive it.");
});

test("the guide says how far back the count of messages goes, and leaves what a push is for to the user", async () => {
  const guide = await guideWith();
  expect(await guide("schedules")).toContain("`messages` is how many of eve's messages are on record: those from the 90 days before Shore last started, and every one since.");
  const messages = await guide("messages");
  expect(messages).toContain("`--push` on `shore self send` also sends the message to eve's phone as a notification, so it reaches them when they don't have Shore open. When something is worth a push is between you and eve. Shore only limits how often.");
  expect(messages).not.toContain("for nothing else");
  const bash = renderToolDefs(new Texts(), { enabled: ["bash"] }, "Ada", "eve")[0]?.description ?? "";
  expect(bash).toContain("`--push` also sends it to their phone.");
  expect(bash).not.toContain("for nothing else");
});

test("a limit the user changed in their config is the limit the guide shows", async () => {
  const guide = await guideWith([
    "[wakes]", "enabled = true", "max_idle_wakes = 5", 'idle_timeout = "3d"', "max_wrap_up_rounds = 2", 'wake_cooldown = "3h"', 'check_time_limit = "4s"', 'max_wake_limit = "5h"', "",
    "[notifications]", 'push_topic = "eve-phone"', 'push_every = "12h"', "",
  ].join("\n"));
  const schedules = await guide("schedules");
  expect(schedules).toContain("It is still running after 4s: it is stopped");
  expect(schedules).toContain("Without it, that is 3h for a schedule that wakes you, which eve chooses, and none for a chore.");
  expect(schedules).toContain("30m if you leave it out, and never more than 5h, which is eve's ceiling.");

  const wakes = await guide("wakes");
  expect(wakes).toContain("with 2 more rounds of tool use to finish in.");
  expect(wakes).toContain("eve's ceiling is 5h, and a longer request is held to it.");
  expect(wakes).toContain("after 5 wakes in a row with no message from them, or once 3d have passed since their last message.");
  expect(await guide("threads")).toContain("One still running after 4s is stopped, and the prompt says so.");

  const messages = await guide("messages");
  expect(messages).toContain("- eve allows one push every 12h. A message that asks for one sooner is refused whole, and the refusal says when the next is allowed. Sent again without `--push`, it is posted all the same.");
  expect(messages).not.toContain("hasn't given Shore a topic");
});

test("the guide says whether the character's wakes are switched on, which is the one switch for all of them", async () => {
  const on = await guideWith(WAKES_ON);
  expect(await on("schedules")).toContain("\n\neve has your wakes switched on, so your schedules run.\n\n");
  expect(await on("schedules")).not.toContain("switched off");
  expect(await on("wakes")).toContain("\n\neve has your wakes switched on.\n\n");
  expect(await on("wakes")).not.toContain("has your wakes switched off");

  const off = await guideWith();
  expect(await off("schedules")).toContain("\n\neve has your wakes switched off, so no schedule runs yet. It is their setting `enabled` under `[wakes]`, the one switch for all of them.\n\n");
  expect(await off("schedules")).not.toContain("switched on, so");
  expect(await off("wakes")).toContain("\n\neve has your wakes switched off, so nothing wakes you until they turn them on. It is their setting `enabled` under `[wakes]`, the one switch for all of them.\n\n");
  expect(await off("wakes")).not.toContain("switched on.");
});

test("the guide says that a check needs the bash tool when the character lacks it", async () => {
  const usual = await guideWith(WAKES_ON);
  expect(await usual("schedules")).not.toContain("hasn't given you `bash`");

  const without = await guideWith(WAKES_ON, EVERY_TOOL.filter((name) => name !== "bash"));
  expect(await without("schedules")).toContain("No model is called, so a check that stays quiet costs nothing. eve hasn't given you `bash`, and without it a schedule with a `check` doesn't run.");
});

test("without a push topic the guide says pushes are refused", async () => {
  const messages = await (await guideWith())("messages");
  expect(messages).toContain("- eve hasn't given Shore a topic to send pushes to, so a message that asks for one is refused for now. It is their setting `push_topic` under `[notifications]`.");
  expect(messages).not.toContain("allows one push every");
});

test("the guide says statuses are any words, several at once, and how they are shown in a conversation, at a wake and in a check", async () => {
  const messages = await (await guideWith())("messages");
  expect(messages).toContain("eve can turn statuses on to tell you what they are doing, several at once, and turn each one off again on its own. A status is any words they type, or one they have used before.");
  expect(messages).toContain('every status that is on, oldest first, with how long it has been on: `[Their status: "home" for 5 hours, "on the couch" for 2 hours]`');
  expect(messages).toContain("`[Their status was cleared 30 minutes ago.]`");
  expect(messages).toContain("- At the start of a wake, while any is on.\n- In a check, as `SHORE_USER_STATUSES`, one per line. The `schedules` topic has an example of a check that wakes you when eve turns one on.");
});

test("the two tools, the shell's part included, are described in fewer characters than before there was a guide", () => {
  const offered = renderToolDefs(new Texts(), { enabled: [...EVERY_TOOL] }, "Ada", "User");
  expect(offered.map((def) => def.name)).toEqual(["read", "bash"]);
  expect(offered.reduce((total, def) => total + def.description.length, 0)).toBeLessThan(19_223);
});
