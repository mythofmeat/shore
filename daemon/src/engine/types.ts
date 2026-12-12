export type Role = "user" | "assistant" | "system";

export type MessageOrigin = "user_input" | "assistant_reply" | "autonomous";

export interface ImageRef {
  path: string;
  caption?: string;
  data?: string;
  embed?: string;
  file?: boolean;
  name?: string;
  problem?: string;
  sha256?: string;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | {
      type: "thinking";
      thinking: string;
      signature?: string;
      reasoning_details?: unknown[];
      reasoning_content?: string;
    }
  | { type: "tool_use"; id: string; name: string; input: unknown; thought_signature?: string; input_error?: string; input_length?: number }
  | { type: "redacted_thinking"; data: string }
  | {
      type: "tool_result";
      tool_use_id: string;
       content: string | ContentBlock[];
      is_error?: boolean;
    }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "media"; source: { type: "base64"; media_type: string; data: string } };

export type NotePlace = "before" | "start" | "instead" | "end" | "after";

export interface MessageNote {
  place: NotePlace;
  text: string;
}

export interface MessageAlternative {
  content: string;
  images: ImageRef[];
  content_blocks: ContentBlock[];
  timestamp: string;
  provider_key?: string;
  model?: string;
  version?: string;
  attempt?: string;
  failed?: string;
}

export interface RespondsTo {
  thread: string;
  msg_id: string;
  feed: string;
  at: string;
  text: string;
}

export interface Message {
  msg_id: string;
  role: Role;
  content: string;
  images: ImageRef[];
  content_blocks: ContentBlock[];
  alt_index?: number;
  alt_count?: number;
  alternatives?: MessageAlternative[];
  timestamp: string;
  provider_key?: string;
  model?: string;
  origin?: MessageOrigin;
  version?: string;
  attempt?: string;
  failed?: string;
  last_elsewhere?: { thread: string; at: string };
  wake_running?: { started_at: string; thread?: string | undefined; here?: true | undefined; schedule?: string | undefined; asked?: true | undefined };
  schedules_told?: string[];
  presence?: { statuses: { status: string; set_at: string }[]; changed_at: string };
  shown_later?: string;
  notes?: MessageNote[];
  wake?: { at: string; thread: string; set_off?: string; asked?: { thread: string; at: string } };
  responds_to?: RespondsTo;
}
