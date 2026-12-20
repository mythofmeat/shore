import type { Message, ProjectView, ReminderView, StreamMetadata, ThreadView } from "../../src/ui/data/types.ts"

const BEGAN = "2026-11-01T00:00:00Z"

export const PNG = "iVBORw0KGgo="
export const PNG_SHOWN = `data:image/png;base64,${PNG}`

export const message = (msg_id: string, more: Partial<Message> = {}): Message => ({
  msg_id,
  role: "user",
  content: "Hello",
  images: [],
  content_blocks: [],
  timestamp: "2026-12-01T10:00:00Z",
  ...more,
})

export const thread = (id: string, more: Partial<ThreadView> = {}): ThreadView => ({
  id,
  created_at: BEGAN,
  current: id === "story",
  ...more,
})

export const project = (id: string, more: Partial<ProjectView> = {}): ProjectView => ({
  id,
  name: id,
  files: [],
  created_at: BEGAN,
  created_by: "user",
  history: [],
  ...more,
})

export const reminder = (id: number, more: Partial<ReminderView> = {}): ReminderView => ({
  id,
  at: BEGAN,
  note: "Water the beans",
  created_at: BEGAN,
  created_by: "user",
  ...more,
})

export const metadata: StreamMetadata = {
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  timing: { total_ms: 0, ttft_ms: 0 },
  model: "test",
}
