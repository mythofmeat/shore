import { useLayoutEffect } from "react"
import { usePreferences } from "@/data/preferences"

export function useTheme() {
  const { theme, textSize, messageFont } = usePreferences()
  useLayoutEffect(() => {
    Object.assign(document.documentElement.dataset, { theme, fontSize: textSize, messageFont })
  }, [theme, textSize, messageFont])
}
