import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  changeProjects, cleanFolderName, cleanProjectName, findProject, MAX_FOLDER_NAME_LENGTH, MAX_PROJECT_FILES, MAX_PROJECT_NAME_LENGTH, newProjectId, pinnedCommand, ProjectError, projectErrorText, projectFiles,
  projectFolders, projectsFile, readProjects, refuseCommandFiles, requireLiveProject, requireProject, resolveProjectFiles, withFolderRenamed, withNewProject, withProjectEdit, writeProjects,
  type LocateFiles, type ProjectChange, type ProjectRecord, type ProjectsIndex,
} from "../src/engine/projects.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-11-18T14:30:00.000Z";
const LATER = "2026-11-19T09:00:00.000Z";

function project(id: string, name: string, extra: Partial<ProjectRecord> = {}): ProjectRecord {
  return { id, name, created_at: NOW, created_by: "user", history: [{ at: NOW, by: "user", made: true }], ...extra };
}

function index(...projects: ProjectRecord[]): ProjectsIndex {
  return { version: 1, projects };
}

function refusal(run: () => unknown): { kind: string; message: string; name: string | undefined } | undefined {
  try {
    run();
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    return { kind: error.kind, message: error.message, name: error.text?.name };
  }
  return undefined;
}

async function refusedAsync(run: () => Promise<unknown>): Promise<{ kind: string; message: string; name: string | undefined } | undefined> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    return { kind: error.kind, message: error.message, name: error.text?.name };
  }
  return undefined;
}

describe("a project's name", () => {
  test("is trimmed with its runs of space made one, and refused when empty, too long or holding a control character", () => {
    expect([cleanProjectName("  Garden \t  plans\n "), cleanProjectName("x".repeat(MAX_PROJECT_NAME_LENGTH)).length]).toEqual(["Garden plans", 80]);
    expect(refusal(() => cleanProjectName(" \n\t "))).toEqual({ kind: "invalid_name", name: "projects_name_empty", message: "Project name is required." });
    expect(refusal(() => cleanProjectName("x".repeat(MAX_PROJECT_NAME_LENGTH + 1)))).toEqual({ kind: "invalid_name", name: "projects_name_long", message: "Project name exceeds 80 characters." });
    expect(refusal(() => cleanProjectName("a\u0007b"))).toEqual({ kind: "invalid_name", name: "projects_name_control", message: "Project name cannot contain control characters." });
    expect(cleanProjectName(`  ${"x".repeat(MAX_PROJECT_NAME_LENGTH)}  `).length).toBe(MAX_PROJECT_NAME_LENGTH);
  });

  test("gives its id: lower case letters and digits joined by dashes, at most 48 long, and numbered past an id in use", () => {
    expect([
      newProjectId(index(), "Garden Plans!"), newProjectId(index(), "--Café  über--"), newProjectId(index(), "日本"), newProjectId(index(), "   "),
      newProjectId(index(), `${"a".repeat(47)} b c`), newProjectId(index(), "A1_b2"),
    ]).toEqual(["garden-plans", "cafe-uber", "project", "project", "a".repeat(47), "a1-b2"]);
    expect(newProjectId(index(project("garden", "Garden"), project("garden-2", "Garden 2")), "garden")).toBe("garden-3");
    expect(newProjectId(index(project("garden-2", "Other")), "Garden")).toBe("garden");
  });
});

describe("finding a project", () => {
  const kept = index(project("garden", "Lawn"), project("lawn", "Garden"), project("old", "Old things", { archived: NOW }));

  test("is by its id first, and then by its name in any case, with the space around either ignored", () => {
    expect([findProject(kept, " lawn ")?.id, findProject(kept, "garden")?.id, findProject(kept, "OLD THINGS")?.id, findProject(kept, "Lawn")?.id, findProject(kept, "nope")]).toEqual([
      "lawn", "garden", "old", "garden", undefined,
    ]);
  });

  test("refuses one there isn't, and an archived one where a live one is needed, naming it", () => {
    expect(requireProject(kept, "old").id).toBe("old");
    expect(refusal(() => requireProject(kept, " nope "))).toEqual({ kind: "not_found", name: "projects_not_found", message: "Project not found: \"nope\"." });
    expect(requireLiveProject(kept, "Lawn").id).toBe("garden");
    expect(refusal(() => requireLiveProject(kept, "old"))).toMatchObject({ kind: "archived", name: "projects_archived" });
    let thrown: unknown;
    try {
      requireLiveProject(kept, "old");
    } catch (error) {
      thrown = error;
    }
    expect(thrown instanceof Error ? thrown.name : undefined).toBe("ProjectError");
    try {
      requireLiveProject(kept, "old");
    } catch (error) {
      expect(projectErrorText(new Texts(), error as ProjectError, { user: "Mara", project: "ignored" })).toBe("Project \"Old things\" is archived (only Mara can unarchive it).");
    }
    expect(projectErrorText(new Texts(), new ProjectError("invalid_files", "plain words"))).toBe("plain words");
  });
});

