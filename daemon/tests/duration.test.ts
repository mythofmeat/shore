import { describe, expect, test } from "bun:test";

import { ConfigDuration } from "../src/config/duration.ts";

const parsed = (raw: string): string | bigint => {
  const result = ConfigDuration.parse(raw);
  return "err" in result ? result.err : result.ok.asMillisExact();
};

const EXPECTING = 'expected a duration string (e.g. "30s", "2m")';
const FRACTION_38 = "9".repeat(38);
const FRACTION_39 = `${"0".repeat(38)}1`;

describe("a duration", () => {
  test("is a number and a unit, the number with or without a fraction on either side of its point", () => {
    expect(["1.5m", ".5s", "1.s", "  2h ", "3d", "250ms"].map(parsed)).toEqual([90_000n, 500n, 1_000n, 7_200_000n, 259_200_000n, 250n]);
  });

  test("may be several numbers and units one after another, with or without spaces between them, and is their sum", () => {
    expect(["1h30m", "1h 30m", " 1h  30m ", "1d2h3m4s5ms", "1.5h30m", "1h.5m", "30m30m"].map(parsed)).toEqual([
      5_400_000n, 5_400_000n, 5_400_000n, 93_784_005n, 7_200_000n, 3_630_000n, 3_600_000n,
    ]);
    const ninety = ConfigDuration.parse("1h 30m");
    expect("err" in ninety ? ninety.err : ninety.ok.toString()).toBe("90m");
  });

  test("of several parts is refused when any part is, saying which", () => {
    expect(["1h30", "1h 30", "1 h", "1h30x", "1h-30m", "1h.s", "1h 1.2.3s"].map(parsed)).toEqual([
      "invalid duration: 1h30",
      "invalid duration: 1h 30",
      "invalid duration: 1 h",
      "invalid duration suffix: x",
      "invalid duration suffix: h-",
      "invalid number in duration: 1h.s",
      "invalid number in duration: 1h 1.2.3s",
    ]);
  });

  test("that is empty, negative, without a unit or a number, or with two points is refused saying which", () => {
    expect(["", "  ", "-5s", "30", "5x", "s", ".s", "1.2.3s"].map(parsed)).toEqual([
      "duration string is empty",
      "duration string is empty",
      "duration cannot be negative",
      "invalid duration: 30",
      "invalid duration suffix: x",
      "invalid number in duration: s",
      "invalid number in duration: .s",
      "invalid number in duration: 1.2.3s",
    ]);
  });

  test("may be as long as a 64-bit count of milliseconds holds, and no longer", () => {
    expect(["18446744073709551615ms", "18446744073709551.615s", "18446744073709551.616s", "18446744073709551616ms", "18446744073709552s"].map(parsed)).toEqual([
      18_446_744_073_709_551_615n,
      18_446_744_073_709_551_615n,
      "duration too large: 18446744073709551.616s",
      "duration too large: 18446744073709551616ms",
      "duration too large: 18446744073709552s",
    ]);
    expect(["18446744073709551614ms 1ms", "18446744073709551615ms 1ms", "18446744073709551s 1s"].map(parsed)).toEqual([
      18_446_744_073_709_551_615n,
      "duration too large: 18446744073709551615ms 1ms",
      "duration too large: 18446744073709551s 1s",
    ]);
  });

  test("may have a fraction as fine as a 128-bit count holds once in milliseconds, and no finer", () => {
    expect([`0.${FRACTION_38}ms`, `0.${FRACTION_39}s`, `0.${FRACTION_38}d`, `18446744073709551615.${FRACTION_39}s`].map(parsed)).toEqual([
      0n,
      `duration fractional precision is too large: 0.${FRACTION_39}s`,
      `duration fractional precision is too large: 0.${FRACTION_38}d`,
      `duration too large: 18446744073709551615.${FRACTION_39}s`,
    ]);
  });

  test("given as anything but text is refused naming what it was given", () => {
    const refusal = (value: unknown): string => {
      const result = ConfigDuration.deserialize(value);
      return "err" in result ? result.err : result.ok.toString();
    };
    expect([5, true, [], {}, null, "30s"].map(refusal)).toEqual([
      `invalid type: 5, ${EXPECTING}`,
      `invalid type: boolean \`true\`, ${EXPECTING}`,
      `invalid type: sequence, ${EXPECTING}`,
      `invalid type: map, ${EXPECTING}`,
      `invalid type: null, ${EXPECTING}`,
      "30s",
    ]);
  });

  test("is written in the largest unit it is a whole number of, as text in JSON too", () => {
    expect([ConfigDuration.fromMillis(1_500).toString(), ConfigDuration.fromSecs(0).toString(), JSON.stringify({ every: ConfigDuration.fromSecs(5_400) })]).toEqual([
      "1500ms", "0s", '{"every":"90m"}',
    ]);
  });
});
