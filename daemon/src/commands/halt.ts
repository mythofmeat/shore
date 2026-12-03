import type { Halt } from "../halt.ts";
import type { HaltArgs } from "../protocol/HaltArgs.ts";
import type { HaltState } from "../protocol/HaltState.ts";
import { internalError } from "./errors.ts";

export function haltCommand(halt: Pick<Halt, "set" | "state"> | undefined, args: HaltArgs, now: number = Date.now()): HaltState {
  if (halt === undefined) throw internalError("this daemon has no stop to turn on or off");
  return args.on === undefined ? halt.state() : halt.set(args.on, now);
}
