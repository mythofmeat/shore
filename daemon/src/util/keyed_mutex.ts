export class KeyedMutex {
  readonly #tails = new Map<string, Promise<void>>();

  async withKey<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key);
    const started = previous === undefined ? run() : previous.then(run);
    const settled = started.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, settled);
    try {
      return await started;
    } finally {
      if (this.#tails.get(key) === settled) this.#tails.delete(key);
    }
  }
}
