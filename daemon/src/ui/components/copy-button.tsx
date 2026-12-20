import { useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { copyText, perform } from "@/data/shore"

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <IconButton
      label={copied ? "Copied" : label}
      onClick={() =>
        perform(async () => {
          await copyText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        })
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconButton>
  )
}
