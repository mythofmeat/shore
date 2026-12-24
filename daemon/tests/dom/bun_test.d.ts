import type { Matchers } from "bun:test";

type Page = Node | NodeList | HTMLCollection | Event | Window;

type Plain = string | number | boolean | bigint | symbol | null | undefined;

type Inside<Value> = Value extends Plain
  ? never
  : Value extends readonly (infer Item)[] | ReadonlySet<infer Item>
    ? Item
    : Value extends ReadonlyMap<infer Key, infer Item>
      ? Key | Item
      : Value extends (...given: infer Given) => infer Returned
        ? Given[number] | Returned
        : Value[keyof Value];

type LeadsToThePage<Value, Depth extends unknown[] = []> = 0 extends 1 & Value
  ? false
  : [Extract<Value, Page>] extends [never]
    ? Depth["length"] extends 3
      ? false
      : [Inside<Value>] extends [never]
        ? false
        : LeadsToThePage<Inside<Value>, [...Depth, unknown]>
    : true;

type UncallableMatchers = {
  [Matcher in Exclude<keyof Matchers<unknown>, "not" | "toHaveLength">]: [
    "When this fails, Bun prints the page element with all it leads to: the whole page, the window and what React keeps. That can take gigabytes of memory. Expect element === null, element === other, its text or an attribute instead.",
  ];
};

interface MatchersOfAPageElement
  extends UncallableMatchers,
    Pick<Matchers<unknown>, "toHaveLength"> {
  not: MatchersOfAPageElement;
}

declare module "bun:test" {
  interface Expect {
    <Actual>(
      actual: Actual,
      customFailMessage?: string,
    ): LeadsToThePage<Actual> extends true
      ? MatchersOfAPageElement
      : Matchers<Actual>;
  }
}
