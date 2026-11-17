import type { MessageBlock } from "@rakazo/contracts";
import { appendToolCallSegment } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { toolStepDetail } from "./pi-runtime-tools.js";
import type { RunContext } from "./run-context.js";
import { flushPendingTools, noteToolFailure } from "./run-progress.js";
import { toolFailureLine } from "./tool-completion-audit.js";

type State = Pick<RunContext["state"], "reply" | "toolSteps" | "toolFailures">;

function state(): State {
  return {
    reply: { messageSegments: [], pendingTools: [], currentTextSegment: "" } as never,
    toolSteps: new Map(),
    toolFailures: new Map(),
  };
}

const steps = (blocks: MessageBlock[]) =>
  blocks.flatMap((block) => (block.kind === "steps" ? block.steps : []));

describe("what a step did", () => {
  it("keeps the line that says what a call acted on", () => {
    expect(toolStepDetail("shell", { command: "uname  -sr\n" })).toBe("Running: uname -sr");
    expect(toolStepDetail("read_file", { path: "out/report.md" })).toBe("Reading out/report.md");
    expect(toolStepDetail("web_search", { query: "ubuntu 24.04 kernel" })).toBe(
      "Searching the web: ubuntu 24.04 kernel",
    );
  });

  it("keeps nothing when the line would only name the tool again", () => {
    expect(toolStepDetail("save_event", {})).toBeUndefined();
  });
});

describe("why a step failed", () => {
  const base = { name: "shell", executionId: "call-1", durationMs: 5 };

  it("is the first line of the error, without the secrets the run holds", () => {
    expect(
      toolFailureLine(
        { ...base, error: new Error("The computer gateway could not be reached\n  at x") },
        [],
      ),
    ).toBe("The computer gateway could not be reached");
    expect(
      toolFailureLine({ ...base, error: new Error("bad key sk-secret-1") }, ["sk-secret-1"]),
    ).not.toContain("sk-secret-1");
  });

  it("counts a command that ran and exited non-zero, with the first thing it said", () => {
    expect(
      toolFailureLine({ ...base, result: { stdout: "py ok\n", stderr: "boom\nmore", code: 1 } }),
    ).toBe("exit code 1: boom");
    expect(toolFailureLine({ ...base, result: { stdout: "", stderr: "", code: 3 } })).toBe(
      "exit code 3",
    );
  });

  it("is nothing for a call that worked or only paused for an answer", () => {
    expect(
      toolFailureLine({ ...base, result: { stdout: "ok", stderr: "", code: 0 } }),
    ).toBeUndefined();
    expect(toolFailureLine({ ...base, result: "done" })).toBeUndefined();
    expect(toolFailureLine({ ...base, error: new Error("waiting"), paused: true })).toBeUndefined();
  });
});

describe("a failure reaches its step", () => {
  it("while the step still waits for the sentence before it to end", () => {
    const run = state();
    run.toolSteps.set("call-1", { names: ["shell"], detail: "Running: make" });
    run.reply.pendingTools.push({ name: "shell", executionId: "call-1", detail: "Running: make" });
    noteToolFailure(run, "call-1", "exit code 2: no rule");
    flushPendingTools(run.reply);
    expect(steps(run.reply.messageSegments)).toEqual([
      { label: "Shell", count: 1, detail: "Running: make", error: "exit code 2: no rule" },
    ]);
  });

  it("after the step is already listed", () => {
    const run = state();
    run.toolSteps.set("call-1", { names: ["shell"], detail: "Running: make" });
    run.reply.messageSegments = appendToolCallSegment([], "shell", { detail: "Running: make" });
    noteToolFailure(run, "call-1", "exit code 2");
    expect(steps(run.reply.messageSegments)).toEqual([
      { label: "Shell", count: 1, detail: "Running: make", error: "exit code 2" },
    ]);
  });

  it("and is kept for a call whose event has not been handled yet", () => {
    const run = state();
    noteToolFailure(run, "call-9", "timed out");
    expect(run.toolFailures.get("call-9")).toBe("timed out");
    expect(run.reply.messageSegments).toEqual([]);
  });
});
