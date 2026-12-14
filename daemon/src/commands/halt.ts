import type { Halt } from "../halt.ts";
import type { HaltArgs, HaltState } from "../protocol/operations.ts";
import { internalError } from "./errors.ts";

export function haltCommand(halt: Pick<Halt, "set" | "state"> | undefined, args: HaltArgs, now: number = Date.now()): HaltState {
  if (halt === undefined) throw internalError("halt is not supported by this daemon");
  return args.on === undefined ? halt.state() : halt.set(args.on, now);
}
