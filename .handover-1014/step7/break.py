# Break the rules for what Shore can't read one at a time and see whether a test notices. Run inside the test build's daemon folder.
import subprocess, shutil, os, re, sys
T=['tests/schedules_shore_cant_read.test.ts','tests/schedule_changes_recorded.test.ts','tests/change_record.test.ts','tests/schedules_from_files.test.ts','tests/schedules_say_how_they_stand.test.ts']
N='src/autonomy/schedule_scan.ts'
L='src/autonomy/trigger_loop.ts'
U='src/autonomy/schedule_status.ts'
C='src/autonomy/change_record.ts'
S='src/autonomy/trigger_service.ts'
breaks=[
 # why something can't be read
 ('a refusal by its code is not called permission denied', N, 'if (/^E(ACCES|PERM)$/u.test(code) || /\\bE(ACCES|PERM)\\b/u.test(said)) return "permission denied";', 'if (/\\bE(ACCES|PERM)\\b/u.test(said)) return "permission denied";'),
 ('a refusal named only in the message is not called permission denied', N, 'if (/^E(ACCES|PERM)$/u.test(code) || /\\bE(ACCES|PERM)\\b/u.test(said)) return "permission denied";', 'if (/^E(ACCES|PERM)$/u.test(code)) return "permission denied";'),
 ('the system\'s words come with the call and the path', N, 'return /^E[A-Z]+: ([^,\\n]+)/u.exec(said)?.[1] ?? said.replace(/\\n[\\s\\S]*$/u, "");', 'return said.replace(/\\n[\\s\\S]*$/u, "");'),
 ('a reason of several lines is given whole', N, '?? said.replace(/\\n[\\s\\S]*$/u, "");', '?? said;'),
 ('a file that is gone counts as one Shore can\'t read', N, 'const isGone = (read: FileContent): boolean => "error" in read && (', 'const isGone = (read: FileContent): boolean => false && "error" in read && ('),
 ('gone is known only by its code', N, ' || /\\bENO(ENT|TDIR)\\b/u.test(read.error.message));', ');'),
 # looking in a folder
 ('a folder that isn\'t there is looked in all the same', N, 'if (await workspace.call("entries", { path: folder }, signal) === null) return { cant: "there is no such folder" };', 'await workspace.call("entries", { path: folder }, signal);'),
 ('a repository git can\'t list is taken to have no schedules', N, 'if (listed.code !== 0 && listed.code !== 1) return { cant: `git couldn\'t list its files: ${lastLine(listed.stderr)}` };', ''),
 ('git finding nothing counts as git failing', N, 'if (listed.code !== 0 && listed.code !== 1) return', 'if (listed.code !== 0) return'),
 ('why git failed is its first line, not its last', N, 'const lastLine = (text: string): string => text.trim().split("\\n").at(-1)?.trim() ?? "";', 'const lastLine = (text: string): string => text.trim().split("\\n").at(0)?.trim() ?? "";'),
 ('a walk that couldn\'t reach everything is believed', N, 'return { how: "walk", files: names(walked.stdout), partial: walked.code !== 0 };', 'return { how: "walk", files: names(walked.stdout), partial: false };'),
 ('every walk is taken to have missed something', N, 'return { how: "walk", files: names(walked.stdout), partial: walked.code !== 0 };', 'return { how: "walk", files: names(walked.stdout), partial: true };'),
 # the look as a whole
 ('a folder named twice is looked in twice', N, 'const roots = [...new Set(folders.map((each) => resolve(shownFrom, each)))];', 'const roots = folders.map((each) => resolve(shownFrom, each));'),
 ('a file two folders list is read as two', N, 'for (const each of look.files) if (!read.has(each.path)) read.set(each.path, each.content);', 'for (const each of look.files) read.set(`${each.path}${read.has(each.path) ? "/." : ""}`, each.content);'),
 ('a folder to leave out is looked in', N, '    if (before !== undefined) return { root, cant: before, slow: true };\n', ''),
 ('a folder left out is not said to have been slow', N, 'if (before !== undefined) return { root, cant: before, slow: true };', 'if (before !== undefined) return { root, cant: before, slow: false };'),
 ('a folder left out loses its reason', N, 'if (before !== undefined) return { root, cant: before, slow: true };', 'if (before !== undefined) return { root, cant: "", slow: true };'),
 ('a look has no time limit', N, '      return await within(limitMs, async (signal) => {\n        const looked = await lookIn(workspace, root, signal);', '      return await within(600_000, async (signal) => {\n        const looked = await lookIn(workspace, root, signal);'),
 ('a folder that ran out of time is not marked slow', N, 'return { root, cant: late(error) ? tooLong : whyNot(error), slow: late(error) };', 'return { root, cant: late(error) ? tooLong : whyNot(error), slow: false };'),
 ('running out of time is told as any failure', N, 'return { root, cant: late(error) ? tooLong : whyNot(error), slow: late(error) };', 'return { root, cant: whyNot(error), slow: late(error) };'),
 ('a folder Shore can\'t look in is not reported', N, '    bad.push({ folder: shown(look.root), why: look.cant, slow: look.slow });\n', ''),
 ('a read with no answer counts as gone', N, 'content: contents[index] ?? UNANSWERED }', 'content: contents[index] ?? { error: { code: "ENOENT", message: "" } } }'),
 # what was known and isn't read now
 ('a known file that can\'t be read is dropped', N, 'if (!("data" in content) && !isGone(content)) unread.push({ name, file, why: whyNot(content.error) });', ''),
 ('a known file that is gone is kept', N, 'if (!("data" in content) && !isGone(content)) unread.push(', 'if (!("data" in content)) unread.push('),
 ('a known file in a folder Shore can\'t look in is dropped', N, '    else if (around[0] !== undefined) unread.push({ name, file, why: cant.get(around[0]) ?? "", folder: shown(around[0]) });\n', ''),
 ('a known file in a folder off the list is kept', N, 'const around = roots.filter((root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`));', 'const around = roots;'),
 ('such a file does not say which folder', N, 'why: cant.get(around[0]) ?? "", folder: shown(around[0]) });', 'why: cant.get(around[0]) ?? "" });'),
 ('such a file loses the folder\'s reason', N, 'why: cant.get(around[0]) ?? "", folder: shown(around[0]) });', 'why: "", folder: shown(around[0]) });'),
 ('a known file that isn\'t listed is not asked after', N, '    if (looked.length > 0) asked.push({ name, file, path, sure: looked.some((root) => whole.has(root)) });\n    else if', '    if (looked.length > 0) { /* dropped */ }\n    else if'),
 ('a file a whole listing left out stays a schedule', N, 'if (!each.sure) read.set(each.path, content);', 'read.set(each.path, content);'),
 ('a file a partial walk left out is dropped though it can be read', N, 'if (!each.sure) read.set(each.path, content);', ''),
 ('asked after by name, one that can\'t be read is dropped', N, '      if (!isGone(content)) unread.push({ name: each.name, file: each.file, why: whyNot(content.error) });\n', ''),
 ('asked after by name, one that is gone is kept', N, '      if (!isGone(content)) unread.push({ name: each.name, file: each.file, why: whyNot(content.error) });', '      unread.push({ name: each.name, file: each.file, why: whyNot(content.error) });'),
 ('asked after by name with no answer, it is dropped', N, 'const content = answers[index] ?? UNANSWERED;', 'const content = answers[index] ?? { data: "" };'),
 ('asking by name has no time limit', N, 'const answers = await within(limitMs, async (signal) => await workspace.call("readFiles", { paths: asked.map((each) => each.path) }, signal))', 'const answers = await within(600_000, async (signal) => await workspace.call("readFiles", { paths: asked.map((each) => each.path) }, signal))'),
 ('asking by name that runs out of time is told as any failure', N, 'asked.map(() => ({ error: { message: late(error) ? tooLong : whyNot(error) } })));', 'asked.map(() => ({ error: { message: whyNot(error) } })));'),
 ('asking by name that fails drops the files', N, '.catch((error: unknown): FileContent[] => asked.map(() => ({ error: { message: late(error) ? tooLong : whyNot(error) } })));', '.catch((): FileContent[] => []);\n    void late; void tooLong;'),
 # what stands in its place
 ("what can't be read doesn't stand as a schedule", N, 'reads.push(kept !== undefined\n      ? { kind: "schedule", schedule: kept }', 'reads.push(false && kept !== undefined\n      ? { kind: "schedule", schedule: kept }'),
 ("a mistaken file Shore can't read gives its name up", N, ': { kind: "problem", file: each.file, name: each.name, ...unreadProblem(each) });', ': { kind: "none" } as never ?? { kind: "problem", file: each.file, name: each.name, ...unreadProblem(each) });'),
 ("a mistaken file Shore can't read is not said to be unreadable", N, 'case "unread": return made.folder === undefined ? `Shore can\'t read it (${made.why}).` :', 'case "unread": return made.folder === undefined ? "" :'),
 ('what couldn\'t be read is not handed on', N, 'return { ...settle(reads, known.holders), folders: bad, looked: read.size, files, unread };', 'return { ...settle(reads, known.holders), folders: bad, looked: read.size, files, unread: [] };'),
 ('a look counts no files', N, 'folders: bad, looked: read.size, files, unread };', 'folders: bad, looked: 0, files, unread };'),
 ('the workspace is named by its path', N, 'export const folderInWords = (folder: string, your = "your"): string => folder === "" ? `${your} workspace` : folder;', 'export const folderInWords = (folder: string, your = "your"): string => folder;'),
 ("a folder's line gives no reason", N, 'case "shut": return `Shore can\'t look in ${folderInWords(made.folder, her.your)}: ${made.why}.`;', 'case "shut": return `Shore can\'t look in ${folderInWords(made.folder, her.your)}.`;'),
 # the clock
 ('a schedule Shore can\'t read runs', L, 'if (each.is === "behind" || each.is === "running" || each.is === "stopped" || each.is === "unread") continue;', 'if (each.is === "behind" || each.is === "running" || each.is === "stopped") continue;'),
 ('the time of a schedule Shore can\'t read is passed over', U, '  if (kept.unread !== undefined) return { is: "unread", why: kept.unread.why, folder: kept.unread.folder };\n', '  if (kept.unread !== undefined) return { is: "paused" };\n'),
 ('the clock is not told what couldn\'t be read', L, 'unread: new Map(found.unread.map((each) => [each.name, each])),', 'unread: new Map(),'),
 ('a status doesn\'t say which folder', L, '{ unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } }', '{ unread: { why: unread.why } }'),
 ('a schedule as last read is not written down', L, '    state.last = Object.fromEntries(found.schedules.map((each) => [key(each.name), each]));\n', ''),
 ('what was written down is not read back', L, 'last: Object.fromEntries(last) };', 'last: {} };'),
 ('what was written down is read back without its check', L, '    check: typeof check === "string" ? check : undefined,', '    check: undefined,'),
 ('a folder problem is listed like a file', L, '({ file: each.folder, name: "", folder: true as const, problem: shutInWords(each),', '({ file: each.folder, name: "", problem: shutInWords(each),'),
 ('a folder Shore can\'t look in is not among the problems', L, 'problems: [...found.folders.map(shutInWords), ...found.problems.map(', 'problems: [...found.problems.map('),
 ('the end of a reply looks in a slow folder again', L, '    await this.#looked(settings, this.#state(), false).catch(', '    await this.#looked(settings, this.#state(), true).catch('),
 ('a message looks in a slow folder again', L, 'if (!await this.#load(settings, state, false)) return;', 'if (!await this.#load(settings, state, true)) return;'),
 ('the clock leaves a slow folder out too', L, 'async #load(settings: TriggerSettings, state: TriggerState, patient = true): Promise<boolean> {', 'async #load(settings: TriggerSettings, state: TriggerState, patient = false): Promise<boolean> {'),
 ('the slow folders are forgotten at once', L, '      this.#slow = new Map(found.folders.filter((each) => each.slow).map((each) => [each.folder, each.why]));\n', ''),
 ('every folder Shore can\'t look in counts as slow', L, 'this.#slow = new Map(found.folders.filter((each) => each.slow).map(', 'this.#slow = new Map(found.folders.map('),
 ('a look that fails outright stops the clock', L, '''    } catch (error) {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
      return false;
    }
    const marks''', '''    } catch (error) {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
      throw error;
    }
    const marks'''),
 # the record
 ('the record is not told which files couldn\'t be read', L, 'await this.#deps.seen?.(found.files, why, found.unread.map((each) => each.file), unseen);', 'await this.#deps.seen?.(found.files, why, [], unseen);'),
 ('a change in a file Shore couldn\'t read is put down to what is running', L, 'const unseen = (file: string): boolean => before.files.has(file) || before.folders.some((folder) => isIn(folder, file));', 'const unseen = (): boolean => false;'),
 ('every change is put down to nobody', L, 'const unseen = (file: string): boolean => before.files.has(file) || before.folders.some((folder) => isIn(folder, file));', 'const unseen = (): boolean => true;'),
 ('what couldn\'t be read is forgotten before the next look', L, '      this.#unreadBefore = { files: new Set(found.unread.map((each) => each.file)), folders: found.folders.map((each) => each.folder) };\n', ''),
 ('a file in a folder Shore couldn\'t look in is not counted as unseen', L, 'before.files.has(file) || before.folders.some((folder) => isIn(folder, file));', 'before.files.has(file);'),
 ('the record drops a file that couldn\'t be read', C, 'if (at !== undefined && blob !== undefined && !now.has(at)) now.set(at, blob);', ''),
 ('the record writes a file that couldn\'t be read as empty', C, ': [`M 100644 ${each.blob} ${quoted(path)}\\n`])]),', ': [`M 100644 inline ${quoted(path)}\\n`, data("")])]),'),
 ("the record names what is running for a file Shore couldn't read", C, '?? (changed.some((each) => more.unseen?.(each.path) === true) ? "after Shore could not read some of the schedule files" : undefined);', '?? undefined;'),
 ('the service passes on nothing of what couldn\'t be read', S, '{ found, unread, unseen }', '{ found }'),
 # status and telling
 ("a waiting schedule doesn't say its file can't be read", U, "return unread.folder === undefined ? `Shore can't read its file (${unread.why})` : `Shore can't look in ${folderInWords(unread.folder, your)} (${unread.why})`;", 'return `Shore can\'t look in ${folderInWords(unread.folder ?? "", your)} (${unread.why})`;'),
 ("a waiting schedule doesn't say its folder can't be looked in", U, "return unread.folder === undefined ? `Shore can't read its file (${unread.why})` : `Shore can't look in ${folderInWords(unread.folder, your)} (${unread.why})`;", "return `Shore can't read its file (${unread.why})`;"),
 ('a pause no longer comes before a file Shore can\'t read', U, '''  if (kept.unread !== undefined) return { is: "unread", why: kept.unread.why, folder: kept.unread.folder };
  if (schedule.wakes && kept.nextAt''', '''  if (schedule.wakes && kept.nextAt'''),
 ('a folder problem is listed with a file name before it', U, 'each.folder === true ? `- ${each.problem}` : `- ${each.file}: ${each.problem}`', '`- ${each.file}: ${each.problem}`'),
 ('she is not told of a file Shore can\'t read', U, '''    if (kept.unread !== undefined && kept.unread.folder === undefined) say(`u:${schedule.file}`''', '''    if (false) say(`u:${schedule.file}`'''),
 ('she is told of each file in a folder Shore can\'t look in', U, 'if (kept.unread !== undefined && kept.unread.folder === undefined) say(', 'if (kept.unread !== undefined) say('),
 ('she is told twice of a schedule just read that can\'t be read now', U, 'stands as it was last read and waits until Shore can read it.`, read !== undefined && each.is === "unread");', 'stands as it was last read and waits until Shore can read it.`);'),
 ('what she was told of a waiting schedule is forgotten', U, '      if (before !== undefined && !before.startsWith("paused")) next[key] = before;\n', ''),
 ('a pause told before is kept as told after it is lifted', U, 'if (before !== undefined && !before.startsWith("paused")) next[key] = before;', 'if (before !== undefined) next[key] = before;'),
 ('she is told of a folder as of a file with a mistake', U, '''    if (each.folder !== true) {
      say(`f:${each.file}`''', '''    if (true) {
      say(`f:${each.file}`'''),
 ('the folder\'s line names no schedule', U, 'const names = listing.schedules.filter(({ kept }) => kept.unread?.folder === each.file).map(({ schedule }) => schedule.name);', 'const names: string[] = [];'),
 ('the folder\'s line names every schedule', U, 'const names = listing.schedules.filter(({ kept }) => kept.unread?.folder === each.file).map(({ schedule }) => schedule.name);', 'const names = listing.schedules.map(({ schedule }) => schedule.name);'),
 ('one schedule in a folder is told as several', U, '''names.length === 0 ? "" : names.length === 1 ? ` Your schedule''', '''names.length === 0 ? "" : names.length === 0 ? ` Your schedule'''),
 ('many schedules in a folder are all named', U, ': names.length <= MOST_NAMED ?', ': names.length <= 1000 ?'),
 ('a few schedules in a folder are counted, not named', U, ': names.length <= MOST_NAMED ?', ': names.length <= 1 ?'),
 ('the folder\'s line is told every time', U, 'say(`d:${each.file}`, each.problem, `${each.problem}${waiting}`);', 'lines.push(`[${each.problem}${waiting}]`);'),
 # added after the first run
 ('a schedule Shore can\'t read can be run by hand', L, """      if (unread !== undefined) {
        firing = { cant: unreadInWords(unread), unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } };
        return;
      }
""", ''),
 ("a run by hand that can't start gives no reason", L, 'firing = { cant: unreadInWords(unread), unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } };', ''),
 ('a wake that couldn\'t start for an unread file is told as a schedule she no longer has', 'src/autonomy/runner.ts', ': firing.cant });', ': `you have no schedule "${wake.schedule ?? ""}" any more` });'),
 ('asking for a run by hand of an unread schedule is accepted', 'src/tools/wake_in_thread.ts', """  if (found.waiting !== undefined) throw new ToolIoError(`your schedule "${found.name}" can't be run while it is waiting: ${found.waiting}`);
""", ''),
 ('the lookup for a run by hand never says a schedule is waiting', 'src/tools/self_commands.ts', '...(kept.unread === undefined ? {} : { waiting: unreadInWords(kept.unread) }) };', '};'),
 ('the record takes what couldn\'t be read over what was read', C, 'for (const [path, blob] of read) now.set(path, blob);', 'for (const [path, blob] of read) if (!now.has(path)) now.set(path, blob);'),
 ('the record forgets a file it couldn\'t read', C, 'if (at !== undefined && blob !== undefined) now.set(at, blob);', ''),
 ('why an unread schedule waits names its file when a folder is the reason', U, 'return unread.folder === undefined ? `Shore can\'t read its file (${unread.why})`', 'return true ? `Shore can\'t read its file (${unread.why})`'),
]
only=sys.argv[1:]
if only: breaks=[each for each in breaks if each[0] in only]
caught=0; missed=[]; unapplied=[]
for each in breaks:
    what,path,old,new=each
    s=open(path).read()
    if s.count(old)!=1:
        unapplied.append(what); print('CANNOT APPLY', what, s.count(old), flush=True); continue
    shutil.copy(path, path+'.sound')
    open(path,'w').write(s.replace(old,new))
    fails=-1; broke=False
    try:
        r=subprocess.run(['bun','test',*T],capture_output=True,text=True,env={**os.environ,'SHORE_LOG_LEVEL':'error'},timeout=300)
        out=r.stdout+r.stderr
        m=re.search(r'(\d+) fail',out)
        fails=int(m.group(1)) if m else -1
        broke = fails<=0 and r.returncode!=0
    except subprocess.TimeoutExpired:
        broke=True
    finally:
        shutil.move(path+'.sound', path)
    if fails>0 or broke:
        caught+=1; print(f'noticed ({fails} fail): {what}', flush=True)
    else:
        missed.append(what); print(f'NOT NOTICED: {what}', flush=True)
print(f'{caught} of {len(breaks)-len(unapplied)} noticed, {len(unapplied)} could not be applied'); print('missed:', missed); print('unapplied:', unapplied)
