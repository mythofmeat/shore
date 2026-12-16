import type { ClientMessage } from "../protocol/client";
import type { ServerMessage } from "../protocol/server";
import type { CharacterInfo } from "../protocol/types";
import type { RequestKind, RequestMeta, RoutedMessage, SessionMeta, SessionRouter } from "./session";
import { withSelectedCharacter } from "./session";

export function resolveHandshakeCharacter(requested: string | null, characters: readonly CharacterInfo[]): string | null {
  if (requested !== null) return characters.some((c) => c.name === requested) ? requested : null;
  return characters.length === 1 ? (characters[0]?.name ?? null) : null;
}

export type RouteOutcome =
  | { readonly action: "route"; readonly routed: RoutedMessage }
  | { readonly action: "reply"; readonly reply: ServerMessage };

export function routeClientMessage(
  msg: ClientMessage,
  session: SessionMeta,
  character: string | null,
): RouteOutcome {
  if (msg.type === "hello") {
    return {
      action: "reply",
      reply: { type: "error", code: "protocol_error", message: "Duplicate hello" },
    };
  }

  const meta = (kind: RequestKind, rid: string | null): RequestMeta => ({
    session: withSelectedCharacter(session, character),
    rid,
    kind,
  });

  switch (msg.type) {
    case "message":
      return { action: "route", routed: { kind: "engine", msg, meta: meta("message", msg.rid ?? null) } };
    case "regen":
      return { action: "route", routed: { kind: "engine", msg, meta: meta("regen", msg.rid ?? null) } };
    case "cancel":
      return { action: "route", routed: { kind: "engine", msg, meta: meta("cancel", null) } };
    case "command":
      return {
        action: "route",
        routed: { kind: "command", cmd: msg, meta: meta("command", msg.rid ?? null) },
      };
  }
}

const UNCONDITIONAL_EVENTS = new Set([
  "hello",
  "shutdown",
  "ping",
  "cache_warning",
  "config_warning",
  "halt_changed",
]);

const UNROUTABLE_EVENTS = new Set(["unknown", "request_accepted", "request_finished"]);

export function eventMatchesSession(
  msg: ServerMessage,
  selectedCharacter: string | null,
  sessionRegistered: boolean,
  receivesAllCharacters = false,
  selectedThread: string | null = null,
): boolean {
  if (UNROUTABLE_EVENTS.has(msg.type)) return false;
  if (UNCONDITIONAL_EVENTS.has(msg.type)) return true;
  if (!sessionRegistered) return false;
  if (receivesAllCharacters || msg.type === "thread_unread" || msg.type === "running_changed") return true;
  if (selectedCharacter === null) return false;
  if (msg.type === "history") {
    return msg.selected_character === selectedCharacter && threadMatches(msg.selected_thread, selectedThread);
  }
  if (msg.type === "new_message") return msg.character === selectedCharacter && threadMatches(msg.thread ?? "main", selectedThread);
  return true;
}

export function sessionReceives(router: SessionRouter, sessionId: number, msg: ServerMessage): boolean {
  return eventMatchesSession(
    msg,
    router.characterFor(sessionId),
    router.has(sessionId),
    router.receivesAllCharacters(sessionId),
    router.threadFor(sessionId),
  );
}

function threadMatches(broadcast: string | null | undefined, selected: string | null): boolean {
  if (broadcast === undefined || broadcast === null) return true;
  if (selected === null) return true;
  return broadcast === selected;
}
