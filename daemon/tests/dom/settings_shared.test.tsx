import { describe, expect, jest, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, renderHook, type } from "./dom.ts";

const app = useApp();

async function shared() { return await import("../../src/browser/settings/shared.tsx"); }

describe("loading a settings page's data", () => {
  test("runs the action once connected, again on refresh or when its inputs change, and not when switched off", async () => {
    const { useOperation } = await shared();
    let calls = 0;
    app.answer((request) => { if (request["name"] !== "list_characters") return undefined; calls += 1; return { characters: [{ name: `c${String(calls)}` }] }; });
    const snapshot = app.state().workspace.getSnapshot();
    const hook = await renderHook(({ enabled, extra }: { enabled: boolean; extra: number }) => useOperation(snapshot, "list_characters", {}, [extra], enabled), { enabled: true, extra: 0 });
    await acting(() => Bun.sleep(5));
    expect(hook.current()).toMatchObject({ data: { characters: [{ name: "c1" }] }, error: "", loading: false });
    await acting(async () => { hook.current().refresh(); await Bun.sleep(5); });
    expect(hook.current().data).toEqual({ characters: [{ name: "c2" }] });
    await hook.rerender({ enabled: true, extra: 1 });
    await acting(() => Bun.sleep(5));
    expect(calls).toBe(3);
    await hook.rerender({ enabled: false, extra: 2 });
    await acting(() => Bun.sleep(5));
    expect(calls, "switched off").toBe(3);
    await acting(async () => { await hook.current().reload(); });
    expect([calls, hook.current().data]).toEqual([4, { characters: [{ name: "c4" }] }]);
    await hook.unmount();
  });

  test("waits for the connection, shows loading meanwhile, reports a failure, and drops an answer that comes after it is gone", async () => {
    const { useOperation } = await shared();
    const snapshot = app.state().workspace.getSnapshot();
    const offline = await renderHook(() => useOperation({ ...snapshot, status: "reconnecting" }, "list_characters", {}, []), undefined);
    await acting(() => Bun.sleep(5));
    expect(offline.current()).toMatchObject({ data: undefined, loading: false });
    await offline.unmount();

    app.answer((request) => request["name"] === "list_characters" ? HOLD : undefined);
    const waiting = await renderHook(() => useOperation(snapshot, "list_characters", {}, []), undefined);
    expect(waiting.current().loading).toBe(true);
    await waiting.unmount();
    app.answer((request) => { if (request["name"] === "list_characters") throw new Error("no characters for you"); return undefined; });
    const failing = await renderHook(() => useOperation(snapshot, "list_characters", {}, []), undefined);
    await acting(() => Bun.sleep(5));
    expect(failing.current()).toMatchObject({ error: "no characters for you", loading: false });
    app.answer((request) => request["name"] === "list_characters" ? { characters: [] } : undefined);
    await acting(async () => { failing.current().refresh(); await Bun.sleep(5); });
    expect(failing.current().error, "a successful refresh clears the error").toBe("");
    app.answer((request) => { if (request["name"] === "list_characters") throw new Error("no characters again"); return undefined; });
    await acting(async () => { failing.current().refresh(); await Bun.sleep(5); });
    expect(failing.current().error).toBe("no characters again");
    app.answer((request) => request["name"] === "list_characters" ? { characters: [] } : undefined);
    await acting(async () => { await failing.current().reload(); });
    expect(failing.current().error, "a successful reload clears the error").toBe("");
    await failing.unmount();

    app.answer(() => HOLD);
    const before = app.socket().sent.length;
    const leaving = await renderHook(() => useOperation(snapshot, "list_characters", {}, []), undefined);
    const rid = app.sent(before).find((request) => request["name"] === "list_characters")?.["rid"];
    const renders = leaving.renders();
    await leaving.unmount();
    app.socket().receive({ type: "command_output", rid, name: "list_characters", data: { characters: [] } });
    app.socket().receive({ type: "request_finished", rid, outcome: "completed" });
    await acting(() => Bun.sleep(5));
    expect(leaving.renders()).toBe(renders);
  });

  test("an older answer that arrives after a newer request was made is dropped", async () => {
    const { useOperation } = await shared();
    const snapshot = app.state().workspace.getSnapshot();
    app.answer((request) => request["name"] === "list_characters" ? HOLD : undefined);
    const before = app.socket().sent.length;
    const hook = await renderHook(({ extra }: { extra: number }) => useOperation(snapshot, "list_characters", {}, [extra]), { extra: 0 });
    await hook.rerender({ extra: 1 });
    const [older, newer] = app.sent(before).filter((request) => request["name"] === "list_characters").map((request) => request["rid"]);
    const reply = (rid: unknown, name: string) => {
      app.socket().receive({ type: "command_output", rid, name: "list_characters", data: { characters: [{ name }] } });
      app.socket().receive({ type: "request_finished", rid, outcome: "completed" });
    };
    await acting(async () => { reply(newer, "newer"); await Bun.sleep(5); });
    await acting(async () => { reply(older, "older"); await Bun.sleep(5); });
    expect(hook.current().data).toEqual({ characters: [{ name: "newer" }] });
    await hook.unmount();
  });

  test("an action says what it did, or why it failed, and is busy meanwhile", async () => {
    const { useAction } = await shared();
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    app.restores.push(() => { shown.mockRestore(); });
    const hook = await renderHook(() => useAction(), undefined);
    let release: (text: string | undefined) => void = () => {};
    let outcome: Promise<boolean> = Promise.resolve(false);
    await acting(() => { outcome = hook.current().run(async () => await new Promise<string | undefined>((resolve) => { release = resolve; })); });
    expect(hook.current().busy).toBe(true);
    await acting(async () => { release("Done"); await outcome; });
    expect([hook.current().busy, await outcome]).toEqual([false, true]);
    await acting(async () => { expect(await hook.current().run(async () => { await Promise.resolve(); return undefined; })).toBe(true); });
    await acting(async () => { expect(await hook.current().run(async () => { await Promise.resolve(); throw new Error("nope"); })).toBe(false); });
    expect(shown.mock.calls).toEqual([["Done"], ["nope", "error"]]);
    expect(hook.current().busy).toBe(false);
  });
});

