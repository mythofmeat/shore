export interface ScrollBox { scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }

const NEAR = 80;

const below = (box: ScrollBox): number => box.scrollHeight - box.scrollTop - box.clientHeight;

export class EndFollower {
  #following = true;
  #top = 0;
  #height = 0;
  #view = 0;
  get following(): boolean { return this.#following; }
  away(box: ScrollBox): boolean { return !this.#following && below(box) >= NEAR; }
  #movedUp(box: ScrollBox): boolean { return box.scrollTop < this.#top - 1 && box.scrollHeight >= this.#height && box.clientHeight <= this.#view; }
  noted(box: ScrollBox): void {
    this.#top = box.scrollTop;
    this.#height = box.scrollHeight;
    this.#view = box.clientHeight;
  }
  scrolled(box: ScrollBox): void {
    const down = box.scrollTop > this.#top;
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
