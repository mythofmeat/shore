function inMemory(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) }
}

export function browserStorage() {
  try {
    localStorage.getItem("shore.probe")
    return localStorage
  } catch {
    return inMemory()
  }
}
