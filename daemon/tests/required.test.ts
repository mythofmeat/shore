import { expect, test } from "bun:test";

import { required } from "../src/util/required.ts";

test("a value that is there comes back as it is, even when it is falsy, and a missing one is refused", () => {
  expect([required(0), required(""), required(false)]).toEqual([0, "", false]);
  expect(() => required(null)).toThrow("required value is absent");
  expect(() => required(undefined)).toThrow("required value is absent");
});
