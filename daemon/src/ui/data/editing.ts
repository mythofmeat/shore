import { create } from "zustand"

export const useEditing = create<{ message: string | undefined }>()(() => ({ message: undefined }))

export const editMessage = (message: string | undefined) => useEditing.setState({ message })
