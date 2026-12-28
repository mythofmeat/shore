import { afterEach } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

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
function keepShoreOutOfTheRealHome(): void {
  for (const [name, folder] of [["XDG_CONFIG_HOME", "config"], ["XDG_DATA_HOME", "data"], ["XDG_CACHE_HOME", "cache"], ["XDG_STATE_HOME", "state"], ["XDG_RUNTIME_DIR", "runtime"]] as const) {
    const path = join(testRunRoot(), "home", folder);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    process.env[name] = path;
  }
}

process.env["TZ"] ??= "UTC";
process.env["USER"] = "peggy";
process.env["SHORE_LOG_LEVEL"] ??= "warn";
process.env["TMPDIR"] = testRunRoot();
keepShoreOutOfTheRealHome();

giveTheEventLoopATimerToSleepOn();
answerPricingCatalogsWithNoModels();

afterEach(restoreTestEnv);
