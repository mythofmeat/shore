import { toRfc3339 } from "../../ledger/zoned.ts";
import type { AcpConfigOption } from "../acp/types.ts";
import type { DiscoveredModel, DiscoveryResult } from "../discovery.ts";
import { describeError } from "../errors.ts";
import { sharedAgyConnection, type AgyConnection } from "./agy_connection.ts";

const LISTING_PROMPT = "Shore opened this session to read the list of models. Nothing is asked in it.";

function option(options: readonly AcpConfigOption[] | undefined, id: string): AcpConfigOption | undefined {
  return options?.find((candidate) => candidate.id === id);
}

export async function discoverAgy(
  providerKey: string,
  connection: AgyConnection = sharedAgyConnection(),
): Promise<DiscoveryResult<DiscoveredModel[]>> {
  try {
    const { client, session } = await connection.session({ systemPrompt: LISTING_PROMPT, tools: [] });
    const { sessionId } = session;
    try {
      const listed = option(session.configOptions, "model");
      const discoveredAt = toRfc3339(Date.now());
      const models: DiscoveredModel[] = [];
      for (const model of listed?.options ?? []) {
        const options = model.value === listed?.currentValue
          ? session.configOptions
          : (await connection.request<{ configOptions?: AcpConfigOption[] }>(client, "session/set_config_option", { sessionId, configId: "model", value: model.value })).configOptions;
        const levels = (option(options, "thought_level")?.options ?? []).map((level) => level.value);
        models.push({
          provider_key: providerKey,
          model_id: model.value,
          display_name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          sdk: "agy",
          support: { effort: { supported: levels.length > 0, levels } },
          raw_provider_metadata: model,
          discovered_at: discoveredAt,
        });
      }
      if (models.length === 0) throw new Error("agy listed no models for the account it is signed in to");
      return { ok: models };
    } finally {
      await connection.request(client, "session/close", { sessionId }).catch(() => undefined);
    }
  } catch (error) {
    return { err: { kind: "unavailable", provider: providerKey, message: describeError(error) } };
  }
}
