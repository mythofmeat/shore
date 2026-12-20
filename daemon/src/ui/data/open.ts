import { create } from "zustand"

export type Menu = "search" | "characters" | "model" | "effort"

export const useOpenMenu = create<{ menu: Menu | undefined }>()(() => ({ menu: undefined }))

export const openMenu = (menu: Menu | undefined) => useOpenMenu.setState({ menu })

export const toggleMenu = (menu: Menu) => openMenu(useOpenMenu.getState().menu === menu ? undefined : menu)

export function useMenu(menu: Menu) {
  const open = useOpenMenu((state) => state.menu === menu)
  return { open, setOpen: (next: boolean) => openMenu(next ? menu : undefined) }
}
