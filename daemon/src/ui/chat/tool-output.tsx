import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import type { StepView } from "@/data/transcript"

export function ToolOutput({ step }: { step: Extract<StepView, { kind: "tool" }> }) {
  if (step.output === null) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs">{step.error ? "Failed" : "Got back"}</span>
      <CodeBlock size="sm" className="border-transparent bg-muted/60">
        <CodeBlockContent wrap>{step.output === "" ? "Nothing" : step.output}</CodeBlockContent>
      </CodeBlock>
    </div>
  )
}
