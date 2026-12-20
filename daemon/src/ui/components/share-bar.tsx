export const ShareBar = ({ share }: { share: number }) => (
  <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted">
    <span className="block h-full rounded-full bg-foreground/60" style={{ width: `${share * 100}%` }} />
  </span>
)
