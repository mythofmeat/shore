import { expect, test } from "bun:test";

import { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import { discoverAgy } from "../src/llm/providers/agy_models.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { agyOnPath, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { testTmp } from "./support/tmp.ts";

let folders = 0;

function open(script: FakeAcpScript = {}, answerWithinMs?: number): { fake: FakeAcp; connection: AgyConnection; root: string } {
  folders += 1;
  const root = testTmp(`agy-models-${String(folders)}`);
  const fake = fakeAcp(script);
  return { fake, root, connection: new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) }) };
}

function asked(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method !== "initialize" && message.method !== "session/new").map(({ method, params }) => [method, params]);
}

const LISTING_PROMPT = "Shore opened this session to read the list of models. Nothing is asked in it.";

test("agy's models are read from a session that asks nothing, each with the thinking levels agy offers once that model is chosen, and the session is closed", async () => {
  const { fake, connection } = open({
    catalog: [
      { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", levels: ["low", "medium", "high", "xhigh"] },
      { value: "gemini-4-helium", name: "Gemini 4 Helium", description: "Faster", levels: ["high"] },
      { value: "gemini-4-flash", name: "Gemini 4 Flash", levels: [] },
    ],
  });
  const before = Date.now();
  const found = await discoverAgy("google", connection);
  if (!("ok" in found)) throw new Error("discovery failed");
  const stamp = found.ok[0]?.discovered_at ?? "";
  expect(Date.parse(stamp)).toBeGreaterThanOrEqual(before - 1000);
  expect(Date.parse(stamp)).toBeLessThanOrEqual(Date.now());
  expect(found.ok).toEqual([
    {
      provider_key: "google", model_id: "gemini-4-hydrogen", display_name: "Gemini 4 Hydrogen", sdk: "agy",
      support: { effort: { supported: true, levels: ["low", "medium", "high", "xhigh"] } },
      raw_provider_metadata: { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }, discovered_at: stamp,
    },
    {
      provider_key: "google", model_id: "gemini-4-helium", display_name: "Gemini 4 Helium", description: "Faster", sdk: "agy",
      support: { effort: { supported: true, levels: ["high"] } },
      raw_provider_metadata: { value: "gemini-4-helium", name: "Gemini 4 Helium", description: "Faster" }, discovered_at: stamp,
    },
    {
      provider_key: "google", model_id: "gemini-4-flash", display_name: "Gemini 4 Flash", sdk: "agy",
      support: { effort: { supported: false, levels: [] } },
      raw_provider_metadata: { value: "gemini-4-flash", name: "Gemini 4 Flash" }, discovered_at: stamp,
    },
  ]);
  expect(found.ok.map((model) => Object.keys(model).includes("description"))).toEqual([false, true, false]);
  expect(fake.sessions.map((session) => session.agent)).toEqual([agentFile(LISTING_PROMPT)]);
  expect(asked(fake)).toEqual([
    ["session/set_config_option", { sessionId: "fake-session-1", configId: "model", value: "gemini-4-helium" }],
    ["session/set_config_option", { sessionId: "fake-session-1", configId: "model", value: "gemini-4-flash" }],
    ["session/close", { sessionId: "fake-session-1" }],
  ]);
  expect(fake.kills).toBe(0);
});

test("an account with one model is read without choosing anything, and an agy that has no way to close a session is read all the same", async () => {
  const { fake, connection } = open({ noClose: true });
  const found = await discoverAgy("agy", connection);
  expect("ok" in found ? found.ok.map((model) => [model.provider_key, model.model_id, model.support?.effort]) : found).toEqual([
    ["agy", "gemini-4-hydrogen", { supported: true, levels: ["low", "medium", "high", "xhigh"] }],
  ]);
  expect(asked(fake)).toEqual([["session/close", { sessionId: "fake-session-1" }]]);
});

test("an agy that lists no models is a failed reading, not an empty list, and its session is closed too", async () => {
  const { fake, connection } = open({ catalog: [] });
  expect(await discoverAgy("agy", connection)).toEqual({ err: { kind: "unavailable", provider: "agy", message: "agy listed no models for the account it is signed in to" } });
  expect(asked(fake)).toEqual([["session/close", { sessionId: "fake-session-1" }]]);
});

test("an agy that is not signed in, or stops answering while its models are read, fails the reading with the reason", async () => {
  const signedOut = open({ signedOut: true });
  expect(await discoverAgy("google", signedOut.connection)).toEqual({
    err: { kind: "unavailable", provider: "google", message: "agy is not signed in to a Google account. Sign in with `shore provider auth login agy`" },
  });
  const stuck = open({
    silent: ["session/set_config_option"],
    catalog: [{ value: "a", name: "A", levels: ["low"] }, { value: "b", name: "B", levels: ["low"] }],
  }, 50);
  expect(await discoverAgy("google", stuck.connection)).toEqual({
    err: {
      kind: "unavailable", provider: "google",
      message: `agy did not answer Shore's session/set_config_option request, so Shore stopped it and will start it again when it is next needed. agy's log is at ${agyPaths(stuck.root).log}`,
    },
  });
  expect(stuck.fake.kills).toBe(1);
});