describe("small settings pieces", () => {
  test("ask for a character, show loading, errors or the content, and lay out sections and rows", async () => {
    const { Loading, NeedsCharacter } = await shared();
    const { SettingRow, SettingsSection } = await import("../../src/browser/settings/layout.tsx");
    const { chromeOf } = await import("../../src/browser/chrome.ts");
    const nobody = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), characters: [] };
    const view = await mount(<>
      <NeedsCharacter state={nobody} />
      <Loading error="" ready={false}><p>content</p></Loading>
      <Loading error="broken" ready><p>content</p></Loading>
      <Loading error="" ready><p id="content">content</p></Loading>
      <SettingsSection title="Title" description="About it" actions={<button type="button">Act</button>}><p>inside</p></SettingsSection>
      <SettingsSection title="Bare"><SettingRow label="Plain" /><SettingRow label="Linked" htmlFor="field" description="Help"><input id="field" /></SettingRow></SettingsSection>
    </>);
    expect(view.host.querySelector(".settings-description")?.textContent).toBe("No characters yet.");
    expect(view.host.querySelector(".settings-empty [role=status]") !== null).toBe(true);
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("broken");
    expect(view.host.querySelector("#content")?.textContent).toBe("content");
    const [titled, bare] = [...view.host.querySelectorAll(".settings-section")];
    expect([titled?.querySelector("h2")?.textContent, titled?.querySelector(".settings-description")?.textContent, titled?.querySelector(".settings-section-head button")?.textContent]).toEqual(["Title", "About it", "Act"]);
    expect([bare?.querySelector(".settings-description") === null, bare?.querySelectorAll(".setting-row").length]).toEqual([true, 2]);
    const [plain, linked] = [...(bare?.querySelectorAll(".setting-row") ?? [])];
    expect([plain?.querySelector("div.setting-label")?.textContent, plain?.querySelector(".setting-control") === null, plain?.querySelector(".setting-description") === null]).toEqual(["Plain", true, true]);
    expect([linked?.querySelector("label")?.htmlFor, linked?.querySelector(".setting-description")?.textContent, linked?.querySelector(".setting-control input")?.id]).toEqual(["field", "Help", "field"]);
  });

  test("format numbers, costs and times, with a dash for nothing", async () => {
    const { formatCost, formatNumber, formatTime } = await shared();
    expect([formatNumber(null), formatNumber(undefined), formatNumber(1234)]).toEqual(["—", "—", (1234).toLocaleString()]);
    expect([formatCost(12.3456), formatCost(0.123456)]).toEqual([(12.3456).toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }), (0.123456).toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 })]);
    expect([formatCost(1), formatCost(1.2345)]).toEqual([1, 1.2345].map((value) => value.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })));
    expect([formatTime(null), formatTime(undefined), formatTime("whenever")]).toEqual(["—", "—", "whenever"]);
    expect(formatTime("2026-11-10T05:00:00Z")).toBe(new Date("2026-11-10T05:00:00Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
  });

  test("download text as a file through a link it lets go of afterwards", async () => {
    const { downloadText } = await shared();
    const made = spyOn(URL, "createObjectURL").mockReturnValue("blob:made");
    const revoked = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clicked: [string, string][] = [];
    const clicks = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push([this.href, this.download]); });
    app.restores.push(() => { made.mockRestore(); revoked.mockRestore(); clicks.mockRestore(); });
    jest.useFakeTimers();
    app.restores.push(() => { jest.useRealTimers(); });
    downloadText("notes.json", "{}", "application/json");
    const blob = made.mock.calls[0]?.[0] as Blob;
    expect([blob.type, await blob.text(), clicked]).toEqual(["application/json", "{}", [["blob:made", "notes.json"]]]);
    downloadText("notes.txt", "x");
    expect((made.mock.calls[1]?.[0] as Blob | undefined)?.type).toBe("text/plain");
    jest.advanceTimersByTime(999);
    const early = revoked.mock.calls.length;
    jest.advanceTimersByTime(1);
    expect([early, revoked.mock.calls]).toEqual([0, [["blob:made"], ["blob:made"]]]);
  });
});

