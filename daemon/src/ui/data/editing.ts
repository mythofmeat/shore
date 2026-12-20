import { create } from "zustand"

const useEditing = create<{ messages: string[] }>()(() => ({ messages: [] }))

export const useIsEditing = (id: string) => useEditing(({ messages }) => messages.includes(id))

export const stopEditing = (id: string) =>
  useEditing.setState(({ messages }) => ({ messages: messages.filter((each) => each !== id) }))

export const startEditing = (id: string) => useEditing.setState(({ messages }) => ({ messages: [...messages, id] }))
