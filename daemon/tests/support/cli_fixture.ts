import type { CommandSpec } from "../../src/cli/spec.ts";

export const FIXTURE: CommandSpec = {
  name: "shore",
  about: "A fixture",
  options: [
    { long: "character", short: "c", value: "CHARACTER", help: "Who to talk to", env: "SHORE_CHARACTER", heading: "Leading" },
    { long: "addr", value: "ADDR", help: "Where", env: "SHORE_ADDR", heading: "Leading" },
    { long: "version", short: "V", help: "Version" },
  ],
  commands: [
    {
      name: "say",
      about: "Say something",
      options: [
        { long: "tag", short: "g", value: "TAG", help: "A tag", repeats: true },
        { long: "mode", short: "m", value: "MODE", help: "How", choices: ["loud", "soft"] },
        { long: "quiet", short: "q", help: "Quietly" },
        { long: "secret", help: "Not shown", hidden: true },
      ],
      args: [{ name: "WHO", help: "Who hears it" }, { name: "WORDS", help: "What", optional: true, many: true }],
    },
    {
      name: "group",
      about: "A group",
      options: [{ long: "json", help: "JSON", inherited: true }, { long: "plain", help: "Not passed down" }],
      commands: [{ name: "inner", about: "Inside", args: [{ name: "NAME", help: "A name", optional: true, choices: ["a", "b"] }] }],
    },
  ],
};