describe("a value tree", () => {
  test("reads plain values in words, lists inline or as a list, and groups by labelled keys up to a depth, which lists count towards too", async () => {
    const { Tree } = await import("../../src/browser/settings/tree.tsx");
    const when = "2026-11-10T05:00:00Z";
    const view = await mount(<Tree value={{ nothing: null, missing: undefined, empty: "", path: "/a/b", plain: "x", stamp: when, odd: "2026-99-99T99:99", count: 1234, yes: true, no: false, none: [], words: ["a", 2, null], rows: [{ a: 1 }, [2]], hollow: {} }} />);
    const rows = [...view.host.querySelectorAll(":scope > dl > .kv-row")].map((row) => {
      const first = row.querySelector(":scope > dd")?.firstElementChild;
      return [row.querySelector("dt")?.textContent, row.querySelector(":scope > dd")?.textContent, first?.tagName === "SPAN" ? first.className : first?.tagName];
    });
    expect(rows).toEqual([
      ["Nothing", "—", ""], ["Missing", "—", ""], ["Empty", "(empty)", ""], ["Path", "/a/b", "mono"], ["Plain", "x", ""],
      ["Stamp", new Date(when).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }), ""], ["Odd", "2026-99-99T99:99", ""],
      ["Count", (1234).toLocaleString(), ""], ["Yes", "Yes", ""], ["No", "No", ""], ["None", "None", "muted"], ["Words", "a, 2, —", ""],
      ["Rows", "A12", "OL"], ["Hollow", "None", "muted"],
    ]);
    let deep: unknown = { leaf: 1 };
    for (let level = 0; level < 6; level += 1) deep = { inner: deep };
    const nested = await mount(<Tree value={deep} />);
    expect(nested.host.querySelector("span.mono")?.textContent).toBe('{"leaf":1}');
    expect(nested.host.querySelectorAll("dl")).toHaveLength(6);

    const inLists = async (levels: number): Promise<HTMLElement> => {
      let listed: unknown = { leaf: 1 };
      for (let level = 0; level < levels; level += 1) listed = [listed];
      return (await mount(<Tree value={listed} />)).host;
    };
    const five = await inLists(5);
    expect(five.querySelectorAll("ol")).toHaveLength(5);
    expect(five.querySelector("dl dt")?.textContent).toBe("Leaf");
    const six = await inLists(6);
    expect(six.querySelectorAll("ol")).toHaveLength(6);
    expect(six.querySelector("dl") === null).toBe(true);
    expect(six.querySelector("span.mono")?.textContent).toBe('{"leaf":1}');
  });
});

