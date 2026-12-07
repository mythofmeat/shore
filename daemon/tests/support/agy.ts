import type { AgyRun } from "../../src/llm/providers/agy_profile.ts";

export const noAgyRuns: AgyRun = () => Promise.resolve();
