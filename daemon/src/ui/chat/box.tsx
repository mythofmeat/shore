import { lazy, Suspense, useImperativeHandle, useRef, type RefObject } from "react"
import { InputGroupTextarea } from "@/components/ui/input-group"
import type { MessageBox } from "@/data/message-box"
import { report } from "@/data/shore"
import type { KeyInput } from "@/data/shortcuts"

export interface BoxProps {
  ref: RefObject<MessageBox | null>
  label: string
  text: string
  editable: boolean
  autoFocus: boolean
  change: (text: string) => void
  pressed: (event: KeyInput) => boolean
  submit: (event: Pick<KeyInput, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) => boolean
  paste: (files: File[]) => void
}

function TextBox({ ref, label, text, editable, autoFocus, change, pressed, submit, paste }: BoxProps) {
  const area = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => {
    const focus = () => area.current?.focus()
    return {
      focus,
      write: focus,
      toEnd: () => {
        focus()
        area.current?.setSelectionRange(area.current.value.length, area.current.value.length)
        area.current?.scrollTo({ top: area.current.scrollHeight })
      },
    }
  }, [])
  return (
    <InputGroupTextarea
      ref={area}
      aria-label={label}
      placeholder={label}
      className="max-h-72 min-h-12 px-4 pt-3.5 text-base md:text-base"
      value={text}
      readOnly={!editable}
      autoFocus={autoFocus}
      onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (pressed(event) || (event.key === "Enter" && submit(event))) event.preventDefault()
      }}
      onPaste={(event) => {
        const files = [...event.clipboardData.files]
        if (files.length === 0) return
        event.preventDefault()
        paste(files)
      }}
    />
  )
}

const VimBox = lazy(() =>
  import("./vim-box").catch((error: unknown) => {
    report(error)
    return { default: TextBox }
  }),
)

export function Box({ vim, ...props }: BoxProps & { vim: boolean }) {
  const plain = <TextBox {...props} />
  return vim ? (
    <Suspense fallback={plain}>
      <VimBox {...props} />
    </Suspense>
  ) : (
    plain
  )
}
