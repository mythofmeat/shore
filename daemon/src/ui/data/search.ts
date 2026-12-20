import { paletteMatches } from "../../browser/app/palette_search.ts"

export interface Findable {
  name: string
  words?: string
  yields?: boolean
}

export function found<Item extends Findable>(items: Item[], query: string): Item[] {
  const searched = items.map(({ name, words = "", yields = false }) => ({ label: name, keywords: words, yields }))
  return paletteMatches(searched, query).flatMap((index) => items[index] ?? [])
}
