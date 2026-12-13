import { Type, type Static } from "typebox";
import { Enum, I64, Omittable, OneOf, Ref, Tagged, U64 } from "../schema.ts";

export const HaltArgs = Type.Object({ on: Omittable(Type.Boolean()) }, { additionalProperties: false });
export type HaltArgs = Static<typeof HaltArgs>;

export const HaltState = Type.Object({ halted: Type.Boolean(), since: Omittable(Type.String()) });
export type HaltState = Static<typeof HaltState>;

export const KeepaliveRequestSource = Enum(["cached_last_request", "rebuilt_from_disk"]);
export type KeepaliveRequestSource = Static<typeof KeepaliveRequestSource>;

export const KeepalivePingDetail = Type.Object({
  character: Type.String(),
  source: Ref(KeepaliveRequestSource),
  input_tokens: U64(),
  cache_read_tokens: U64(),
  cache_creation_tokens: U64(),
  note: Type.String(),
});
export type KeepalivePingDetail = Static<typeof KeepalivePingDetail>;

export const KeepalivePingSkipped = Type.Object({ character: Type.String(), reason: Type.String() });
export type KeepalivePingSkipped = Static<typeof KeepalivePingSkipped>;

export const KeepalivePingResult = OneOf([
  Tagged("status", "skipped", KeepalivePingSkipped),
  Tagged("status", "warm", KeepalivePingDetail),
  Tagged("status", "cold", KeepalivePingDetail),
]);
export type KeepalivePingResult = Static<typeof KeepalivePingResult>;

export const ScheduledKeepalivePing = Type.Object({ interval_secs: U64(), next_ping_at: Type.String(), seconds_until_ping: I64() });
export type ScheduledKeepalivePing = Static<typeof ScheduledKeepalivePing>;

export const PrimedKeepalivePing = Type.Object({
  input_tokens: U64(),
  cache_read_tokens: U64(),
  cache_creation_tokens: U64(),
  wrote_cache: Type.Boolean(),
  ...ScheduledKeepalivePing.properties,
});
export type PrimedKeepalivePing = Static<typeof PrimedKeepalivePing>;

export const KeepaliveActivationDetail = Type.Object({ detail: Type.String() });
export type KeepaliveActivationDetail = Static<typeof KeepaliveActivationDetail>;

export const KeepaliveActivation = OneOf([
  Tagged("status", "unavailable", KeepaliveActivationDetail),
  Type.Object({ status: Type.Literal("off") }),
  Tagged("status", "resumed", ScheduledKeepalivePing),
  Tagged("status", "primed", PrimedKeepalivePing),
  Tagged("status", "skipped", KeepaliveActivationDetail),
  Tagged("status", "failed", KeepaliveActivationDetail),
]);
export type KeepaliveActivation = Static<typeof KeepaliveActivation>;

export const SessionActivated = Type.Object({
  character: Type.String(),
  registered: Type.Boolean(),
  keepalive: Ref(KeepaliveActivation),
});
export type SessionActivated = Static<typeof SessionActivated>;
