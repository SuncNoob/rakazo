import { Plural, Trans } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { ThreadMessage } from "@rakazo/contracts";
import { formatCompactDuration } from "@rakazo/core";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@rakazo/ui-web/components/ui/collapsible";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Fragment, useEffect, useState } from "react";
import { toolStepCount, toolStepFailures } from "../lib/tool-activity-view";

type ToolStep = Extract<ThreadMessage["blocks"][number], { kind: "steps" }>["steps"][number];

/** While a run is live, only the most recent steps are listed so a long run does not push the chat down. */
export const LIVE_TOOL_STEP_WINDOW = 6;

export function ToolSteps({
  steps,
  currentIndex,
  limit,
}: {
  steps: readonly ToolStep[];
  currentIndex?: number;
  /** Show only the last `limit` steps, with a count of the earlier ones above them. */
  limit?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const hidden = !showAll && limit !== undefined && steps.length > limit ? steps.length - limit : 0;
  const shown = hidden > 0 ? steps.slice(hidden) : steps;
  return (
    <div className="space-y-0.5" data-testid="tool-rows">
      {hidden > 0 ? (
        <button
          type="button"
          className="cursor-pointer text-label leading-5 text-muted-foreground hover:text-foreground/75"
          data-testid="tool-rows-hidden"
          onClick={() => setShowAll(true)}
        >
          <Plural value={hidden} one="+# earlier step" other="+# earlier steps" />
        </button>
      ) : null}
      {shown.map((step, offset) => {
        const index = hidden + offset;
        const isCurrent = index === currentIndex;
        const failed = Boolean(step.error);
        // What the step did says more than the tool's name.
        const text = step.detail ?? step.label;
        return (
          <Fragment key={index}>
            {step.note ? (
              <div className="py-1 text-body-sm text-foreground/75" data-testid="tool-step-note">
                <ChatMarkdown>{step.note}</ChatMarkdown>
              </div>
            ) : null}
            <div className="flex min-w-0 items-center gap-2 leading-5">
              <span
                className={`text-label ${
                  isCurrent ? "text-warning" : failed ? "text-destructive" : "text-success"
                }`}
                style={{ animation: isCurrent ? "rkPulse 1.2s ease-in-out infinite" : undefined }}
              >
                {isCurrent ? "◷" : failed ? "✕" : "✓"}
              </span>
              <span
                className={`min-w-0 flex-1 truncate text-body-sm ${
                  isCurrent ? "text-foreground" : "text-muted-foreground"
                }`}
                title={text}
              >
                {text}
                {step.count > 1 ? ` ×${step.count}` : ""}
              </span>
            </div>
            {step.error ? (
              <div
                className="ps-5 text-label leading-5 break-words text-destructive"
                data-testid="tool-step-error"
              >
                {step.error}
              </div>
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}

/** Seconds since `startedAt`, ticking while the run is live. */
function useElapsed(startedAt: string | undefined, live: boolean): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live || !startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, startedAt]);
  const start = startedAt ? Date.parse(startedAt) : Number.NaN;
  const elapsed = Math.floor((now - start) / 1000) * 1000;
  return live && elapsed >= 1000 ? formatCompactDuration(elapsed) : null;
}

/**
 * The tool-activity card. It starts open while the run is live and folds when the run
 * ends. Keying by phase keeps manual toggles until the run changes phase.
 */
export function ToolActivityDisclosure(props: {
  live: boolean;
  stepCount: number;
  /** Steps that failed, counted in the header so a folded card still says so. */
  failedCount?: number;
  durationMs?: number;
  /** When the run began, for the running time shown while it works. */
  startedAt?: string;
  /** The step in progress, shown in the header while the card is folded. */
  current?: string;
  children: ReactNode;
}) {
  return <ToolActivityCard key={props.live ? "working" : "actions"} {...props} />;
}

function ToolActivityCard({
  live,
  stepCount,
  failedCount = 0,
  durationMs,
  startedAt,
  current,
  children,
}: Parameters<typeof ToolActivityDisclosure>[0]) {
  const [open, setOpen] = useState(live);
  const duration = formatCompactDuration(durationMs);
  const elapsed = useElapsed(startedAt, live);
  const toolCount = stepCount;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="tool-activity"
      data-live={live || undefined}
      className="group"
    >
      <CollapsibleTrigger
        className={`flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-md py-0.5 pe-1.5 text-body-sm font-medium outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
          live ? "text-foreground/75" : "text-muted-foreground"
        }`}
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className="transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        <span className="flex min-w-0 items-center gap-2">
          <span>{live ? <Trans>Working…</Trans> : <Trans>Done</Trans>}</span>
          <span>
            <Plural value={toolCount} one="# tool" other="# tools" />
          </span>
          {live ? (
            elapsed ? (
              <span className="tabular-nums">{elapsed}</span>
            ) : null
          ) : duration ? (
            <span>{duration}</span>
          ) : null}
          {failedCount > 0 ? (
            <span className="text-destructive" data-testid="tool-activity-failed">
              <Plural value={failedCount} one="# failed" other="# failed" />
            </span>
          ) : null}
          {live && !open && current ? (
            <span
              className="max-w-64 truncate font-normal text-muted-foreground"
              data-testid="tool-activity-current"
            >
              {current}
            </span>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <div className="ms-[7px] mt-0.5 border-s border-border ps-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A tools-only message: a plain muted line between messages, not a chat bubble.
 */
export function StandaloneToolActivity({
  live,
  steps,
  stepCount,
  durationMs,
  startedAt,
}: {
  live: boolean;
  steps: readonly ToolStep[];
  stepCount: number;
  durationMs?: number;
  startedAt?: string;
}) {
  return (
    <div className="flex justify-start" dir="ltr" data-testid="tool-activity-line">
      <div className="max-w-full min-w-0 ps-1">
        <ToolActivityDisclosure
          live={live}
          stepCount={stepCount}
          failedCount={toolStepFailures(steps)}
          durationMs={durationMs}
          startedAt={startedAt}
          current={steps.at(-1)?.detail ?? steps.at(-1)?.label}
        >
          <ToolSteps
            steps={steps}
            currentIndex={live ? steps.length - 1 : undefined}
            limit={live ? LIVE_TOOL_STEP_WINDOW : undefined}
          />
        </ToolActivityDisclosure>
      </div>
    </div>
  );
}

/** A bot message whose only visible blocks are tool cards: one slim line per card, no bubble. */
export function ToolOnlyNarration({
  blocks,
  live,
  startedAt,
}: {
  blocks: readonly ThreadMessage["blocks"][number][];
  live: boolean;
  startedAt?: string;
}) {
  return (
    <>
      {blocks.map((block, i) =>
        block.kind === "steps" ? (
          <StandaloneToolActivity
            key={i}
            live={live}
            steps={block.steps}
            stepCount={toolStepCount(block.steps)}
            durationMs={block.durationMs}
            startedAt={startedAt}
          />
        ) : null,
      )}
    </>
  );
}
