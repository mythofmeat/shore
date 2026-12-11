# Break the daemon side of the Wakes page one place at a time and see whether a test notices. Run inside the test build's daemon folder.
import subprocess, shutil, os, re, sys
T=['tests/wakes_page.test.ts','tests/asked_wakes_numbered.test.ts','tests/schedules_say_how_they_stand.test.ts','tests/wake_messages.test.ts','tests/schedule_changes_recorded.test.ts',
   'tests/schedules_shore_cant_read.test.ts','tests/schedule_wakes_apart.test.ts','tests/wakes_run_apart.test.ts','tests/change_record.test.ts','tests/schedules_from_files.test.ts','tests/outbox.test.ts','tests/dormancy.test.ts']
P='src/autonomy/wakes_page.ts'
C='src/commands/wakes.ts'
R='src/autonomy/runner.ts'
WL='src/autonomy/wake_log.ts'
TS='src/autonomy/trigger_service.ts'
TL='src/autonomy/trigger_loop.ts'
SS='src/autonomy/schedule_status.ts'
AL='src/autonomy/asked_list.ts'
AW='src/autonomy/asked_wakes.ts'
SV='src/autonomy/service.ts'
BL='src/autonomy/background_loop.ts'
W='src/autonomy/wake.ts'
IP='src/autonomy/in_process.ts'
O='src/autonomy/outbox.ts'
SF='src/autonomy/schedule_file.ts'
SC='src/autonomy/schedule_scan.ts'
WS='src/autonomy/wake_shape.ts'
breaks=[
 # the view: a status line and how a schedule is marked
 ('a time in a status is left as text', P, 'if (index % 2 === 1) return [{ at: piece }];', 'if (index % 2 === 1) return [{ text: piece }];'),
 ('an empty piece of a status is kept', P, 'return piece === "" ? [] : [{ text: piece }];', 'return [{ text: piece }];'),
 ('a running schedule is marked as on time', P, 'case "running": return "running";', 'case "running": return "next";'),
 ('a schedule whose check fails is not marked failing', P, 'return kept.checkFailing !== undefined || kept.wakeFailed !== undefined ? "failing" : "next";', 'return kept.wakeFailed !== undefined ? "failing" : "next";'),
 ('a schedule whose last wake failed is not marked failing', P, 'return kept.checkFailing !== undefined || kept.wakeFailed !== undefined ? "failing" : "next";', 'return kept.checkFailing !== undefined ? "failing" : "next";'),
 ('a paused schedule is marked waiting', P, 'case "paused": return "paused";', 'case "paused": return "waiting";'),
 ('a switched-off schedule is marked paused', P, 'case "off": return "off";', 'case "off": return "paused";'),
 ('a waiting schedule is marked as on time', P, 'case "behind": return "waiting";', 'case "behind": return "next";'),
 # why a schedule can't be run once
 ('a schedule that never wakes her can be run', P, '  if (!schedule.wakes) return `It never wakes ${her.you}, so there is no wake of it to run.`;\n', ''),
 ('run once is allowed while Shore is stopped', P, '  if (around.stopped) return "Shore is stopped.";\n', ''),
 ('run once is allowed while wakes are off', P, '  if (!around.wakesOn) return `${her.your} wakes are switched off.`;\n', ''),
 ('run once is allowed for a schedule Shore can\'t read', P, '  if (kept.unread !== undefined) return `${unreadInWords(kept.unread, her.your)}.`;\n', ''),
 ('run once ignores a thread that is away', P, 'if (state !== "open") return', 'if (false) return'),
 ('the refusal for a thread begins in lower case', P, '.replace(/^i/u, "I")}.`;', '}.`;'),
 ('run once ignores a used-up budget', P, 'return budget === undefined ? undefined : `The budget "${budget.name}" is used up.`;', 'return undefined;'),
 # a schedule as shown
 ('a schedule is shown with the home thread whatever its own', P, '...(schedule.wakes ? { thread: schedule.thread ?? around.home } : {}),', '...(schedule.wakes ? { thread: around.home } : {}),'),
 ('a schedule that never wakes her is given a thread', P, '...(schedule.wakes ? { thread: schedule.thread ?? around.home } : {}),', 'thread: schedule.thread ?? around.home,'),
 ('the status on the page is written to her', P, 'status: inParts((clock) => statusLine(schedule, kept, each, userWords(her, clock))),', 'status: inParts((clock) => statusLine(schedule, kept, each, { user: "you", clock })),'),
 ('what it does is written to her', P, 'does: inWords(schedule, around.home, her),', 'does: inWords(schedule, around.home),'),
 ('a pause with an end loses its end', P, '    ...(pause?.until === undefined ? {} : { paused_until: iso(pause.until) }),\n', ''),
 ('a paused schedule is not said to be paused', P, 'paused: pause !== undefined,', 'paused: false,'),
 ('why it can\'t be run is not sent', P, '    ...(refused === undefined ? {} : { cant_run: refused }),\n', ''),
 ('the user is not called you', P, 'return { user: "you", her, clock };', 'return { user: "the user", her, clock };'),
 ('a problem that speaks of her is left as told to her', P, 'problem: each.made === undefined ? each.problem : problemInWords(each.made, her)', 'problem: each.problem'),
 ('a folder Shore can\'t look in is not marked as a folder', P, 'folder: each.folder === true };', 'folder: false };'),
 # asked wakes, the running wake, past wakes
 ('an asked wake for a sealed thread shows what it is for', P, '  if (sealed) return { ...about, sealed: true };\n  return { ...about, sealed: false, thread: wake.thread, from: wake.from,', '  return { ...about, sealed, thread: wake.thread, from: wake.from,'),
 ('an asked wake of a schedule shows its text instead', P, '...(wake.schedule === undefined ? { text: wake.text } : { schedule: wake.schedule }) };', 'text: wake.text };'),
 ('an asked wake loses when it is due', P, '...(wake.at === undefined ? {} : { at: iso(wake.at) }) };', ' };'),
 ('what set a wake off loses its number', P, '    ...(setOff.asked === undefined ? {} : { asked: setOff.asked }),\n', ''),
 ('what set a wake off loses where it was asked', P, '    ...(setOff.asked_from === undefined ? {} : { asked_from: setOff.asked_from }),\n', ''),
 ('every wake is said to be run by hand', P, 'by_hand: setOff.by_hand === true,', 'by_hand: true,'),
 ('the running wake in a sealed thread is shown', P, '  if (sealed) return { ...about, sealed: true, set_off: NOTHING_SAID };\n', ''),
 ('the running wake is never said to be stopping', P, 'stopping: wake.stopping === true };', 'stopping: false };'),
 ('a past wake in a sealed thread is shown', P, '  if (sealed) return { ...about, sealed: true, tool_calls: 0, tools: [], sent: wake.sent.map(() => "") };\n', ''),
 ('a sealed past wake does not say how many messages it sent', P, 'sent: wake.sent.map(() => "") };', 'sent: [] };'),
 ('a past wake that kept its facts shows the log\'s old line instead', P, '...(wake.setOff === undefined ? { woken: wake.woken } : { set_off: setOffShown(wake.setOff) }),', 'woken: wake.woken,'),
 ('a past wake loses why it ended', P, '    ...(wake.why === undefined ? {} : { why: wake.why }),\n', ''),
 # the page as a whole
 ('a failing schedule raises no dot', P, 'attention: schedules.some((each) => each.state === "failing") || problems.length > 0 ||', 'attention: problems.length > 0 ||'),
 ('a file that can\'t run raises no dot', P, 'attention: schedules.some((each) => each.state === "failing") || problems.length > 0 ||', 'attention: schedules.some((each) => each.state === "failing") ||'),
 ('a record Shore can\'t write raises no dot', P, '|| facts.record?.failing !== undefined || facts.record?.touched?.rewritten === true,', '|| facts.record?.touched?.rewritten === true,'),
 ('a rewritten record raises no dot', P, '|| facts.record?.failing !== undefined || facts.record?.touched?.rewritten === true,', '|| facts.record?.failing !== undefined,'),
 ('a record that only moved forward raises the dot', P, 'facts.record?.touched?.rewritten === true,', 'facts.record?.touched !== undefined,'),
 ('the running wake is not shown', P, 'running: facts.running === undefined ? null : runningShown(facts.running, facts.sealed(facts.running.thread)),', 'running: null,'),
 ('the wakes left are not sent', P, 'wakes_left: facts.wakesLeft,', 'wakes_left: 0,'),
 ('dormant is never said', P, 'dormant: around.dormant,', 'dormant: false,'),
 ('stopped is never said', P, 'stopped: around.stopped,', 'stopped: false,'),
 ('wakes are always said to be on', P, 'wakes_on: around.wakesOn,', 'wakes_on: true,'),
 # the record of changes as shown
 ('an entry loses how it was found', P, '    ...(change.found === undefined ? {} : { found: change.found }),\n', ''),
 ('a gap in the record is not shown', P, '    ...(change.gap === undefined ? {} : { gap: change.gap }),\n', ''),
 ('a record Shore can\'t write is shown as sound', P, '      ...(state.failing === undefined ? {} : { failing: since(state.failing) }),\n', ''),
 ('a record something else touched is shown as sound', P, '      ...(state.touched === undefined ? {} : { touched: { at: iso(state.touched.at), was: state.touched.was, is: state.touched.is, rewritten: state.touched.rewritten } }),\n', ''),
 ('a remote that is behind is shown as caught up', P, '      ...(state.unpushed === undefined ? {} : { unpushed: since(state.unpushed) }),\n', ''),
 ('an entry gone from the record is never reported', P, 'seen_is_gone: seenIsGone,', 'seen_is_gone: false,'),
 # the operations
 ('a view that could not be made is answered with nothing', C, 'if (page === undefined) throw', 'if (false) throw'),
 ('the Changes tab is given one entry by default', C, 'args.count ?? CHANGES_SHOWN', 'args.count ?? 1'),
 ('the entry seen before is not passed on', C, 'args.seen ?? undefined', 'undefined'),
 ('a pause until something that is no time is accepted', C, '  if (until !== undefined && Number.isNaN(until)) throw invalidRequest(`"${args.until ?? ""}" is not a time`);\n', ''),
 ('a pause until a time gone by is accepted', C, '  if (until !== undefined && until <= ctx.now()) throw invalidRequest("A pause ends at a time still to come");\n', ''),
 ('a pause until this very moment is accepted', C, 'until <= ctx.now()', 'until < ctx.now()'),
 ('pausing a schedule she doesn\'t have is not refused as not found', C, 'if (made === undefined) throw notFound(`${ctx.character} has no schedule "${args.name}"`);', 'if (made === undefined) throw invalidRequest("no");'),
 ('the answer to a pause loses its end', C, '...(made.until === undefined ? {} : { until: new Date(made.until).toISOString() }) };', ' };'),
 ('resuming a schedule that isn\'t paused answers as done', C, 'if (!await ctx.triggers.resume(ctx.character, args.name)) throw notFound(`"${args.name}" is not paused`);', 'await ctx.triggers.resume(ctx.character, args.name);'),
 ('a run that was refused answers as started', C, '  if ("refused" in made) throw invalidRequest(made.refused);\n', ''),
 ('calling off a wake that isn\'t waiting answers as done', C, 'if (!ctx.triggers.callOff(ctx.character, args.number)) throw notFound(`${ctx.character} has no wake ${String(args.number)} waiting`);', 'ctx.triggers.callOff(ctx.character, args.number);'),
 ('stopping when no wake runs answers as done', C, 'if (!ctx.triggers.stopWake(ctx.character)) throw notFound(`No wake of ${ctx.character}\'s is running`);', 'ctx.triggers.stopWake(ctx.character);'),
 # the runner: run by hand, call off, stop
 ('any wake counts as started by the user', R, 'return firings.length > 0 && firings.every((firing) => firing.byHand === true && firing.file !== undefined);', 'return firings.length > 0;'),
 ('a run by hand counts toward going dormant', R, 'if (!startedByUser(running.firings)) this.#dormancy.wakeStarted();', 'this.#dormancy.wakeStarted();'),
 ('a wake that nothing set off counts as the user\'s', R, 'return firings.length > 0 && firings.every(', 'return firings.every('),
 ('a wake started by hand with no schedule counts as the user\'s', R, 'firing.byHand === true && firing.file !== undefined);', 'firing.byHand === true);'),
 ('an asked wake with no schedule is listed among the schedules that set it off', R, 'schedules: firings.filter((firing) => firing.file !== undefined).map((firing) => firing.name),', 'schedules: firings.map((firing) => firing.name),'),
 ('what set a wake off is kept without its number', R, '    ...(asked?.asked === undefined ? {} : { asked: asked.asked }),\n', ''),
 ('what set a wake off is kept without where it was asked', R, '    ...(asked?.from === undefined ? {} : { asked_from: asked.from }),\n', ''),
 ('a run by hand is not kept as one', R, '    ...(firings.some((firing) => firing.byHand === true) ? { by_hand: true } : {}),\n', ''),
 ('the user\'s call-off leaves the wake waiting', R, '    this.#asked.set(this.#asked.list().filter((each) => each !== wake));\n', ''),
 ('she is not told of the user\'s call-off', R, '    this.#asked.tell({ about: "called off", wake });\n', ''),
 ('the user\'s call-off is not written in the wake log', R, '    this.note("wake", `Wake ${String(number)} called off by the user`, this.#now());\n', ''),
 ('the user\'s call-off is not entered in the record', R, '    this.#events?.calledOff?.(wake, "the user");\n', ''),
 ('the user\'s call-off is entered as hers', R, 'this.#events?.calledOff?.(wake, "the user");', 'this.#events?.calledOff?.(wake, "her");'),
 ('her own call-off is entered as the user\'s', R, 'this.#events?.calledOff?.(made.wake, "her");', 'this.#events?.calledOff?.(made.wake, "the user");'),
 ('a stop does not mark the wake as stopping', R, '    running.stopping = true;\n', ''),
 ('a stop does not cut the wake off', R, '    this.#stop.abort(new Error("stopped by the user"));\n', ''),
 ('a stop with no wake running says it stopped one', R, 'if (running === undefined || this.#stop === undefined) return false;', 'if (running === undefined || this.#stop === undefined) return true;'),
 ('a run by hand waits while she is dormant', R, '(firing.seal === true || (firing.byHand === true && firing.file !== undefined) || !resting)', '(firing.seal === true || !resting)'),
 ('she is not told that the user stopped a wake', R, 'if (result?.stopped === true) {', 'if (false) {'),
 ('the stop is told without its schedule', R, '...(set.schedules[0] === undefined ? {} : { schedule: set.schedules[0] }), ', ''),
 ('the stop is told without its number', R, ', ...(set.asked === undefined ? {} : { asked: set.asked }) });', ' });'),
 ('the stop is told with no length', R, 'ranMs: stoppedAt - running.startedAt,', 'ranMs: 0,'),
 ('the log\'s first line keeps nothing of what set the wake off', R, ', undefined, setOffBy(running.thread, running.firings));', ');'),
 ('a schedule is not told when its wake started', R, 'modelCallFailure(result), running.startedAt);', 'modelCallFailure(result));'),
 ('the stop is not handed to a schedule\'s wake', R, '{ thread, fired: kept, limitMs, interrupted: () => false, stop: this.#stop?.signal }', '{ thread, fired: kept, limitMs, interrupted: () => false }'),
 ('the stop is not handed to an asked wake', R, '{ thread, fired: [firing], limitMs, interrupted: () => false, stop: this.#stop?.signal }', '{ thread, fired: [firing], limitMs, interrupted: () => false }'),
 # the wake log: what set a wake off, and the list of past wakes
 ('what set a wake off is not written to the log', WL, '    ...(event.set_off === undefined || event.set_off === null ? {} : { set_off: event.set_off }),\n', ''),
 ('what set a wake off is not read from the log', WL, 'return { timestamp, kind: kind as WakeEventKind, detail, ...(setOff === undefined ? {} : { set_off: setOff }) };', 'return { timestamp, kind: kind as WakeEventKind, detail };'),
 ('set-off facts with no thread are read', WL, 'if (typeof thread !== "string" || !Array.isArray(schedules)) return undefined;', 'if (!Array.isArray(schedules)) return undefined;'),
 ('set-off facts with no list of schedules are read', WL, 'if (typeof thread !== "string" || !Array.isArray(schedules)) return undefined;', 'if (typeof thread !== "string") return undefined;'),
 ('schedule names that are no text are kept', WL, 'schedules: schedules.filter((name) => typeof name === "string"),', 'schedules,'),
 ('the number of an asked wake is not read back', WL, '    ...(typeof asked === "number" ? { asked } : {}),\n', ''),
 ('where a wake was asked is not read back', WL, '    ...(typeof from === "string" ? { asked_from: from } : {}),\n', ''),
 ('a run by hand is not read back', WL, '    ...(byHand === true ? { by_hand: true } : {}),\n', ''),
 ('a line not yet saved drops what set the wake off', WL, '...(setOff === undefined ? {} : { set_off: setOff }) }, key };', ' }, key };'),
 ('past wakes are listed oldest first', WL, '.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))', '.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))'),
 ('the list of past wakes ignores its limit', WL, '.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, limit);', '.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));'),
 ('lines not yet saved are left out of the list', WL, 'wakesIn([...stored, ...this.#pending])', 'wakesIn([...stored])'),
 ('saved lines are left out of the list', WL, 'wakesIn([...stored, ...this.#pending])', 'wakesIn([...this.#pending])'),
 ('a failed call is not an ending', WL, '  if (failed !== undefined) return { ended: "failed", why: failed.detail.replace(CALL_FAILED, "") };\n', ''),
 ('a failure keeps the log\'s own opening words', WL, 'why: failed.detail.replace(CALL_FAILED, "") };', 'why: failed.detail };'),
 ('a budget hold is not an ending', WL, '  if (held !== undefined) return { ended: "budget", why: held.detail.replace(BUDGET_PAUSED, "") };\n', ''),
 ('a budget hold keeps the log\'s own opening words', WL, 'why: held.detail.replace(BUDGET_PAUSED, "") };', 'why: held.detail };'),
 ('a limit is not an ending', WL, '  if (limit !== undefined) return { ended: "limit", why: limit.detail };\n', ''),
 ('a stop by the user is told as finished', WL, '  if (said("wake", `Wake in "${thread}" stopped by `) !== undefined) return { ended: "stopped" };\n', ''),
 ('a stop for the user\'s message is told as finished', WL, '  if (said("wake", `Wake in "${thread}" stopped for `) !== undefined) return { ended: "interrupted" };\n', ''),
 ('a wake stopped because its thread changed is told as finished', WL, 'return changed === undefined ? { ended: "finished" } : { ended: "failed", why: changed.detail };', 'return { ended: "finished" };'),
 ('a thread with a space in its name is cut at the first space', WL, 'const cut = key.lastIndexOf(" ");', 'const cut = key.indexOf(" ");'),
 ('any tool line counts as a call', WL, 'events.filter((event) => event.kind === "tool_use" && event.detail.startsWith(TOOL_LINE))', 'events.filter((event) => event.kind === "tool_use")'),
 ('a tool is shown with what it printed', WL, '.map((event) => event.detail.slice(TOOL_LINE.length).split(TOOL_RESULT)[0] ?? "");', '.map((event) => event.detail.slice(TOOL_LINE.length));'),
 ('every tool is listed, however many', WL, 'tools: tools.slice(0, TOOLS_SHOWN),', 'tools,'),
 ('the count of calls stops at the tools listed', WL, 'toolCalls: tools.length,', 'toolCalls: Math.min(tools.length, TOOLS_SHOWN),'),
 ('a sent message keeps the log\'s own opening words', WL, 'event.detail.startsWith(SENT_LINE) ? event.detail.slice(SENT_LINE.length) : ""', 'event.detail'),
 ('a wake is said to have started at its last line', WL, 'startedAt: first.timestamp,', 'startedAt: last.timestamp,'),
 ('a wake is said to have ended at its first line', WL, 'endedAt: last.timestamp,', 'endedAt: first.timestamp,'),
 ('what set a wake off is not taken from its first line', WL, 'setOff: began?.set_off ?? undefined,', 'setOff: undefined,'),
 ('the first line\'s words are not kept', WL, 'woken: began?.detail ?? "",', 'woken: "",'),
 ('a first line saved without its key is not joined to its wake', WL, '    if (own.length === 0 && began !== undefined && event.kind !== "tick_fired") own.push(began);\n', ''),
 ('a first line saved without its key is given to the next wake too', WL, '    began = undefined;\n    own.push(event);', '    own.push(event);'),
 ('any line saved without a key is taken as a first line', WL, 'if (event.kind === "tick_fired") began = event;', 'began = event;'),
 ('a wake with its own first line is given another', WL, '&& event.kind !== "tick_fired") own.push(began);', ') own.push(began);'),
 ('a first line that belongs to another wake is taken', WL, 'return row.key === null ? row : undefined;', 'return row;'),
 # the service
 ('the page names the folders as her own to her', TS, 'foldersInWords(this.#deps.config(character).app.triggers.folders, `${character}\'s`)', 'foldersInWords(this.#deps.config(character).app.triggers.folders)'),
 ('the wakes left can go below none', TS, 'Math.max(status.max_idle_wakes - status.wakes_without_user, 0)', 'status.max_idle_wakes - status.wakes_without_user'),
 ('the wakes left don\'t count the wakes she has had', TS, 'Math.max(status.max_idle_wakes - status.wakes_without_user, 0)', 'status.max_idle_wakes'),
 ('an entry seen before is never said to be gone', TS, 'seen !== undefined && !await record.has(seen)', 'false'),
 ('with no entry seen before, one is said to be gone', TS, 'seen !== undefined && !await record.has(seen)', '!await record.has(seen ?? "")'),
 ('run once goes ahead though it is refused', TS, '    if (refused !== undefined) return { refused };\n', ''),
 ('a run from the page is not marked as by hand', TS, 'this.#deps.autonomy.wakeFor(character, { ...firing, byHand: true });', 'this.#deps.autonomy.wakeFor(character, firing);'),
 ('run once finds a name only in the same case', TS, 'schedule.name.toLowerCase() === name.toLowerCase()', 'schedule.name === name'),
 ('the user\'s call-off of a wake that isn\'t there says it was called off', SV, 'return this.#entries.get(character)?.runner.callOffForUser(number) !== undefined;', 'this.#entries.get(character)?.runner.callOffForUser(number); return true;'),
 # the loop: when a schedule last woke her, and its record when first shown
 ('last woke is only the schedule\'s own time', TL, '...(trigger.wakes && lastWoke(known) !== undefined ? { lastWokeAt: lastWoke(known) } : {}),', '...(trigger.wakes && known.lastFiredAt !== undefined ? { lastWokeAt: known.lastFiredAt } : {}),'),
 ('last woke is the earlier of the two times', TL, 'return Math.max(known.lastFiredAt, known.wokeAt);', 'return Math.min(known.lastFiredAt, known.wokeAt);'),
 ('when a wake started is forgotten over a restart', TL, '    ...(typeof wokeAt === "number" ? { wokeAt } : {}),\n', ''),
 ('when a wake started is not kept with its schedule', TL, 'const sound = startedAt === undefined ? rest : { ...rest, wokeAt: startedAt };', 'const sound = rest;'),
 ('a schedule first shown in the list gets no record', TL, 'if (loaded && settings.enabled) await this.#firstShown(state);', 'if (false) await this.#firstShown(state);'),
 ('a schedule shown while wakes are off gets its time then', TL, 'if (loaded && settings.enabled) await this.#firstShown(state);', 'if (loaded) await this.#firstShown(state);'),
 ('the record made when a schedule is first shown is not saved', TL, 'for (const trigger of fresh) shown.records[key(trigger.name)] = state.records[key(trigger.name)] ??= { since: now, fired: 0 };\n      this.#save(state);', 'for (const trigger of fresh) shown.records[key(trigger.name)] = state.records[key(trigger.name)] ??= { since: now, fired: 0 };'),
 ('a file Shore can\'t read loses its folder in the refusal', TL, 'unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } };', 'unread: { why: unread.why } };'),
 ('a check with no bash tool is not kept as a sentence of her', TL, 'parsed.unusable.push({ file: each.file, name: each.name, problem, made: { of: "no bash" } });', 'parsed.unusable.push({ file: each.file, name: each.name, problem });'),
 ('a folder Shore can\'t look in is not kept as a sentence of her', TL, 'problem: shutInWords(each), made: { of: "shut" as const, folder: each.folder, why: each.why } }))', 'problem: shutInWords(each) }))'),
 # one sentence for both readers
 ('the off status speaks to her on the page', SS, 'with all ${her.your} wakes', 'with all your wakes'),
 ('the dormant status speaks to her on the page', SS, 'while ${her.youAre} dormant', 'while you are dormant'),
 ('the thread status speaks to her on the page', SS, 'away(each.thread, each.state, "its", her.youHave)', 'away(each.thread, each.state, "its")'),
 ('the unread status speaks to her on the page', SS, 'unreadInWords(each, her.your)', 'unreadInWords(each)'),
 ('"hasn\'t woken" speaks to her on the page', SS, 'hasn\'t woken ${her.you} yet', 'hasn\'t woken you yet'),
 ('"last woke" speaks to her on the page', SS, 'last woke ${her.you} ${words.clock(kept.lastWokeAt)}', 'last woke you ${words.clock(kept.lastWokeAt)}'),
 ('a stopped asked wake is told as a schedule\'s', SS, 'const which = each.asked !== undefined ? `wake ${each.asked}, which you asked for,` : each.schedule !== undefined ?', 'const which = each.schedule !== undefined ?'),
 ('a stopped schedule\'s wake is told by its thread', SS, ': each.schedule !== undefined ? `the wake of "${each.schedule}"` : `your wake in "${each.thread}"`;', ': `your wake in "${each.thread}"`;'),
 ('she is not told a stopped wake isn\'t picked up again', SS, 'What it had sent was delivered, and it isn\'t picked up again.]', 'What it had sent was delivered.]'),
 ('she is told of a call-off without what the wake was for', SS, '`, which was to start ${words.clock(each.wake.at)}`}. It was: ${askedFor(each.wake)}]', '`, which was to start ${words.clock(each.wake.at)}`}.]'),
 ('she is told of a call-off without when it was to start', SS, '${each.wake.at === undefined ? "" : `, which was to start ${words.clock(each.wake.at)}`}. It was:', '. It was:'),
 ('of her, "you" stays you', AL, ': { you: name, your:', ': { you: "you", your:'),
 ('of her, "your" stays your', AL, 'your: `${name}\'s`,', 'your: "your",'),
 ('of her, "you are" stays', AL, 'youAre: `${name} is`,', 'youAre: "you are",'),
 ('of her, "you have" stays', AL, 'youHave: `${name} has`,', 'youHave: "you have",'),
 ('of her, "you don\'t" stays', AL, 'youDont: `${name} doesn\'t` };', 'youDont: "you don\'t" };'),
 ('a schedule that never wakes her says so to her on the page', SF, ': `never wakes ${you}`,', ': "never wakes you",'),
 ('a check with no bash tool speaks to her on the page', SC, 'because ${her.youDont} have the bash tool.', 'because you don\'t have the bash tool.'),
 ('a folder Shore can\'t look in is named as hers to her', SC, 'case "shut": return `Shore can\'t look in ${folderInWords(made.folder, her.your)}: ${made.why}.`;', 'case "shut": return `Shore can\'t look in ${folderInWords(made.folder)}: ${made.why}.`;'),
 ('a file in a folder Shore can\'t look in names the folder as hers to her', SC, '`Shore can\'t look in ${folderInWords(made.folder, her.your)} (${made.why}).`', '`Shore can\'t look in ${folderInWords(made.folder)} (${made.why}).`'),
 ('a mistaken file loses what its sentence is made of', SC, '...(claim.read.made === undefined ? {} : { made: claim.read.made }) });', ' });'),
 ('a file Shore can\'t read loses its folder', SC, 'const made: Speaks = { of: "unread", why: each.why, ...(each.folder === undefined ? {} : { folder: each.folder }) };', 'const made: Speaks = { of: "unread", why: each.why };'),
 # what she is told is kept over a restart
 ('a stop she is yet to be told of is lost over a restart', AW, 'if (about === "stopped") {', 'if (about === "never") {'),
 ('a stop kept over a restart loses its schedule', AW, '...(typeof schedule === "string" ? { schedule } : {}), ', ''),
 ('a stop kept over a restart loses its number', AW, ', ...(typeof asked === "number" ? { asked } : {}) };', ' };'),
 ('a stop with no thread is kept over a restart', AW, 'if (typeof at !== "number" || typeof ranMs !== "number" || typeof thread !== "string") return undefined;', 'if (typeof at !== "number" || typeof ranMs !== "number") return undefined;'),
 ('a call-off she is yet to be told of is lost over a restart', AW, '  if (about === "called off") return { about, wake };\n', ''),
 # the stop inside the wake
 ('a stop does not keep the next round from starting', BL, '      if (deps.stop?.aborted === true) {\n        result.stoppedAt = "user";\n        throw new ToolLoopStop();\n      }\n', ''),
 ('a stop before a round is not told as the user\'s', BL, '      if (deps.stop?.aborted === true) {\n        result.stoppedAt = "user";', '      if (deps.stop?.aborted === true) {'),
 ('a stop does not cut the call in flight', BL, 'deps.stop === undefined ? abort.signal : AbortSignal.any([abort.signal, deps.stop])', 'abort.signal'),
 ('a call the stop cut off is told as a failure', BL, '    if (deps.stop?.aborted === true) result.stoppedAt = "user";\n', ''),
 ('a stopped wake leaves no note of its own in its thread', W, '    case "user":\n      return texts.render("stopped_user", { user: userName });\n', ''),
 ('a call the stop cut off is noted as failed', W, '&& loop.stoppedAt !== "user") noteFailure(', ') noteFailure('),
 ('the stop is not handed to the wake\'s loop', W, '      ...(deps.stop === undefined ? {} : { stop: deps.stop }),\n', ''),
 ('the log says a stopped wake reached its limit', W, '          : ending.why === "user" ? `Wake in "${thread}" stopped by ${userName}`\n', ''),
 ('a stop is logged as a limit', W, 'note(ending.why === "interrupted" || ending.why === "user" ? "wake" : "timeout",', 'note(ending.why === "interrupted" ? "wake" : "timeout",'),
 ('a stopped wake is not reported as stopped', W, '    stoppedByUser = stopped === "user";\n', ''),
 ('every wake is reported as stopped', W, '...(stoppedByUser ? { stopped: true as const } : {}) };', 'stopped: true as const };'),
 ('the stop is not handed from the runner to the wake', IP, '        stop: wake.stop,\n', ''),
 # the log's line for a sent message
 ('a message cut short is not marked', O, 'return letters.length > PREVIEW_CHARS ? `${letters.slice(0, PREVIEW_CHARS).join("")}…` : text;', 'return letters.slice(0, PREVIEW_CHARS).join("");'),
 ('a message of exactly eighty characters is marked as cut', O, 'letters.length > PREVIEW_CHARS', 'letters.length >= PREVIEW_CHARS'),
 ('the log keeps eighty-one characters', O, 'const PREVIEW_CHARS = 80;', 'const PREVIEW_CHARS = 81;'),
 # the wake is told it was run by hand
 ('a wake run by hand is not told so', WS, 'printed: firing.printed, by_hand: firing.byHand === true ? "yes" : undefined });', 'printed: firing.printed });'),
 ('a message above which a run by hand is named does not say so', WS, 'asked_from: firing.from, by_hand: firing.byHand === true ? "yes" : undefined });', 'asked_from: firing.from });'),
]
if sys.argv[1:2]==['--check']:
    bad=[(what, open(path).read().count(old)) for what,path,old,new in breaks if open(path).read().count(old)!=1]
    names=[each[0] for each in breaks]
    print(len(breaks), 'breaks;', len(set(names)), 'names;', 'cannot apply:', bad); sys.exit(0)
only=set(sys.argv[1:])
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
        r=subprocess.run(['nice','-n','10','bun','test',*T],capture_output=True,text=True,env=os.environ,timeout=300)
        out=r.stdout+r.stderr
        m=re.search(r'(\d+) fail',out)
        fails=int(m.group(1)) if m else -1
        broke = 'error:' in out and fails<=0
    except subprocess.TimeoutExpired:
        broke=True
    finally:
        shutil.move(path+'.sound', path)
    if fails>0 or broke:
        caught+=1; print(f'noticed ({fails} fail): {what}', flush=True)
    else:
        missed.append(what); print(f'NOT NOTICED: {what}', flush=True)
print(f'{caught} of {len(breaks)-len(unapplied)} noticed, {len(unapplied)} could not be applied'); print('missed:', missed); print('unapplied:', unapplied)
