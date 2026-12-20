import { FileIcon, XIcon } from "lucide-react"
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment"
import { isPicture } from "@/data/sending"
import type { ImageUpload } from "@/data/types"

export function Attachments({ files, remove }: { files: ImageUpload[]; remove: (index: number) => void }) {
  if (files.length === 0) return null
  return (
    <AttachmentGroup className="w-full px-3 pt-3">
      {files.map((file, index) => (
        <Attachment key={index} size="sm">
          <AttachmentMedia variant={isPicture(file) ? "image" : "icon"}>
            {isPicture(file) ? (
              <img src={`data:${file.mime_type ?? "image/png"};base64,${file.data}`} alt="" />
            ) : (
              <FileIcon />
            )}
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle>{file.filename}</AttachmentTitle>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction aria-label={`Remove ${file.filename}`} onClick={() => remove(index)}>
              <XIcon />
            </AttachmentAction>
          </AttachmentActions>
        </Attachment>
      ))}
    </AttachmentGroup>
  )
}
