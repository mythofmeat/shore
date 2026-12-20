import { expect, test } from "bun:test";

import { addressInV4, redirection, STAY } from "../src/browser/interface_version.ts";

const inV4 = (address: string): string => {
  const { pathname, hash } = new URL(address, "http://shore.test");
  return addressInV4({ pathname, hash });
};

test("each place in v3 opens the same place in v4", () => {
  const addresses = [
    "/", "/#login=ABCD", "/#settings/usage", "/#settings",
    "/workspace/ada/story", "/workspace/ada%20b/story", "/workspace/ada/story#settings/models",
    "/workspace/ada/story#projects", "/workspace/ada/story#project/garden", "/workspace/ada/story#project",
    "/workspace/ada/story#activity", "/workspace/ada/story#archived", "/workspace/ada/story#hidden", "/workspace/ada/story#new",
    "/workspace/ada/story#login=ABCD", "/workspace/ada", "/workspace/ada/story/more",
  ];
  expect(addresses.map((address) => [address, inV4(address)])).toEqual([
    ["/", "/v4/"], ["/#login=ABCD", "/v4/#login=ABCD"], ["/#settings/usage", "/v4/settings/usage"], ["/#settings", "/v4/settings/characters"],
    ["/workspace/ada/story", "/v4/c/ada/t/story"], ["/workspace/ada%20b/story", "/v4/c/ada%20b/t/story"], ["/workspace/ada/story#settings/models", "/v4/settings/models"],
    ["/workspace/ada/story#projects", "/v4/c/ada/projects"], ["/workspace/ada/story#project/garden", "/v4/c/ada/projects/garden"], ["/workspace/ada/story#project", "/v4/c/ada/t/story#project"],
    ["/workspace/ada/story#activity", "/v4/c/ada/activity"], ["/workspace/ada/story#archived", "/v4/c/ada/archived"], ["/workspace/ada/story#hidden", "/v4/c/ada/hidden"], ["/workspace/ada/story#new", "/v4/c/ada/new"],
    ["/workspace/ada/story#login=ABCD", "/v4/c/ada/t/story#login=ABCD"], ["/workspace/ada", "/v4/"], ["/workspace/ada/story/more", "/v4/"],
  ]);
});

test("v3's pages lead to v4 once v4 was chosen, unless the address asks for v3", () => {
  const from = (kept: string | null, address: string) => redirection(kept, new URL(address, "http://shore.test"));
  expect([from("v4", "/"), from("v4", "/workspace"), from("v4", "/workspace/"), from("v4", "/workspace/ada/story")]).toEqual(["/v4/", "/v4/", "/v4/", "/v4/c/ada/t/story"]);
  expect([from(null, "/"), from("v3", "/workspace/ada/story"), from("v4", `/${STAY}`), from("v4", `/workspace/ada/story${STAY}`)]).toEqual([undefined, undefined, undefined, undefined]);
  expect([from("v4", "/v4"), from("v4", "/v4/c/ada"), from("v4", "/workspaces")], "v4's own pages stay where they are").toEqual([undefined, undefined, undefined]);
});
