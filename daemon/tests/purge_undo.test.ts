import { expect, test } from "bun:test";

import { onPurge, announcePurge, purgeListeners } from "../src/commands/purge_listeners.ts";
import { pushUndo } from "../src/commands/purge_undo.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);

test("a pushed commit is taken off its remote by pushing back where the branch was, only if the remote still has the commit", () => {
  expect(pushUndo({ repo: "/w/notes", ref: "refs/remotes/origin/feature/x", from: A, to: B })).toBe(`git -C /w/notes push --force-with-lease=refs/heads/feature/x:${B} origin ${A}:refs/heads/feature/x`);
  expect(pushUndo({ repo: "/w/my notes", ref: "refs/remotes/up stream/main", from: "0".repeat(40), to: B })).toBe(`git -C '/w/my notes' push --force-with-lease=refs/heads/main:${B} 'up stream' :refs/heads/main`);
  expect(pushUndo({ repo: "/w/it's", ref: "refs/remotes/origin/main", from: A, to: B })).toBe(`git -C '/w/it'\\''s' push --force-with-lease=refs/heads/main:${B} origin ${A}:refs/heads/main`);
  expect(pushUndo({ repo: "/w/notes", ref: "refs/heads/main", from: A, to: B })).toBeUndefined();
});

test("whoever listens for purges hears each one until they stop", () => {
  const heard: string[] = [];
  const before = purgeListeners();
  const stop = onPurge((character) => heard.push(character));
  expect(purgeListeners()).toBe(before + 1);
  announcePurge("ada");
  stop();
  announcePurge("bo");
  expect([heard, purgeListeners()]).toEqual([["ada"], before]);
});