describe("pages and banners", () => {
  test("the connection banner keeps out of the way while the page first connects, unless that takes a second", async () => {
    const { ConnectionBanner } = await import("../../src/browser/app/banner.tsx");
    const { chromeOf } = await import("../../src/browser/chrome.ts");
    const snapshot = chromeOf(undefined, app.state().workspace.getSnapshot());
    const drawn = (status: typeof snapshot.status) => <ConnectionBanner state={{ ...snapshot, status }} />;
    jest.useFakeTimers();
    app.restores.push(() => { jest.useRealTimers(); });
    const view = await mount(drawn("idle"));
    const says = () => view.host.querySelector(".banner")?.textContent ?? null;
    const pass = async (ms: number) => { await acting(() => { jest.advanceTimersByTime(ms); }); return says(); };
    await view.update(drawn("connecting"));
    expect([await pass(999), await pass(1)]).toEqual([null, "Reconnecting…Retry now"]);
    await view.update(drawn("ready"));
    expect(says()).toBeNull();
    await view.update(drawn("connecting"));
    expect(await pass(500), "the next connection has its own second").toBeNull();
    await view.update(drawn("reconnecting"));
    expect(says(), "a lost connection is said at once").toBe("Reconnecting…Retry now");
    await view.update(drawn("connecting"));
    const waiting = jest.getTimerCount();
    await view.unmount();
    expect(waiting - jest.getTimerCount()).toBe(1);
  });

  test("the connection banner offers a reload after an upgrade, and a retry otherwise", async () => {
    const { ConnectionBanner } = await import("../../src/browser/app/banner.tsx");
    const snapshot = app.state().workspace.getSnapshot();
    const reconnects = spyOn(app.state().workspace.connection, "reconnect").mockImplementation(() => {});
    const reloads = spyOn(location, "reload").mockImplementation(() => {});
    app.restores.push(() => { reconnects.mockRestore(); reloads.mockRestore(); });
    const view = await mount(<ConnectionBanner state={{ ...snapshot, status: "ready" }} />);
    expect(view.host.innerHTML).toBe("");
    await view.update(<ConnectionBanner state={{ ...snapshot, status: "reload_required" }} />);
    expect(view.host.querySelector("[role=status]")?.textContent).toBe("Shore was updated. Reload");
    await click(button(view.host, "Reload"));
    expect(reloads).toHaveBeenCalledTimes(1);
    for (const [status, detail, text] of [["error", "Wrong origin", "Wrong origin"], ["error", "", "Can’t reach Shore."], ["reconnecting", "ignored", "Reconnecting…"]] as const) {
      await view.update(<ConnectionBanner state={{ ...snapshot, status, detail }} />);
      expect(view.host.querySelector("[role=status]")?.textContent, status).toBe(`${text}Retry now`);
    }
    await click(button(view.host, "Retry now"));
    expect(reconnects).toHaveBeenCalledTimes(1);
  });

  test("a ready page shows no banner and asks the daemon nothing", async () => {
    const { ConnectionBanner } = await import("../../src/browser/app/banner.tsx");
    jest.useFakeTimers();
    const listed = spyOn(app.state().workspace.connection, "devices");
    app.restores.push(() => { jest.useRealTimers(); listed.mockRestore(); });
    const snapshot = app.state().workspace.getSnapshot();
    const view = await mount(<ConnectionBanner state={{ ...snapshot, status: "ready" }} />);
    await acting(() => { jest.advanceTimersByTime(10_000); });
    expect([view.host.innerHTML, listed.mock.calls.length]).toEqual(["", 0]);
    await view.unmount();
  });

  test("the sign-in page asks for the password, signs in with it, and says why it didn't work", async () => {
    const { SignIn } = await import("../../src/browser/app/SignIn.tsx");
    const connection = app.state().workspace.connection;
    let outcome: Error | undefined = new Error("That password isn’t right");
    const asked = spyOn(connection, "signInState").mockImplementation(async () => await Promise.resolve({ password_set: true }));
    const chosen = spyOn(connection, "choosePassword");
    const signIn = spyOn(connection, "signIn").mockImplementation(async () => { await Promise.resolve(); if (outcome !== undefined) throw outcome; });
    app.restores.push(() => { asked.mockRestore(); chosen.mockRestore(); signIn.mockRestore(); });
    const view = await mount(<SignIn detail="Connection stopped" />);
    await acting(() => Promise.resolve());
    const fields = [...view.host.querySelectorAll("input")];
    const go = button(view.host, "Sign in");
    expect([view.host.querySelector("h1")?.textContent, view.host.querySelector(".signin-hint") === null, fields.map((input) => [input.type, input.autocomplete]), go.disabled, view.host.querySelector("[role=alert]") === null])
      .toEqual(["Sign in", true, [["password", "current-password"]], true, true]);
    await type(fields[0] ?? null, "correct horse");
    await click(go);
    await acting(() => Promise.resolve());
    expect(signIn.mock.calls).toEqual([[{ password: "correct horse" }]]);
    expect([view.host.querySelector("[role=alert]")?.textContent, fields[0]?.value]).toEqual(["That password isn’t right", "correct horse"]);
    outcome = undefined;
    await click(go);
    await acting(() => Promise.resolve());
    expect([view.host.querySelector("[role=alert]") === null, fields[0]?.value, chosen.mock.calls]).toEqual([true, "", []]);
    await view.update(<SignIn detail="This sign-in link has expired or was already used. Sign in with the password instead." />);
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("This sign-in link has expired or was already used. Sign in with the password instead.");
    await view.unmount();
  });

  test("on a first visit the sign-in page has the password chosen, typed twice, and then signs in with it, and only signs in once it is chosen", async () => {
    const { SignIn } = await import("../../src/browser/app/SignIn.tsx");
    const connection = app.state().workspace.connection;
    const order: string[] = [];
    let outcome: Error | undefined = new Error("Could not reach the daemon");
    const asked = spyOn(connection, "signInState").mockImplementation(async () => await Promise.resolve({ password_set: false }));
    const chosen = spyOn(connection, "choosePassword").mockImplementation(async (password) => { await Promise.resolve(); order.push(`choose ${password}`); });
    const signIn = spyOn(connection, "signIn").mockImplementation(async (login) => { await Promise.resolve(); order.push(`sign in ${JSON.stringify(login)}`); if (outcome !== undefined) throw outcome; });
    app.restores.push(() => { asked.mockRestore(); chosen.mockRestore(); signIn.mockRestore(); });
    const view = await mount(<SignIn detail="Connection stopped" />);
    await acting(() => Promise.resolve());
    expect([view.host.querySelector("h1")?.textContent, view.host.querySelector(".signin-hint")?.textContent]).toEqual(["Set a password", "Choose a password to protect this Shore instance. You’ll use it to sign in from browsers, the desktop app, and the CLI."]);
    const [first, again] = [...view.host.querySelectorAll("input")];
    expect([first?.autocomplete, again?.autocomplete]).toEqual(["new-password", "new-password"]);
    const go = button(view.host, "Set password and sign in");
    await type(first ?? null, "first pass");
    expect([go.disabled, view.host.querySelector("[role=alert]") === null], "nothing typed again yet is not a mismatch").toEqual([true, true]);
    await type(again ?? null, "first pasz");
    expect([go.disabled, view.host.querySelector("[role=alert]")?.textContent]).toEqual([true, "Passwords do not match."]);
    await type(again ?? null, "first pass");
    expect(go.disabled).toBe(false);
    await click(go);
    await acting(() => Promise.resolve());
    expect(order).toEqual(["choose first pass", 'sign in {"password":"first pass"}']);
    const fields = [...view.host.querySelectorAll("input")];
    expect([view.host.querySelector("h1")?.textContent, fields.map((input) => [input.autocomplete, input.value]), view.host.querySelector("[role=alert]")?.textContent])
      .toEqual(["Sign in", [["current-password", "first pass"]], "Could not reach the daemon"]);
    expect([...view.host.querySelectorAll("button")].map((each) => each.textContent), "signing in again is the way to try again").toEqual(["Sign in"]);
    outcome = undefined;
    await click(button(view.host, "Sign in"));
    await acting(() => Promise.resolve());
    expect([order, fields[0]?.value]).toEqual([["choose first pass", 'sign in {"password":"first pass"}', 'sign in {"password":"first pass"}'], ""]);
    await view.unmount();
  });

  test("when the daemon can't be asked how to sign in, the page says why and offers to try again until it can", async () => {
    const { SignIn } = await import("../../src/browser/app/SignIn.tsx");
    let reachable = false;
    const asked = spyOn(app.state().workspace.connection, "signInState").mockImplementation(async () => { await Promise.resolve(); if (!reachable) throw new Error("Can’t reach Shore"); return { password_set: true }; });
    app.restores.push(() => { asked.mockRestore(); });
    const view = await mount(<SignIn detail="Connection stopped" />);
    const shown = () => [view.host.querySelector("[role=alert]")?.textContent ?? null, [...view.host.querySelectorAll("button")].map((each) => each.textContent)];
    await acting(() => Promise.resolve());
    expect(shown()).toEqual(["Can’t reach Shore", ["Sign in", "Retry connection"]]);
    reachable = true;
    await click(button(view.host, "Retry connection"));
    await acting(() => Promise.resolve());
    expect([shown(), asked.mock.calls.length]).toEqual([[null, ["Sign in"]], 2]);
  });

  test("the sign-in page waits for the daemon's answer, says if there was none, and waits while it signs in", async () => {
    const { SignIn } = await import("../../src/browser/app/SignIn.tsx");
    const connection = app.state().workspace.connection;
    let answer = (): void => {};
    const asked = spyOn(connection, "signInState").mockImplementation(async () => { await new Promise<void>((resolve) => { answer = resolve; }); return { password_set: true }; });
    let release = (): void => {};
    const signIn = spyOn(connection, "signIn").mockImplementation(async () => { await new Promise<void>((resolve) => { release = resolve; }); });
    app.restores.push(() => { asked.mockRestore(); signIn.mockRestore(); });
    const view = await mount(<SignIn detail="Connection stopped" />);
    const buttons = () => [...view.host.querySelectorAll("button")].map((each) => each.textContent);
    expect(buttons(), "there is nothing to try again yet").toEqual(["Sign in"]);
    await type(view.host.querySelector("input"), "correct horse");
    expect(button(view.host, "Sign in").disabled, "not before the daemon says").toBe(true);
    answer();
    await acting(() => Promise.resolve());
    const submitted = new Event("submit", { bubbles: true, cancelable: true });
    await acting(() => { view.host.querySelector("form")?.dispatchEvent(submitted); });
    expect([submitted.defaultPrevented, button(view.host, "Signing in…").disabled]).toEqual([true, true]);
    release();
    await acting(() => Promise.resolve());
    expect(button(view.host, "Sign in").disabled).toBe(true);
    await view.unmount();
    asked.mockImplementation(async () => { await Promise.resolve(); throw new Error("Could not reach the daemon"); });
    const offline = await mount(<SignIn detail="Connection stopped" />);
    await acting(() => Promise.resolve());
    expect(offline.host.querySelector("[role=alert]")?.textContent).toBe("Could not reach the daemon");
    await offline.unmount();
    asked.mockImplementation(async () => { await Promise.resolve(); throw "plainly not"; });
    const odd = await mount(<SignIn detail="Connection stopped" />);
    await acting(() => Promise.resolve());
    expect(odd.host.querySelector("[role=alert]")?.textContent, "whatever was thrown is said").toBe("plainly not");
    await odd.unmount();
  });
});
