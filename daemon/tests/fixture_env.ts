import { afterEach } from "bun:test";

import { restoreTestEnv } from "./support/env.ts";
import { answerPricingCatalogsWithNoModels } from "./support/pricing_catalogs.ts";
import { testRunRoot } from "./support/tmp.ts";

const LONGEST_TIMER_DELAY_MS = 2 ** 31 - 1;

function giveTheEventLoopATimerToSleepOn(): void {
  setInterval(() => {}, LONGEST_TIMER_DELAY_MS);
}

function readKeysAsOnLinuxWhateverTheMachine(): void {
  Object.defineProperty(globalThis.navigator, "platform", { value: "Linux x86_64", configurable: true });
}

readKeysAsOnLinuxWhateverTheMachine();
process.env["USER"] = "peggy";
process.env["TMPDIR"] = testRunRoot();

giveTheEventLoopATimerToSleepOn();
answerPricingCatalogsWithNoModels();

afterEach(restoreTestEnv);
