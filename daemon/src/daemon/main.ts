import { APPLY_PATCH_FLAG, WORKSPACE_HELPER_FLAG } from "../tools/workspace_helper_flag.ts";

export async function daemonProgram(argv: readonly string[]): Promise<void> {
  if (argv[0] === WORKSPACE_HELPER_FLAG) {
    // eslint-disable-next-line no-console
    console.log = console.info = console.error;
    const { serveWorkspaceHelper } = await import("../tools/workspace_helper_server.ts");
    await serveWorkspaceHelper();
  } else if (argv[0] === APPLY_PATCH_FLAG) {
    const { patchMain } = await import("../tools/patch/apply.ts");
    await patchMain(argv[1] ?? "", await Bun.stdin.text());
  } else {
    const { main } = await import("./run.ts");
    await main(argv);
  }
}