describe("a project's files", () => {
  test("are paths in the workspace, made plain, or commands after a !, each kept once", () => {
    expect(projectFiles([" notes/plan.md ", "/workspace/./notes//plan.md", "a\\b.md", "!  git log -3 ", "! git log -3", "!date"])).toEqual(["notes/plan.md", "a/b.md", "!git log -3", "!date"]);
    expect([pinnedCommand("!git status"), pinnedCommand("!"), pinnedCommand("notes.md"), pinnedCommand(" !x")]).toEqual(["git status", "", undefined, undefined]);
  });

  test("refuse a command with nothing in it or over more than one line, an empty path, one leaving the workspace, and a file whose name starts with !", () => {
    expect([
      refusal(() => projectFiles(["!   "])), refusal(() => projectFiles(["!ls\nrm x"])), refusal(() => projectFiles(["!ls\0"])), refusal(() => projectFiles(["!ls\rx"])),
      refusal(() => projectFiles(["./"])), refusal(() => projectFiles(["notes/../../etc"])), refusal(() => projectFiles(["notes/!x"])), refusal(() => projectFiles(["/!x"])),
    ].map((each) => each?.message)).toEqual([
      "empty command after !",
      "command \"!ls\\nrm x\" must be a single line",
      "command \"!ls\\u0000\" must be a single line",
      "command \"!ls\\rx\" must be a single line",
      "empty file path",
      "\"notes/../../etc\" is outside the workspace",
      undefined,
      "!x starts with !, which is reserved for commands",
    ]);
    expect(projectFiles(["notes/!x"])).toEqual(["notes/!x"]);
  });

  test("are at most twenty, counted after repeats are dropped", () => {
    const twenty = Array.from({ length: MAX_PROJECT_FILES }, (_, n) => `f${String(n)}.md`);
    expect(projectFiles([...twenty, "f0.md"])).toEqual(twenty);
    expect(refusal(() => projectFiles([...twenty, "!date"]))).toEqual({ kind: "invalid_files", name: "projects_files_too_many", message: "project can have at most 20 files" });
  });

  test("a command that wasn't there before is refused to a character without bash, naming each one", () => {
    expect(refuseCommandFiles(["a.md", "!date"], ["!date"])).toBeUndefined();
    expect(refuseCommandFiles(["a.md"], [])).toBeUndefined();
    expect(refusal(() => refuseCommandFiles(["!date", "!ls", "a.md", "!pwd"], ["!date"]))).toEqual({
      kind: "invalid_files", name: "projects_files_no_bash",
      message: "unchanged: project commands require bash (!ls, !pwd)",
    });
  });

  test("are looked for in the workspace, links and commands included, and kept in the order given", async () => {
    const asked: string[][] = [];
    const locate: LocateFiles = async (files) => {
      asked.push(files);
      return { paths: files.map((file) => file.startsWith("[[") ? `found/${file.slice(2, -2)}.md` : `/workspace/${file}`), problems: [] };
    };
    expect(await resolveProjectFiles(new Texts(), [" [[plan]] ", "!date", "./notes/a.md", "! ls "], locate, [])).toEqual(["found/plan.md", "!date", "notes/a.md", "!ls"]);
    expect(asked).toEqual([["[[plan]]", "notes/a.md"]]);
    expect(await resolveProjectFiles(new Texts(), ["!date"], locate, [])).toEqual(["!date"]);
    expect(asked.at(-1)).toEqual([]);
  });

  test("that can't be loaded are all named together, one alone said as a file, and nothing changes", async () => {
    const locate: LocateFiles = async (files) => ({ paths: files.filter((file) => file !== "gone.md"), problems: files.includes("gone.md") ? ["gone.md doesn't exist"] : [] });
    const one = await refusedAsync(() => resolveProjectFiles(new Texts(), ["gone.md", "a.md"], locate, []));
    expect(one).toEqual({ kind: "invalid_files", name: "projects_files_unloadable", message: "unchanged: failed to load file:\n- gone.md doesn't exist" });
    const many = await refusedAsync(() => resolveProjectFiles(new Texts(), ["../out", "gone.md", "SOUL.md", "a.md", "workspace/SOUL.md"], locate, ["SOUL.md"]));
    expect(many?.message).toBe([
      "unchanged: failed to load files:",
      "- \"../out\" is outside the workspace",
      "- gone.md doesn't exist",
      "- SOUL.md is already in the system prompt",
      "- SOUL.md is already in the system prompt",
    ].join("\n"));
  });
});

