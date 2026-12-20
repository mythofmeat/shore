import type { Standing as Words } from "@/data/providers"
import { cn } from "@/lib/utils"

export const Standing = ({ words, ready }: Words) => <span className={cn(!ready && "text-destructive")}>{words}</span>
