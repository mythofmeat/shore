import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { Markdown } from "@/components/markdown"
import { formatToolInput, toolSummary, type StepView } from "@/data/transcript"
import { ToolOutput } from "./tool-output"

type ToolView = Extract<StepView, { kind: "tool" }>

const statusOf = (step: StepView, live: boolean) => {
  if (step.kind === "tool" && step.error) return { status: "error" as const }
  return live && (step.kind === "thinking" || step.output === null) ? { status: "running" as const } : {}
}

function Thought({ step, live }: { step: Extract<StepView, { kind: "thinking" }>; live: boolean }) {
  const line = (
    <TraceLine {...statusOf(step, live)}>
      <TraceTitle>{live ? "Thinking" : step.redacted ? "Thought, kept private by the provider" : "Thought"}</TraceTitle>
    </TraceLine>
  )
  if (step.redacted) return line
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Markdown text={step.text} streaming={live} className="typeset-aside" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function Plain({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex flex-col gap-1 not-last:mb-3">
      <span className="text-xs">{label}</span>
      <CodeBlock size="sm" className="border-transparent bg-muted/60">
        <CodeBlockContent wrap>{children}</CodeBlockContent>
      </CodeBlock>
    </div>
  )
}

function Tool({ step, live }: { step: ToolView; live: boolean }) {
  const input = formatToolInput(step.input)
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine {...statusOf(step, live)}>
          <TraceTitle>{[step.name, toolSummary(step.input)].filter(Boolean).join(" ")}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {input === "" ? null : <Plain label="Asked for">{input}</Plain>}
        <ToolOutput step={step} />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function Step({ step, live }: { step: StepView; live: boolean }) {
  return step.kind === "thinking" ? <Thought step={step} live={live} /> : <Tool step={step} live={live} />
}

function summary(steps: StepView[]) {
  const tools = steps.filter((step) => step.kind === "tool").length
  const used = `${tools} tool${tools === 1 ? "" : "s"}`
  if (tools === 0) return "Thought"
  return tools === steps.length ? `Used ${used}` : `Thought and used ${used}`
}

export function Steps({ steps, live }: { steps: StepView[]; live: boolean }) {
  const latest = steps.at(-1)
  if (latest === undefined) return null
  if (steps.length === 1) {
    return (
      <Trace>
        <Step step={latest} live={live} />
      </Trace>
    )
  }
  const failed = steps.filter((step) => step.kind === "tool" && step.error).length
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine {...(live ? { status: "running" as const } : {})}>
            <TraceTitle>
              {live ? (latest.kind === "tool" ? `Using ${latest.name}` : "Thinking") : summary(steps)}
            </TraceTitle>
            {failed > 0 ? <TraceDescription>{failed} failed</TraceDescription> : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {steps.map((step) => (
              <Step key={step.key} step={step} live={live && step === latest} />
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