describe("making a project", () => {
  test("keeps its cleaned name, its id, and only the instructions and files it was given, and records who made it", () => {
    const first = project("garden", "Garden");
    const made = withNewProject(index(first), { name: "  Garden   two ", instructions: "  Keep it short. ", files: ["a.md", "!date"], by: "character" }, NOW);
    expect(made).toEqual({
      index: index(first, made.project),
      project: {
        id: "garden-two", name: "Garden two", instructions: "Keep it short.", files: ["a.md", "!date"], created_at: NOW, created_by: "character",
        history: [{ at: NOW, by: "character", made: true }],
      },
    });
    expect(Object.keys(withNewProject(index(), { name: "Bare", instructions: "  ", files: [], by: "user" }, NOW).project)).toEqual(["id", "name", "created_at", "created_by", "history"]);
    expect(Object.keys(withNewProject(index(), { name: "Bare", by: "user" }, NOW).project)).toEqual(["id", "name", "created_at", "created_by", "history"]);
    expect(withNewProject(index(), { name: "Kept", by: "user", archived: LATER }, NOW).project.archived).toBe(LATER);
  });

  test("refuses a name another project has, in any case", () => {
    expect(refusal(() => withNewProject(index(project("lawn", "Garden")), { name: "GARDEN", by: "user" }, NOW))).toEqual({
      kind: "exists", name: "projects_exists", message: "Project already exists: \"Garden\".",
    });
  });
});

describe("editing a project", () => {
  const garden = project("garden", "Garden", { instructions: "Be brief.", files: ["a.md", "b.md"] });
  const other = project("lawn", "Lawn");
  const kept = index(garden, other);

  test("records each change by who made it, and changes nothing else", () => {
    const edited = withProjectEdit(kept, "Garden", { name: " Big   garden ", instructions: "Be thorough.", files: ["b.md", "c.md"] }, "character", LATER);
    const changes: ProjectChange[] = [
      { at: LATER, by: "character", renamed: "Big garden" },
      { at: LATER, by: "character", instructions: "changed" },
      { at: LATER, by: "character", added: ["c.md"], removed: ["a.md"] },
    ];
    expect(edited).toEqual({
      index: index(edited.project, other),
      project: { ...garden, name: "Big garden", instructions: "Be thorough.", files: ["b.md", "c.md"], history: [...garden.history, ...changes] },
      changes,
    });
  });

  test("records nothing for a name, instructions or files the same as before, and a new order of the same files is a change of its own", () => {
    expect(withProjectEdit(kept, "garden", { name: "Garden", instructions: " Be brief. ", files: ["a.md", "b.md"] }, "user", LATER).changes).toEqual([]);
    expect(withProjectEdit(kept, "garden", {}, "user", LATER)).toEqual({ index: index({ ...garden }, other), project: garden, changes: [] });
    expect(withProjectEdit(kept, "garden", { files: ["b.md", "a.md"] }, "user", LATER).changes).toEqual([{ at: LATER, by: "user", added: [], removed: [] }]);
  });

  test("sets, clears and changes instructions, and clears files when given none", () => {
    const bare = index(project("bare", "Bare"));
    expect(withProjectEdit(bare, "bare", { instructions: "New." }, "user", LATER)).toMatchObject({ project: { instructions: "New." }, changes: [{ instructions: "set" }] });
    const cleared = withProjectEdit(kept, "garden", { instructions: null, files: [] }, "user", LATER);
    expect([Object.keys(cleared.project), cleared.changes]).toEqual([
      ["id", "name", "created_at", "created_by", "history"],
      [{ at: LATER, by: "user", instructions: "cleared" }, { at: LATER, by: "user", added: [], removed: ["a.md", "b.md"] }],
    ]);
    expect(withProjectEdit(kept, "garden", { instructions: "  " }, "user", LATER).changes).toEqual([{ at: LATER, by: "user", instructions: "cleared" }]);
    expect(withProjectEdit(bare, "bare", { instructions: null }, "user", LATER).changes).toEqual([]);
  });

  test("refuses a name another project has, but not its own in another case", () => {
    expect(refusal(() => withProjectEdit(kept, "garden", { name: "lawn" }, "user", LATER))?.message).toBe("Project already exists: \"Lawn\".");
    expect(withProjectEdit(kept, "garden", { name: "GARDEN" }, "user", LATER).changes).toEqual([{ at: LATER, by: "user", renamed: "GARDEN" }]);
  });

  test("archives and brings back, and an archived project can only be put in a folder or brought back", () => {
    const archived = withProjectEdit(kept, "garden", { archived: true }, "user", LATER);
    expect([archived.project.archived, archived.changes]).toEqual([LATER, [{ at: LATER, by: "user", archived: true }]]);
    expect(withProjectEdit(kept, "garden", { archived: false }, "user", LATER).changes).toEqual([]);
    expect(refusal(() => withProjectEdit(archived.index, "garden", { name: "New" }, "user", LATER))?.kind).toBe("archived");
    expect(refusal(() => withProjectEdit(archived.index, "garden", { archived: true }, "user", LATER))?.kind).toBe("archived");
    expect(refusal(() => withProjectEdit(archived.index, "garden", { folder: "Plots", name: "New" }, "user", LATER))?.kind).toBe("archived");
    expect(withProjectEdit(archived.index, "garden", { folder: "Plots" }, "user", NOW)).toMatchObject({ project: { folder: "Plots", archived: LATER }, changes: [{ at: NOW, by: "user", folder: "Plots" }] });
    const back = withProjectEdit(archived.index, "garden", { archived: false, name: "Back" }, "user", NOW);
    expect([back.project.archived, back.project.name, back.changes]).toEqual([undefined, "Back", [{ at: NOW, by: "user", renamed: "Back" }, { at: NOW, by: "user", archived: false }]]);
    expect(refusal(() => withProjectEdit(kept, "nope", {}, "user", LATER))?.kind).toBe("not_found");
  });
});

