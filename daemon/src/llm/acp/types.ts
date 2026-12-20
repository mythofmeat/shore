export interface AcpExit {
  code: number;
  stderr: string;
}

export interface AcpWire {
  write(line: string): void;
  readonly lines: AsyncIterable<string>;
  readonly exited: Promise<AcpExit>;
  kill(signal?: "SIGKILL"): void;
}

export interface AcpCommand {
  command: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export type AcpStart = (command: AcpCommand) => AcpWire;

export type AcpContent =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface PromptResult {
  stopReason: string;
  usage?: AcpUsage;
}

export interface SessionUpdate {
  sessionUpdate: string;
  content?: unknown;
  toolCallId?: string;
  name?: string;
  args?: unknown;
  status?: string;
  kind?: string;
  title?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  used?: number;
  size?: number;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PermissionRequest {
  sessionId: string;
  toolCall: SessionUpdate;
  options: PermissionOption[];
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface SessionListener {
  update(update: SessionUpdate): void;
  permission(request: PermissionRequest): PermissionOutcome | Promise<PermissionOutcome>;
}

export interface AcpModel {
  modelId: string;
  name: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  type: string;
  currentValue: string;
  options: { value: string; name: string; description?: string }[];
}

export interface InitializeResult {
  protocolVersion: number;
  agentInfo?: { name: string; version: string };
  agentCapabilities?: { loadSession?: boolean; promptCapabilities?: { image?: boolean } };
  authMethods?: { id: string; name: string; description?: string }[];
}

export interface SessionResult {
  sessionId: string;
  models?: { availableModels: AcpModel[]; currentModelId: string };
  configOptions?: AcpConfigOption[];
}
