export interface ScrollBox { scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }

const NEAR = 80;

const below = (box: ScrollBox): number => box.scrollHeight - box.scrollTop - box.clientHeight;

export class EndFollower {
  #following = true;
  #seen: Readonly<ScrollBox> | undefined;
  get following(): boolean { return this.#following; }
  away(box: ScrollBox): boolean { return !this.#following && below(box) >= NEAR; }
  #movedUp(box: ScrollBox): boolean {
    const seen = this.#seen;
    return seen !== undefined && box.scrollTop < seen.scrollTop - 1 && box.scrollHeight >= seen.scrollHeight && box.clientHeight <= seen.clientHeight;
  }
  noted({ scrollTop, scrollHeight, clientHeight }: ScrollBox): void { this.#seen = { scrollTop, scrollHeight, clientHeight }; }
  scrolled(box: ScrollBox): void {
    const down = box.scrollTop > (this.#seen?.scrollTop ?? 0);
    if (this.#movedUp(box)) this.#following = below(box) < 1;
    else if (below(box) < 1 || (down && below(box) < NEAR)) this.#following = true;
    this.noted(box);
  }
  keep(box: ScrollBox): void {
    if (this.#movedUp(box)) this.#following = false;
    if (this.#following) box.scrollTop = box.scrollHeight;
    this.noted(box);
  }
  opened(box: ScrollBox): void { if (below(box) >= NEAR) this.release(); }
  release(): void { this.#following = false; }
  follow(): void { this.#following = true; }
}