describe("a project's model", () => {
  test("is kept when the project is made with one, after its files, and left out when it isn't", () => {
    const made = withNewProject(index(), { name: "Club", files: ["a.md"], chat_model: "anthropic:fable", by: "user" }, NOW).project;
    expect([Object.keys(made), made.chat_model]).toEqual([["id", "name", "files", "chat_model", "created_at", "created_by", "history"], "anthropic:fable"]);
    expect(withNewProject(index(), { name: "Club", by: "user" }, NOW).project).not.toHaveProperty("chat_model");
  });

  test("is set, changed and cleared by an edit, each recorded with the model it went to, and the same model again changes nothing", () => {
    const bare = index(project("club", "Club"));
    const set = withProjectEdit(bare, "club", { chat_model: "anthropic:fable" }, "user", LATER);
    expect([set.project.chat_model, set.changes]).toEqual(["anthropic:fable", [{ at: LATER, by: "user", model: "anthropic:fable" }]]);
    expect(withProjectEdit(set.index, "club", { chat_model: "anthropic:opus" }, "character", LATER)).toMatchObject({ project: { chat_model: "anthropic:opus" }, changes: [{ by: "character", model: "anthropic:opus" }] });
    const cleared = withProjectEdit(set.index, "club", { chat_model: null }, "user", LATER);
    expect([Object.keys(cleared.project), cleared.changes]).toEqual([["id", "name", "created_at", "created_by", "history"], [{ at: LATER, by: "user", model: "" }]]);
    expect([
      withProjectEdit(set.index, "club", { chat_model: "anthropic:fable" }, "user", LATER).changes,
      withProjectEdit(bare, "club", { chat_model: null }, "user", LATER).changes,
      withProjectEdit(set.index, "club", {}, "user", LATER).project.chat_model,
    ]).toEqual([[], [], "anthropic:fable"]);
  });
});

