export class KeyedMutex {
  readonly #tails = new Map<string, Promise<void>>();

  async withKey<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key);
    const turn = Promise.withResolvers<void>();
    this.#tails.set(key, turn.promise);
    try {
      if (previous !== undefined) await previous;
      return await run();
    } finally {
      turn.resolve();
      if (this.#tails.get(key) === turn.promise) this.#tails.delete(key);
    }
  }
}
