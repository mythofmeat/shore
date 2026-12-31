import { describe, expect, test } from "bun:test";
import { AsyncResource } from "node:async_hooks";
import { basename, join } from "node:path";

import { evenIfStopped, outsideConversation, refreshConversation, registerConversation, withConversation } from "../src/engine/lifecycle.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const conversation = (): string => testTmp(`lifecycle-${crypto.randomUUID()}`);

describe("refreshing a conversation", () => {
  test("reloads every reader of it once, however its path is written, and nothing for a conversation no one reads", async () => {
    const dir = conversation();
    const reader = () => {
      const counted = { reloads: 0, reload: async () => { counted.reloads += 1; } };
      return counted;
    };
    const first = reader();
    const second = reader();
    registerConversation(dir, first);
    registerConversation(join(dir, "."), second);

    await refreshConversation(join(dir, "..", basename(dir)));
    await refreshConversation(conversation());

    expect([first.reloads, second.reloads]).toEqual([1, 1]);
  });
});

describe("an operation on a conversation", () => {
  test("started inside another on the same conversation runs at once under the same signal, and is refused once a rewrite has stopped it", async () => {
    const dir = conversation();
    const running = Promise.withResolvers<void>();
    const rewritten = Promise.withResolvers<void>();
    const seen: unknown[] = [];
    const turn = withConversation(dir, "turn", async (signal) => {
      seen.push(await withConversation(dir, "update", async (nested) => nested === signal ? "same signal" : "another signal"));
      running.resolve();
      await rewritten.promise;
      seen.push(String(await rejectionOf(withConversation(dir, "update", async () => "ran anyway"))));
    });
    await running.promise;
    const rewrite = withConversation(dir, "rewrite", async () => {});
    rewritten.resolve();
    await turn;
    await rewrite;
    expect(seen).toEqual(["same signal", "AbortError: Conversation was rewritten"]);
  });

  test("that has to run even once the one around it is stopped does so, but not once that one is over", async () => {
    const dir = conversation();
    const stop = new AbortController();
    const seen: string[] = [];
    let late: (() => Promise<string>) | undefined;
    await withConversation(dir, "turn", async () => {
      stop.abort(new Error("stopped by the user"));
      const closing = async (): Promise<string> => await evenIfStopped(async () => await withConversation(dir, "update", async () => "ran"));
      seen.push(String(await rejectionOf(withConversation(dir, "update", async () => "ran"))), await closing());
      late = AsyncResource.bind(closing);
    }, stop.signal);
    seen.push(String(await rejectionOf(required(late)())));
    expect(seen).toEqual(["Error: stopped by the user", "ran", "Error: Conversation operation has already finished"]);
  });

  test("started outside the one running waits for it to finish", async () => {
    const dir = conversation();
    const order: string[] = [];
    let after: Promise<string> | undefined;
    await withConversation(dir, "update", async () => {
      after = outsideConversation(async () => await withConversation(dir, "update", async () => {
        order.push("the second");
        return "the second ran";
      }));
      await Promise.resolve();
      order.push("the first");
    });
    expect(await after).toBe("the second ran");
    expect(order).toEqual(["the first", "the second"]);
  });

  test("can't be carried on from work it left behind once it has finished", async () => {
    const dir = conversation();
    const resume = Promise.withResolvers<void>();
    let leftBehind: Promise<string> | undefined;
    await withConversation(dir, "update", async () => {
      leftBehind = resume.promise.then(async () => await withConversation(dir, "update", async () => "carried on"));
    });
    resume.resolve();
    expect(String(await rejectionOf(leftBehind))).toBe("Error: Conversation operation has already finished");
  });

  test("waiting its turn never runs once its caller has given up", async () => {
    const dir = conversation();
    const ahead = Promise.withResolvers<void>();
    const first = withConversation(dir, "update", async () => { await ahead.promise; });
    const caller = new AbortController();
    let ran = false;
    const waiting = withConversation(dir, "update", async () => { ran = true; }, caller.signal);
    caller.abort(new Error("the caller gave up"));
    ahead.resolve();
    await first;
    expect(String(await rejectionOf(waiting))).toBe("Error: the caller gave up");
    expect(ran).toBe(false);
  });
});

describe("a rewrite of a conversation", () => {
  test("refuses a turn still waiting behind other work, and lets other waiting work run", async () => {
    const dir = conversation();
    const ahead = Promise.withResolvers<void>();
    const first = withConversation(dir, "update", async () => { await ahead.promise; });
    const turn = withConversation(dir, "turn", async () => "the turn ran");
    const update = withConversation(dir, "update", async () => "the update ran");
    const rewrite = withConversation(dir, "rewrite", async () => "the rewrite ran");
    ahead.resolve();
    await first;
    expect(String(await rejectionOf(turn))).toBe("AbortError: Conversation was rewritten before this turn started");
    expect([await update, await rewrite]).toEqual(["the update ran", "the rewrite ran"]);
  });

  test("stops the turn running there, even one that only started when the work ahead of it finished", async () => {
    const dir = conversation();
    const ahead = Promise.withResolvers<void>();
    const first = withConversation(dir, "update", async () => { await ahead.promise; });
    const started = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const turn = withConversation(dir, "turn", async (signal) => {
      started.resolve(signal);
      await finish.promise;
    });
    ahead.resolve();
    await first;
    const signal = await started.promise;

    const rewrite = withConversation(dir, "rewrite", async () => {});
    expect(signal.aborted).toBe(true);
    finish.resolve();
    await turn;
    await rewrite;
  });

  test("leaves a turn that already finished alone, even while other work there is still going", async () => {
    const dir = conversation();
    let turnSignal: AbortSignal | undefined;
    const turnDone = Promise.withResolvers<void>();
    const turn = withConversation(dir, "turn", async (signal) => {
      turnSignal = signal;
      await turnDone.promise;
    });
    const updating = Promise.withResolvers<void>();
    const updateDone = Promise.withResolvers<void>();
    const update = withConversation(dir, "update", async () => {
      updating.resolve();
      await updateDone.promise;
    });
    turnDone.resolve();
    await turn;
    await updating.promise;

    const rewrite = withConversation(dir, "rewrite", async () => {});
    expect(turnSignal?.aborted).toBe(false);
    updateDone.resolve();
    await update;
    await rewrite;
  });
});