describe("a project's reasoning effort", () => {
  test("is kept when the project is made with one, after its model, and left out when it isn't", () => {
    const made = withNewProject(index(), { name: "Club", chat_model: "anthropic:fable", reasoning_effort: "high", by: "user" }, NOW).project;
    expect([Object.keys(made), made.reasoning_effort]).toEqual([["id", "name", "chat_model", "reasoning_effort", "created_at", "created_by", "history"], "high"]);
    expect(withNewProject(index(), { name: "Club", by: "user" }, NOW).project).not.toHaveProperty("reasoning_effort");
  });

  test("is set, changed and cleared by an edit, each recorded with the effort it went to, and the same effort again changes nothing", () => {
    const bare = index(project("club", "Club"));
    const set = withProjectEdit(bare, "club", { reasoning_effort: "high" }, "user", LATER);
    expect([set.project.reasoning_effort, set.changes]).toEqual(["high", [{ at: LATER, by: "user", effort: "high" }]]);
    expect(withProjectEdit(set.index, "club", { reasoning_effort: "low" }, "character", LATER)).toMatchObject({ project: { reasoning_effort: "low" }, changes: [{ by: "character", effort: "low" }] });
    const cleared = withProjectEdit(set.index, "club", { reasoning_effort: null }, "user", LATER);
    expect([Object.keys(cleared.project), cleared.changes]).toEqual([["id", "name", "created_at", "created_by", "history"], [{ at: LATER, by: "user", effort: "" }]]);
    expect([
      withProjectEdit(set.index, "club", { reasoning_effort: "high" }, "user", LATER).changes,
      withProjectEdit(bare, "club", { reasoning_effort: null }, "user", LATER).changes,
      withProjectEdit(set.index, "club", {}, "user", LATER).project.reasoning_effort,
    ]).toEqual([[], [], "high"]);
  });
});

describe("a project's folder", () => {
  test("is a name trimmed with its runs of space made one, none when empty, and refused when too long or holding a control character", () => {
    expect([cleanFolderName("  rp \t stuff\n "), cleanFolderName(" \n "), cleanFolderName(null), cleanFolderName(undefined), cleanFolderName("x".repeat(MAX_FOLDER_NAME_LENGTH))?.length]).toEqual(["rp stuff", undefined, undefined, undefined, 40]);
    expect(refusal(() => cleanFolderName("x".repeat(MAX_FOLDER_NAME_LENGTH + 1)))).toEqual({ kind: "invalid_folder", name: "projects_folder_long", message: "Folder name exceeds 40 characters." });
    expect(refusal(() => cleanFolderName("a\u0007b"))).toEqual({ kind: "invalid_folder", name: "projects_folder_control", message: "Folder name cannot contain control characters." });
  });

  test("is given when the project is made, spelled as a folder already there in any case", () => {
    const made = withNewProject(index(project("saltmarsh", "Saltmarsh", { folder: "RP" })), { name: "Cyrodiil", folder: " rp ", by: "character" }, LATER).project;
    const loose = withNewProject(index(), { name: "Lawn", folder: "  ", by: "user" }, LATER).project;
    expect([made.folder, made.history, "folder" in loose]).toEqual(["RP", [{ at: LATER, by: "character", made: true }], false]);
  });

  test("is changed by an edit, which records where it went, and an empty one takes it out", () => {
    const start = index(project("garden", "Garden"), project("roses", "Roses", { folder: "Flowers" }));
    const moved = withProjectEdit(start, "garden", { folder: "flowers" }, "character", LATER);
    expect([moved.project.folder, moved.changes]).toEqual(["Flowers", [{ at: LATER, by: "character", folder: "Flowers" }]]);
    const out = withProjectEdit(moved.index, "garden", { folder: null }, "user", LATER);
    expect(["folder" in out.project, out.changes, withProjectEdit(moved.index, "garden", { folder: "" }, "user", LATER).changes]).toEqual([false, [{ at: LATER, by: "user", folder: "" }], [{ at: LATER, by: "user", folder: "" }]]);
    expect([withProjectEdit(moved.index, "garden", { folder: "FLOWERS" }, "user", LATER).changes, withProjectEdit(start, "garden", { folder: null }, "user", LATER).changes, withProjectEdit(start, "garden", {}, "user", LATER).changes], "the same folder, none for one in none, or no folder given changes nothing").toEqual([[], [], []]);
  });

  test("names are listed once each, in the first spelling, sorted without regard to case", () => {
    expect(projectFolders(index(project("a", "A", { folder: "rp" }), project("b", "B"), project("c", "C", { folder: "Games" }), project("d", "D", { folder: "RP" }), project("e", "E", { folder: "au" })))).toEqual(["au", "Games", "rp"]);
  });
});

