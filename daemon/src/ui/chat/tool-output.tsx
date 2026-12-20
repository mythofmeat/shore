import { PictureView } from "@/components/picture"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import { toolPictures } from "@/data/pictures"
import { isChatLogTool, type StepView } from "@/data/transcript"
import { LogOutput } from "./log-output"

export function ToolOutput({ step }: { step: Extract<StepView, { kind: "tool" }> }) {
  const { name, output, error, images } = step
  if (output === null) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs">{error ? "Failed" : "Got back"}</span>
      <CodeBlock size="sm" className="border-transparent bg-muted/60">
        <CodeBlockContent wrap>
          {output === "" ? "Nothing" : !error && isChatLogTool(name) ? <LogOutput output={output} /> : output}
        </CodeBlockContent>
      </CodeBlock>
      {toolPictures(images, name).map((picture) => (
        <PictureView key={picture.name} picture={picture} />
      ))}
    </div>
  )
}
