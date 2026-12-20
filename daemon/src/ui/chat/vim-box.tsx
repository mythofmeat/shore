import { VimEditor } from "@/data/vim"
import type { BoxProps } from "./box"

const enter = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }

export default function VimBox({ ref, label, text, editable, autoFocus, change, pressed, submit, paste }: BoxProps) {
  return (
    <div data-slot="input-group-control" className="w-full px-4 pt-3 vim-box">
      <VimEditor
        ref={ref}
        text={text}
        label={label}
        placeholder={label}
        editable={editable}
        autoFocus={autoFocus && editable}
        change={change}
        paste={paste}
        pressed={(event) => event.key !== "Escape" && pressed(event)}
        escaped={pressed}
        submit={(mod) => submit({ ...enter, ctrlKey: mod })}
      />
    </div>
  )
}