describe("renaming a folder", () => {
  const start = () => index(
    project("a", "A", { folder: "rp" }), project("b", "B", { folder: "RP", archived: NOW }), project("c", "C", { folder: "Games" }), project("d", "D"),
  );

  test("moves every project in it, archived ones too, and records the move in each", () => {
    const { index: after, moved } = withFolderRenamed(start(), " Rp ", "Roleplay", "user", LATER);
    expect([moved, after.projects.map((each) => each.folder), after.projects.map((each) => each.history.at(-1))]).toEqual([
      2, ["Roleplay", "Roleplay", "Games", undefined],
      [{ at: LATER, by: "user", folder: "Roleplay" }, { at: LATER, by: "user", folder: "Roleplay" }, { at: NOW, by: "user", made: true }, { at: NOW, by: "user", made: true }],
    ]);
  });

  test("into the name of another folder puts the two together under that one's spelling, and a new case of its own name respells it", () => {
    expect(withFolderRenamed(start(), "games", "RP", "user", LATER).index.projects.map((each) => each.folder)).toEqual(["rp", "RP", "rp", undefined]);
    expect(withFolderRenamed(start(), "games", "GAMES", "user", LATER).index.projects.map((each) => each.folder)).toEqual(["rp", "RP", "GAMES", undefined]);
  });

  test("to nothing takes its projects out of it", () => {
    const { index: after, moved } = withFolderRenamed(start(), "rp", null, "user", LATER);
    expect([moved, after.projects.map((each) => "folder" in each), after.projects[0]?.history.at(-1)]).toEqual([2, [false, false, true, false], { at: LATER, by: "user", folder: "" }]);
  });

  test("refuses a folder no project is in, and a new name that isn't one", () => {
    expect(refusal(() => withFolderRenamed(start(), "lewd", "x", "user", LATER))).toEqual({ kind: "not_found", name: "projects_folder_not_found", message: "Folder not found: \"lewd\"." });
    expect(refusal(() => withFolderRenamed(start(), "rp", "a\u0001", "user", LATER))?.name).toBe("projects_folder_control");
  });
});

describe("the projects file", () => {
  test("lives in the character's folder, and reads as empty when missing or unreadable", async () => {
    const data = await mkdtemp(testTmp("projects-"));
    expect(projectsFile(data, "ada")).toBe(join(data, "ada", "projects.json"));
    expect(readProjects(data, "ada")).toEqual(index());
    await mkdir(join(data, "ada"), { recursive: true });
    for (const body of ["{", "null", "[]", "{\"projects\": 3}"]) {
      await writeFile(projectsFile(data, "ada"), body);
      expect(readProjects(data, "ada")).toEqual(index());
    }
  });

  test("keeps only projects with an id, a name and a history", async () => {
    const data = await mkdtemp(testTmp("projects-"));
    const good = project("garden", "Garden");
    writeProjects(data, "ada", { version: 1, projects: [good, { id: 3, name: "x", history: [] }, { id: "x", name: 3, history: [] }, { id: "x", name: "x" }, null, "x"] as unknown as ProjectRecord[] });
    expect(readProjects(data, "ada")).toEqual(index(good));
  });

  test("reads a project's model without a [1m] that changes nothing", async () => {
    const data = await mkdtemp(testTmp("projects-"));
    writeProjects(data, "ada", index(project("garden", "Garden", { chat_model: "claude_agent:claude-opus-5-5[1m]" }), project("shed", "Shed")));
    expect(readProjects(data, "ada")).toStrictEqual(index(project("garden", "Garden", { chat_model: "claude_agent:claude-opus-5-5" }), project("shed", "Shed")));
  });

  test("is written as indented JSON ending in a newline, and changes made at once are each kept", async () => {
    const data = await mkdtemp(testTmp("projects-"));
    writeProjects(data, "ada", index());
    expect(await readFile(projectsFile(data, "ada"), "utf8")).toBe("{\n  \"version\": 1,\n  \"projects\": []\n}\n");
    const add = (name: string) => changeProjects(data, "ada", (current) => {
      const made = withNewProject(current, { name, by: "user" }, NOW);
      return { index: made.index, value: made.project.id };
    });
    expect(await Promise.all([add("One"), add("Two"), add("one!")])).toEqual(["one", "two", "one-2"]);
    expect(readProjects(data, "ada").projects.map((each) => each.name)).toEqual(["One", "Two", "one!"]);
  });
});
