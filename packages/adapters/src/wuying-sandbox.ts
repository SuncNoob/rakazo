import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type {
  AdapterContext,
  CommandRequest,
  ComputerAction,
  ComputerActionRequest,
  ComputerFileEntry,
  ComputerInput,
  ComputerObservation,
  ComputerRef,
  ControlLeaseRef,
  PortableFile,
  ProcessEvent,
  SandboxProvider,
  ScreenRequest,
  ScreenSession,
  WorkspaceDirectoryRequest,
  WorkspaceExportLimits,
} from "@rakazo/adapter-kit";
import {
  SandboxUnavailableError,
  SandboxUnresponsiveError,
  WorkspaceTooLargeError,
} from "@rakazo/adapter-kit";
import {
  abortableDelay,
  attachmentScreenUploadName,
  boundedSandboxCommandTimeoutMs,
  isRetryableError,
} from "@rakazo/core";
import { boundedComputerActions, computerObservation } from "./computer-support.js";
import { normalizeDesktopWorkspacePath } from "./desktop-sandbox-paths.js";
import { McpSession } from "./mcp-transport.js";
import { sandboxNotFoundError } from "./sandbox-errors.js";
import { withAbort } from "./web-ssrf.js";
import { shouldSkipPortableWorkspaceFile } from "./workspace-save-policy.js";
import type { WuyingControlPlane } from "./wuying-openapi.js";
import { WuyingOpenApi } from "./wuying-openapi.js";
import type { WuyingLaunch, WuyingPlatform } from "./wuying-platform.js";
import { linuxDesktop, WUYING_SURVEYED_PROGRAMS, windowsDesktop } from "./wuying-platform.js";

/** The tool namespace the desktop's MCP gateway serves its native system tools under. */
const SYSTEM_TOOLS = "wuying-system-tool__";
const GATEWAY_RECONNECT_MS = 500;
/** How long a refused connection is retried. Nothing reached the desktop, so retrying is safe. */
const GATEWAY_CONNECT_WAIT_MS = 10_000;
// Wuying reports a desktop Running while it is still starting the gateway inside it.
const GATEWAY_START_WAIT_MS = 180_000;
const GATEWAY_WAIT_MS = 30_000;
const GATEWAY_POLL_MS = 3_000;
// Only reads can be replayed after a lost response; commands and input may have already run.
const RECONNECTABLE_TOOLS = new Set([
  "env_get",
  "fs_info",
  "fs_list",
  "fs_read",
  "screen_capture",
  "cursor_position",
  "window_active",
  "window_list",
]);

function gatewayCanReconnect(error: unknown) {
  if (error instanceof StreamableHTTPError)
    return error.code === 404 || isRetryableError({ status: error.code });
  if (error instanceof McpError)
    return error.code === ErrorCode.ConnectionClosed || error.code === ErrorCode.RequestTimeout;
  return error instanceof TypeError;
}

const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 120_000;
const POLL_MS = 3_000;
// The gateway's response budget: reads of at most 32 KiB, command output of at most 16 KiB and
// commands of at most one minute per call. A foreground command stops short of that minute, so
// the gateway's own timeout answers before the MCP client's 60-second one closes the connection.
const READ_CHUNK_BYTES = 32 * 1024;
/** Reads in flight at once: one piece a call makes a file a round trip per 32 KiB otherwise. */
const READ_PARALLEL = 8;
/** Files a save reads ahead of its caller, and the most bytes it holds for them. */
const READ_AHEAD_FILES = 8;
const READ_AHEAD_BYTES = 32 * 1024 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const LIST_LIMIT = 1_000;
const OUTPUT_LIMIT = 16 * 1024;
/**
 * Bytes per gateway write. The gateway refuses arguments much past 250 KiB ("request complexity/size
 * budget"), so a larger file goes in pieces of this size.
 */
const WRITE_CHUNK_BYTES = 192 * 1024;
/** Pieces sent at once. Each is its own file, so they need no order. */
const WRITE_PARALLEL = 4;
/** Written in pieces, a file can be larger than one read allows; above any attachment limit. */
const MAX_WRITE_BYTES = 128 * 1024 * 1024;
const MAX_COMMAND_MS = 50_000;
/** How long one look at the desktop's system and programs serves the tasks starting after it. */
const SURVEY_KEEP_MS = 30_000;
const SURVEY_TIMEOUT_MS = 20_000;
const RUN_POLL_MS = 1_000;
/** Output a background command may stream per stream before the rest is dropped. */
const MAX_STREAM_BYTES = 8 * 1024 * 1024;
const HOME_KEY = /^[A-Za-z0-9_-]+$/;
/**
 * The gateway reports no executable bit, and Windows has none, so each home records which of its
 * files carry one.
 */
const EXECUTABLES_FILE = ".rakazo-executables.json";

/** Runs at most `limit` of the tasks given to it at once; the rest wait their turn. */
function lanes(limit: number) {
  let free = limit;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/** A tool the gateway ran and refused, with the gateway's error code such as `not_found`. */
export class WuyingToolError extends Error {
  constructor(
    readonly tool: string,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "WuyingToolError";
  }
}

export interface WuyingToolResult {
  data: unknown;
  images: { data: string; mimeType: string }[];
}

/** Calls one native system tool on the desktop, such as `process_exec` or `screen_capture`. */
export interface WuyingDesktopTools {
  call(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<WuyingToolResult>;
}

export interface WuyingSandboxOptions {
  accessKeyId: string;
  accessKeySecret: string;
  regionId?: string;
  desktopId: string;
  endUserId: string;
  mcpUrl: string;
  mcpToken: string;
  /** Whether another running computer still uses this desktop. */
  referenceInUse?: (computer: ComputerRef) => Promise<boolean>;
}

export function describeWuyingSandbox() {
  return {
    id: "wuying",
    contractVersion: "1",
    adapterVersion: "0.1.0",
    capabilities: {
      graphical: true,
      pty: false,
      snapshots: false,
      takeover: true,
      persistentHome: true,
      multiScreen: false,
    },
  };
}

/** What the gateway's answer to one tool call means: the tool's data, or a refusal. */
export function wuyingToolResult(tool: string, result: CallToolResult): WuyingToolResult {
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .flatMap((item) => (item.type === "text" ? [item.text] : []))
    .join("\n")
    .trim();
  const structured = result.structuredContent as
    | { data?: unknown; error?: { code?: string; message?: string } }
    | undefined;
  // The gateway marks a command that exited non-zero or ran out of time as an error. The command
  // still ran, and its output and exit code are the answer.
  const ran =
    tool === "process_exec" &&
    !structured?.error &&
    typeof (structured?.data as { status?: unknown } | undefined)?.status === "string";
  if (structured?.error || (result.isError && !ran)) {
    // Transport and gateway errors can echo the bearer token. Preserve only the error
    // kind needed for file existence checks, never an untrusted message or response body.
    const code = structured?.error?.code === "not_found" ? "not_found" : undefined;
    throw new WuyingToolError(tool, code, `${tool} failed`);
  }
  return {
    data: structured?.data ?? parseData(text),
    images: content.flatMap((item) =>
      item.type === "image" ? [{ data: item.data, mimeType: item.mimeType }] : [],
    ),
  };
}

/** One MCP session to the desktop's gateway, opened on first use and reopened after a failure. */
export class WuyingMcpTools implements WuyingDesktopTools {
  private session?: Promise<McpSession>;

  constructor(private readonly options: { url: string; token: string }) {}

  async call(tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    return wuyingToolResult(tool, await this.request(tool, args, signal));
  }

  private async request(tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const pending = this.connect(signal);
      let session: McpSession | undefined;
      try {
        session = await pending;
        return await session.callTool(`${SYSTEM_TOOLS}${tool}`, args, { signal });
      } catch (error) {
        const broken = gatewayCanReconnect(error);
        // Every bot's calls share the connection, so one cancelled or refused call keeps it.
        if (session && broken) {
          // Another failed call may have already replaced this connection.
          if (this.session === pending) this.session = undefined;
          void session.close();
        }
        signal.throwIfAborted();
        const retry = session
          ? attempt === 0 && RECONNECTABLE_TOOLS.has(tool)
          : Date.now() - started < GATEWAY_CONNECT_WAIT_MS;
        if (broken && retry) {
          await abortableDelay(Math.min(GATEWAY_RECONNECT_MS * 2 ** attempt, 4_000), signal);
          continue;
        }
        throw new SandboxUnresponsiveError(
          session
            ? `The computer did not answer ${tool}`
            : "The computer gateway could not be reached",
        );
      }
    }
  }

  private connect(signal: AbortSignal) {
    this.session ??= (async () => {
      const session = new McpSession({ name: "rakazo-wuying" });
      await session.connectRemote({
        url: this.options.url,
        headerPolicy: { headers: { Authorization: `Bearer ${this.options.token}` } },
        signal,
      });
      return session;
    })();
    const pending = this.session;
    pending.catch(() => {
      if (this.session === pending) this.session = undefined;
    });
    return pending;
  }
}

/**
 * Which OS the desktop runs, from the home folder its gateway reports: Windows sets USERPROFILE
 * to a drive path, Linux sets HOME to an absolute one.
 */
export async function detectWuyingPlatform(
  tools: WuyingDesktopTools,
  signal: AbortSignal,
): Promise<WuyingPlatform> {
  // A variable that is not set comes back with no value.
  const variable = async (name: string) => {
    const { data } = await tools.call("env_get", { name }, signal);
    const value = (data as { value?: unknown } | undefined)?.value;
    return typeof value === "string" ? value : "";
  };
  const profile = await variable("USERPROFILE");
  if (/^[A-Za-z]:\\/.test(profile)) return windowsDesktop(profile.replace(/\\+$/, ""));
  const home = await variable("HOME");
  if (home.startsWith("/")) {
    const shell = await variable("SHELL");
    return linuxDesktop(home.replace(/\/+$/, ""), shell.startsWith("/") ? shell : "/bin/sh");
  }
  throw new Error("The computer has no home folder");
}

/** What a desktop runs and which common programs a command finds on it. */
export interface WuyingSurvey {
  system: string;
  programs: Record<string, string | null>;
}

/**
 * Reads a survey's `name=value` lines. Shared desktops run everyone's commands as one account, so
 * what a program prints about itself is not trusted with a place in another bot's instructions:
 * only its version number is kept, and the system's name only in plain characters.
 */
export function parseWuyingSurvey(stdout: string): WuyingSurvey | undefined {
  const lines = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0) lines.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  const system = (lines.get("system") ?? "")
    .replace(/[^\w .,()/+-]/g, "")
    .slice(0, 80)
    .trim();
  if (!system) return undefined;
  const programs: Record<string, string | null> = {};
  for (const name of WUYING_SURVEYED_PROGRAMS) {
    const found = lines.get(name);
    if (found === undefined) continue;
    programs[name] = found ? (/\d+(?:\.\d+){1,3}/.exec(found)?.[0] ?? "") : null;
  }
  return { system, programs };
}

function sha256(content: Uint8Array) {
  return createHash("sha256").update(content).digest("hex");
}

function parseData(text: string): unknown {
  try {
    return (JSON.parse(text) as { data?: unknown }).data;
  } catch {
    return undefined;
  }
}

interface ScreenScale {
  x: number;
  y: number;
}

interface PointerDown {
  x: number;
  y: number;
  button: "left" | "right";
}

/**
 * A bot computer on one Wuying cloud desktop. The ECD control plane powers it on and off and
 * issues screen logins; commands, files, screen and input go through the desktop's MCP gateway.
 * The desktop's disk persists, so each computer's home is a folder under the user's home folder.
 * The desktop runs Windows or Linux; what differs between them is its `WuyingPlatform`.
 */
export class WuyingSandboxProvider implements SandboxProvider {
  private platform?: Promise<WuyingPlatform>;
  private readonly scales = new Map<string, ScreenScale>();
  private readonly pointers = new Map<string, PointerDown>();
  /** Shared by every read of this desktop, so a save and a download together stay within it. */
  private readonly reading = lanes(READ_PARALLEL);
  /** The look at the desktop's system and programs under way or last finished, and when it began. */
  private survey?: { at: number; found: Promise<WuyingSurvey | undefined> };
  private lastSurvey?: WuyingSurvey;
  /** How to stop each background command still running, by the run that started it. */
  private readonly runWork = new Map<string, Set<(signal: AbortSignal) => Promise<void>>>();

  constructor(
    private readonly options: Pick<
      WuyingSandboxOptions,
      "desktopId" | "endUserId" | "referenceInUse"
    > & {
      regionId: string;
    },
    private readonly control: WuyingControlPlane,
    private readonly tools: WuyingDesktopTools,
  ) {}

  static fromOptions(options: WuyingSandboxOptions) {
    const regionId = options.regionId?.trim() || "cn-hangzhou";
    return new WuyingSandboxProvider(
      {
        desktopId: options.desktopId,
        endUserId: options.endUserId,
        regionId,
        referenceInUse: options.referenceInUse,
      },
      new WuyingOpenApi({
        accessKeyId: options.accessKeyId,
        accessKeySecret: options.accessKeySecret,
        regionId,
      }),
      new WuyingMcpTools({ url: options.mcpUrl, token: options.mcpToken }),
    );
  }

  describe() {
    return describeWuyingSandbox();
  }

  billsWhileRunning() {
    return true;
  }

  async provision(
    request: { botId: string; homePath: string; providerRef?: string },
    context: AdapterContext,
  ): Promise<ComputerRef> {
    if (!HOME_KEY.test(request.botId)) throw new Error("computer home key is not portable");
    const started = await this.ensureRunning(context.signal);
    await this.waitForGateway(started ? GATEWAY_START_WAIT_MS : GATEWAY_WAIT_MS, context.signal);
    const home = await this.home(request.botId, context.signal);
    const existed = await this.exists(home, context.signal);
    return {
      id: this.options.desktopId,
      botId: request.botId,
      kind: "wuying",
      providerRef: this.options.desktopId,
      // A reference to another desktop (the configured one changed) starts over in this one.
      fresh:
        !existed ||
        (request.providerRef !== undefined && request.providerRef !== this.options.desktopId),
      started,
    };
  }

  /** Every command, short or long, ends with its execute call, so nothing outlives a run. */
  async inspectBackgroundWork(): Promise<"idle"> {
    return "idle";
  }

  async cancelRunWork(
    _computer: ComputerRef,
    _computerId: string,
    runId: string,
    context: AdapterContext,
  ) {
    const stops = this.runWork.get(runId);
    if (!stops) return;
    await Promise.all([...stops].map((stop) => stop(context.signal)));
  }

  ownsReference(computer: Pick<ComputerRef, "kind" | "providerRef">) {
    return computer.kind === "wuying" && computer.providerRef === this.options.desktopId;
  }

  async isRunning(computer: ComputerRef, context: AdapterContext) {
    if (computer.providerRef !== this.options.desktopId) return false;
    return (await this.control.desktopStatus(this.options.desktopId, context.signal)) === "Running";
  }

  async isStopped(computer: ComputerRef, context: AdapterContext) {
    if (computer.providerRef !== this.options.desktopId) return false;
    return (await this.control.desktopStatus(this.options.desktopId, context.signal)) === "Stopped";
  }

  async prepare(computer: ComputerRef, context: AdapterContext) {
    await this.mkdirs(await this.home(computer.botId, context.signal), context.signal);
  }

  async environment(computer: ComputerRef, context: AdapterContext) {
    const desktop = await this.desktop(context.signal);
    const home = await this.home(computer.botId, context.signal);
    return {
      platform: desktop.os,
      home,
      shell: desktop.shell,
      ...(await this.surveyed(desktop, context.signal)),
    };
  }

  /**
   * What the desktop runs and which common programs it has, looked at again for a task that
   * starts a while after the last look. A caller that stops waiting gets the last one seen.
   */
  private async surveyed(desktop: WuyingPlatform, signal: AbortSignal) {
    if (!this.survey || Date.now() - this.survey.at > SURVEY_KEEP_MS) {
      const found = this.tools
        .call(
          "process_exec",
          { ...desktop.survey(), output_limit: OUTPUT_LIMIT, timeout_ms: SURVEY_TIMEOUT_MS },
          // Its own limit, not the caller's: tasks starting meanwhile share this look.
          AbortSignal.timeout(SURVEY_TIMEOUT_MS + 5_000),
        )
        .then(({ data }) => parseWuyingSurvey((data as { stdout?: string })?.stdout ?? ""))
        .catch(() => undefined);
      this.survey = { at: Date.now(), found };
      void found.then((survey) => {
        if (survey) this.lastSurvey = survey;
      });
    }
    return (await withAbort(this.survey.found, signal).catch(() => undefined)) ?? this.lastSurvey;
  }

  async workspaceDirectories(
    computer: ComputerRef,
    request: WorkspaceDirectoryRequest,
    context: AdapterContext,
  ): Promise<string[]> {
    if (request.action === "ensure") {
      for (const directory of request.paths) {
        await this.mkdirs(await this.target(computer, directory, context.signal), context.signal);
      }
      return [];
    }
    const parents = request.action === "list" ? ["bots", ".browser-profiles"] : [request.parent];
    const desktop = await this.desktop(context.signal);
    const entries: string[] = [];
    for (const parent of parents) {
      if (parent !== "bots" && parent !== ".browser-profiles")
        throw new Error("Path escapes the computer workspace");
      const directory = await this.target(computer, parent, context.signal);
      if (!(await this.exists(directory, context.signal))) continue;
      if (request.action === "list") {
        for (const entry of await this.list(directory, context.signal))
          entries.push(`${parent}/${entry.name}`);
        continue;
      }
      const pattern = parent === "bots" ? /^[A-Za-z0-9_-]+$/ : /^chromium-bot-[0-9a-f]{32}$/;
      if (request.names.some((name) => !pattern.test(name)))
        throw new Error("Path escapes the computer workspace");
      for (const name of request.names) {
        await this.tools.call(
          "fs_delete",
          { path: desktop.join(directory, name), recursive: true },
          context.signal,
        );
      }
    }
    return entries;
  }

  async *execute(
    computer: ComputerRef,
    request: CommandRequest,
    context: AdapterContext,
  ): AsyncIterable<ProcessEvent> {
    const { program, args, env } = (await this.desktop(context.signal)).command(request);
    const cwd = request.cwd
      ? await this.target(computer, request.cwd, context.signal)
      : await this.home(computer.botId, context.signal);
    await this.mkdirs(cwd, context.signal);
    const timeoutMs = boundedSandboxCommandTimeoutMs(request.timeoutMs);
    if (timeoutMs > MAX_COMMAND_MS) {
      yield* this.executeInBackground({ program, args, cwd, env, timeoutMs }, context);
      return;
    }
    const { data } = await this.tools.call(
      "process_exec",
      {
        program,
        args,
        cwd,
        env,
        output_limit: OUTPUT_LIMIT,
        timeout_ms: timeoutMs,
      },
      context.signal,
    );
    const result = data as {
      stdout?: string;
      stderr?: string;
      exit_code?: number | null;
      status?: string;
      truncated?: boolean;
    };
    if (result.stdout) yield { type: "stdout", data: result.stdout };
    if (result.stderr) yield { type: "stderr", data: result.stderr };
    if (result.truncated) yield { type: "stderr", data: "\n[output truncated at 16 KiB]\n" };
    if (result.status === "timed_out" || result.status === "timeout") {
      yield { type: "stderr", data: "command timed out" };
      yield { type: "exit", code: 124 };
      return;
    }
    yield { type: "exit", code: typeof result.exit_code === "number" ? result.exit_code : 1 };
  }

  /**
   * A command allowed more than the gateway's one-minute call runs detached: its output goes to
   * files that are read back every second, which also streams it while it runs.
   */
  private async *executeInBackground(
    command: {
      program: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      timeoutMs: number;
    },
    context: AdapterContext,
  ): AsyncIterable<ProcessEvent> {
    const { signal } = context;
    const desktop = await this.desktop(signal);
    const dir = this.runDir(desktop);
    const paths = {
      dir,
      cwd: command.cwd,
      out: desktop.join(dir, "stdout"),
      err: desktop.join(dir, "stderr"),
      exit: desktop.join(dir, "exit"),
    };
    await this.mkdirs(dir, signal);
    const launch = desktop.background(command.program, command.args, paths);
    const appId = await this.start(
      desktop,
      dir,
      launch,
      { cwd: command.cwd, env: command.env },
      signal,
    );
    if (!appId) throw new SandboxUnresponsiveError("The computer did not start the command");
    const stop = async (stopSignal: AbortSignal) => {
      await this.tools
        .call("app_stop", { app_id: appId, force: true }, stopSignal)
        .catch(() => undefined);
      if (launch.stop) await this.script(launch.stop, stopSignal).catch(() => undefined);
    };
    const runId = context.runId;
    if (runId) {
      const stops = this.runWork.get(runId) ?? new Set();
      stops.add(stop);
      this.runWork.set(runId, stops);
    }
    const streams = {
      stdout: { path: paths.out, offset: 0, decoder: new TextDecoder() },
      stderr: { path: paths.err, offset: 0, decoder: new TextDecoder() },
    };
    const drain = async function* (
      this: WuyingSandboxProvider,
      final: boolean,
    ): AsyncIterable<ProcessEvent> {
      for (const type of ["stdout", "stderr"] as const) {
        const stream = streams[type];
        let text = "";
        while (stream.offset < MAX_STREAM_BYTES) {
          const chunk = await this.readChunk(stream.path, stream.offset, signal);
          if (!chunk.length) break;
          stream.offset += chunk.length;
          text += stream.decoder.decode(chunk, { stream: true });
          if (chunk.length < READ_CHUNK_BYTES) break;
        }
        if (final) text += stream.decoder.decode();
        if (text) yield { type, data: text };
      }
    };
    const deadline = Date.now() + command.timeoutMs;
    let finished = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        const exited = await this.exists(paths.exit, signal);
        yield* drain.call(this, exited);
        if (exited) {
          finished = true;
          const code = Number.parseInt(
            Buffer.from(await this.readChunk(paths.exit, 0, signal)).toString("utf8"),
            10,
          );
          if (
            streams.stdout.offset >= MAX_STREAM_BYTES ||
            streams.stderr.offset >= MAX_STREAM_BYTES
          )
            yield { type: "stderr", data: "\n[output truncated at 8 MiB]\n" };
          yield { type: "exit", code: Number.isSafeInteger(code) ? code : 1 };
          return;
        }
        if (Date.now() >= deadline) {
          yield { type: "stderr", data: "command timed out" };
          yield { type: "exit", code: 124 };
          return;
        }
        await sleep(RUN_POLL_MS, undefined, { signal });
      }
    } finally {
      if (runId) this.runWork.get(runId)?.delete(stop);
      // Stopping and cleanup must not use the run's signal, which may be what ended it.
      const cleanup = AbortSignal.timeout(15_000);
      if (!finished) await stop(cleanup);
      await this.tools
        .call("fs_delete", { path: dir, recursive: true }, cleanup)
        .catch(() => undefined);
    }
  }

  /** Writes a launch's files into its run folder and starts its program out of sight. */
  private async start(
    desktop: WuyingPlatform,
    dir: string,
    launch: WuyingLaunch,
    options: { cwd?: string; env?: Record<string, string> },
    signal: AbortSignal,
  ) {
    for (const file of launch.files) {
      await this.tools.call(
        "fs_write",
        { path: desktop.join(dir, file.name), data: file.data, encoding: "utf8", overwrite: true },
        signal,
      );
    }
    const { data } = await this.tools.call(
      "app_start",
      { program: launch.program, args: launch.args, ...options },
      signal,
    );
    return (data as { app_id?: string }).app_id;
  }

  /**
   * The gateway presses one key per call and releases it before the next, so a chord goes to
   * the desktop's own key sender, which marks the run folder once the keys are sent.
   */
  private async sendChord(chord: string, signal: AbortSignal) {
    const desktop = await this.desktop(signal);
    const dir = this.runDir(desktop);
    const done = desktop.join(dir, "done");
    await this.mkdirs(dir, signal);
    try {
      await this.start(desktop, dir, desktop.chord(chord, { dir, done }), {}, signal);
      const deadline = Date.now() + 10_000;
      while (!(await this.exists(done, signal))) {
        if (Date.now() >= deadline) throw new SandboxUnresponsiveError("The keys were not sent");
        await sleep(200, undefined, { signal });
      }
    } finally {
      await this.tools
        .call("fs_delete", { path: dir, recursive: true }, AbortSignal.timeout(15_000))
        .catch(() => undefined);
    }
  }

  /** Up to one gateway read of a file from an offset; a file not written yet reads as empty. */
  private async readChunk(path: string, offset: number, signal: AbortSignal) {
    try {
      const { data } = await this.tools.call(
        "fs_read",
        { path, encoding: "base64", offset, max_bytes: READ_CHUNK_BYTES },
        signal,
      );
      return Buffer.from((data as { data?: string }).data ?? "", "base64");
    } catch (error) {
      if (error instanceof WuyingToolError && error.code === "not_found") return Buffer.alloc(0);
      throw error;
    }
  }

  /**
   * The Web SDK in the app's own page draws the screen, so the session is a `wuying:` reference
   * the app turns into that page. The login code inside it works once and expires in minutes.
   */
  async connectScreen(
    computer: ComputerRef,
    _request: ScreenRequest,
    context: AdapterContext,
  ): Promise<ScreenSession> {
    if (computer.providerRef !== this.options.desktopId) return this.noScreen();
    const authCode = await this.control.authCode(this.options.endUserId, context.signal);
    const url = new URL("wuying://desktop");
    url.searchParams.set("desktop_id", this.options.desktopId);
    url.searchParams.set("region_id", this.options.regionId);
    url.searchParams.set("auth_code", authCode);
    return { url: url.toString(), mimeType: "text/html", close: async () => undefined };
  }

  async sendInput(
    computer: ComputerRef,
    input: ComputerInput,
    _lease: ControlLeaseRef,
    context: AdapterContext,
  ) {
    await this.apply(computer, input, context.signal);
  }

  async observe(computer: ComputerRef, context: AdapterContext): Promise<ComputerObservation> {
    const [capture, cursor, active] = await Promise.all([
      this.tools.call("screen_capture", {}, context.signal),
      this.tools.call("cursor_position", {}, context.signal).catch(() => undefined),
      this.tools.call("window_active", {}, context.signal).catch(() => undefined),
    ]);
    const image = capture.images[0];
    const info = capture.data as {
      image?: { width?: number; height?: number };
      source?: { width?: number; height?: number };
    };
    if (!image) throw new SandboxUnresponsiveError("The computer returned no screenshot");
    const width = info.image?.width ?? info.source?.width ?? 1;
    const height = info.image?.height ?? info.source?.height ?? 1;
    // The preview may be scaled down; actions arrive in its coordinates and map back here.
    const scale = {
      x: (info.source?.width ?? width) / width,
      y: (info.source?.height ?? height) / height,
    };
    this.scales.set(computer.providerRef, scale);
    const point = cursor?.data as { x?: number; y?: number } | undefined;
    const window = active?.data as { window_id?: string; title?: string } | undefined;
    return computerObservation(Uint8Array.from(Buffer.from(image.data, "base64")), {
      mimeType: image.mimeType === "image/png" ? "image/png" : "image/jpeg",
      width,
      height,
      ...(typeof point?.x === "number" && typeof point.y === "number"
        ? { cursor: { x: Math.round(point.x / scale.x), y: Math.round(point.y / scale.y) } }
        : {}),
      ...(window?.window_id
        ? {
            activeWindow: {
              id: window.window_id,
              ...(window.title ? { title: window.title } : {}),
            },
          }
        : {}),
    });
  }

  async act(computer: ComputerRef, request: ComputerActionRequest, context: AdapterContext) {
    const actions = boundedComputerActions(request.actions);
    for (const action of actions) await this.apply(computer, action, context.signal);
    if (request.observe === false) return { completed: actions.length };
    if (request.settleMs) await sleep(Math.min(request.settleMs, 5_000), undefined, context);
    return { completed: actions.length, observation: await this.observe(computer, context) };
  }

  async listFiles(
    computer: ComputerRef,
    directory: string,
    context: AdapterContext,
  ): Promise<ComputerFileEntry[]> {
    const { os } = await this.desktop(context.signal);
    const relative = normalizeDesktopWorkspacePath(directory, os);
    const target = await this.target(computer, relative, context.signal);
    const executables = await this.executables(computer, context.signal);
    return (await this.list(target, context.signal)).flatMap((entry) => {
      if (!relative && entry.name === EXECUTABLES_FILE) return [];
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      return [
        {
          path,
          kind: entry.kind,
          size: entry.size,
          ...(entry.kind === "file" && executables.has(path) ? { executable: true } : {}),
        },
      ];
    });
  }

  async readFile(
    computer: ComputerRef,
    filePath: string,
    context: AdapterContext,
    options?: { maxBytes?: number },
  ) {
    const target = await this.target(computer, filePath, context.signal);
    const limit = Math.min(options?.maxBytes ?? MAX_FILE_BYTES, MAX_FILE_BYTES);
    const piece = (offset: number, signal: AbortSignal) =>
      this.reading(async () => {
        signal.throwIfAborted();
        const { data } = await this.tools.call(
          "fs_read",
          { path: target, encoding: "base64", offset, max_bytes: READ_CHUNK_BYTES },
          signal,
        );
        const read = data as { data?: string; size?: number; truncated?: boolean };
        if ((read.size ?? 0) > limit) throw new Error(`computer file exceeds ${limit} bytes`);
        return {
          bytes: Buffer.from(read.data ?? "", "base64"),
          size: read.size ?? 0,
          more: read.truncated === true,
        };
      });
    let last = await piece(0, context.signal);
    const pieces = [last.bytes];
    let offset = last.bytes.length;
    if (last.more && offset > 0 && last.size > offset) {
      // The size is known now, so the rest is asked for together rather than a piece a round trip.
      const offsets: number[] = [];
      for (let at = offset; at < last.size; at += READ_CHUNK_BYTES) offsets.push(at);
      const stop = new AbortController();
      const signal = AbortSignal.any([context.signal, stop.signal]);
      const rest = await Promise.all(offsets.map((at) => piece(at, signal))).catch(
        (error: unknown) => {
          stop.abort();
          throw error;
        },
      );
      for (const next of rest) {
        pieces.push(next.bytes);
        offset += next.bytes.length;
        last = next;
        // A piece that came back short would leave a gap before the next: read on from its end.
        if (next.more && next.bytes.length < READ_CHUNK_BYTES) break;
      }
    }
    // A gateway that gave no size, or a file that grew meanwhile: read on to its end.
    while (last.more && last.bytes.length > 0) {
      last = await piece(offset, context.signal);
      pieces.push(last.bytes);
      offset += last.bytes.length;
    }
    return new Uint8Array(Buffer.concat(pieces));
  }

  async writeFile(computer: ComputerRef, file: PortableFile, context: AdapterContext) {
    if (file.content.byteLength > MAX_WRITE_BYTES)
      throw new Error(`computer file exceeds ${MAX_WRITE_BYTES} bytes`);
    const desktop = await this.desktop(context.signal);
    const target = await this.target(computer, file.path, context.signal);
    await this.mkdirs(target.slice(0, target.lastIndexOf(desktop.separator)), context.signal);
    // Only chat attachments can arrive through the screen; other writes skip the extra check.
    const attachment = /(^|[\\/])attachments[\\/]/.test(file.path);
    if (!attachment || !(await this.adoptScreenUpload(target, file.content, context.signal)))
      await this.writeBytes(target, file.content, context.signal);
    const path = normalizeDesktopWorkspacePath(file.path, desktop.os);
    const executables = await this.executables(computer, context.signal);
    // Where files carry the bit, a new copy starts without it and a replaced one may keep it.
    if (desktop.setExecutable && (file.executable || executables.has(path)))
      await this.script(desktop.setExecutable(target, Boolean(file.executable)), context.signal);
    if (executables.has(path) === Boolean(file.executable)) return;
    if (file.executable) executables.add(path);
    else executables.delete(path);
    await this.tools.call(
      "fs_write",
      {
        path: await this.target(computer, EXECUTABLES_FILE, context.signal),
        data: JSON.stringify([...executables].sort()),
        encoding: "utf8",
        overwrite: true,
      },
      context.signal,
    );
  }

  /**
   * A file the person already sent through the screen's Web SDK waits in Downloads. Moves it
   * into place when it is the same file, so it is not sent again; anything else, a file still
   * arriving included, leaves the write to the gateway.
   */
  private async adoptScreenUpload(target: string, content: Uint8Array, signal: AbortSignal) {
    const script = (await this.desktop(signal)).adoptUpload(
      attachmentScreenUploadName(target),
      target,
      content.byteLength,
      sha256(content),
    );
    try {
      return (await this.script(script, signal)).trim() === "moved";
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  /** Writes small files in one call and larger ones in pieces joined on the computer. */
  private async writeBytes(target: string, content: Uint8Array, signal: AbortSignal) {
    const write = (path: string, bytes: Uint8Array) =>
      this.tools.call(
        "fs_write",
        { path, data: Buffer.from(bytes).toString("base64"), encoding: "base64", overwrite: true },
        signal,
      );
    if (content.byteLength <= WRITE_CHUNK_BYTES) {
      await write(target, content);
      return;
    }
    const desktop = await this.desktop(signal);
    const count = Math.ceil(content.byteLength / WRITE_CHUNK_BYTES);
    // Its own names, so two writes of one file never join or remove each other's pieces.
    const stem = `${target}.${randomUUID().slice(0, 8)}`;
    let next = 0;
    let failed = false;
    const send = async () => {
      while (!failed && next < count) {
        const index = next++;
        const path = `${stem}.part${index}`;
        const bytes = content.subarray(index * WRITE_CHUNK_BYTES, (index + 1) * WRITE_CHUNK_BYTES);
        try {
          await write(path, bytes).catch((error: unknown) => {
            // Only this write reads the piece, so one the gateway dropped is safe to send again.
            if (!(error instanceof SandboxUnresponsiveError) || signal.aborted) throw error;
            return write(path, bytes);
          });
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    try {
      const sent = await Promise.allSettled(
        Array.from({ length: Math.min(WRITE_PARALLEL, count) }, send),
      );
      const refused = sent.find((result) => result.status === "rejected");
      if (refused) throw refused.reason;
      // Joined beside the target and checked whole before it replaces what was there.
      await this.script(desktop.joinPieces(stem, count, sha256(content), target), signal);
    } finally {
      await this.script(desktop.removePieces(stem, count), AbortSignal.timeout(30_000)).catch(
        () => undefined,
      );
    }
  }

  /** Runs a short script in the desktop's own shell in one gateway call and returns its output. */
  private async script(text: string, signal: AbortSignal) {
    const { data } = await this.tools.call(
      "process_exec",
      {
        ...(await this.desktop(signal)).script(text),
        output_limit: OUTPUT_LIMIT,
        timeout_ms: 50_000,
      },
      signal,
    );
    const result = data as { stdout?: string; stderr?: string; exit_code?: number | null };
    if (result.exit_code !== 0)
      // The first line says what went wrong; the rest quotes the script.
      throw new Error(
        result.stderr?.trim().split(/\r?\n/)[0]?.slice(0, 200) ||
          "The computer could not finish writing the file",
      );
    return result.stdout ?? "";
  }

  private async executables(computer: ComputerRef, signal: AbortSignal) {
    const manifest = await this.target(computer, EXECUTABLES_FILE, signal);
    if (!(await this.exists(manifest, signal))) return new Set<string>();
    const { data } = await this.tools.call(
      "fs_read",
      { path: manifest, encoding: "utf8", max_bytes: READ_CHUNK_BYTES },
      signal,
    );
    try {
      const parsed: unknown = JSON.parse((data as { data?: string }).data ?? "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string") : []);
    } catch {
      return new Set<string>();
    }
  }

  async *exportWorkspace(
    computer: ComputerRef,
    context: AdapterContext,
    limits?: WorkspaceExportLimits,
  ): AsyncIterable<PortableFile> {
    const files: ComputerFileEntry[] = [];
    let bytes = 0;
    const executables = await this.executables(computer, context.signal);
    const walk = async (relative: string) => {
      const directory = await this.target(computer, relative, context.signal);
      const entries = await this.list(
        directory,
        context.signal,
        () => new WorkspaceTooLargeError("files"),
      );
      for (const { name, kind, size } of entries) {
        if (!relative && name === EXECUTABLES_FILE) continue;
        const path = relative ? `${relative}/${name}` : name;
        // The same caches and dependency folders every other computer leaves out of a save.
        if (shouldSkipPortableWorkspaceFile(path, kind === "dir")) continue;
        if (kind === "dir") {
          await walk(path);
          continue;
        }
        if (size > MAX_FILE_BYTES) throw new WorkspaceTooLargeError("bytes");
        bytes += size;
        files.push({ path, kind, size, ...(executables.has(path) ? { executable: true } : {}) });
        if (limits && bytes > limits.maxBytes) throw new WorkspaceTooLargeError("bytes");
        if (limits && files.length > limits.maxFiles) throw new WorkspaceTooLargeError("files");
      }
    };
    await walk("");
    // Read ahead of the caller, several files at once, and handed over in the order listed.
    const ahead: { file: ComputerFileEntry; content: Promise<Uint8Array> }[] = [];
    let next = 0;
    let held = 0;
    const readNext = () => {
      const file = files[next];
      if (!file) return false;
      if (
        ahead.length > 0 &&
        (ahead.length >= READ_AHEAD_FILES || held + file.size > READ_AHEAD_BYTES)
      )
        return false;
      next += 1;
      held += file.size;
      const content = this.readFile(computer, file.path, context);
      // Reported when the caller reaches this file.
      content.catch(() => undefined);
      ahead.push({ file, content });
      return true;
    };
    for (;;) {
      while (readNext());
      const reading = ahead.shift();
      if (!reading) return;
      const content = await reading.content;
      held -= reading.file.size;
      yield {
        path: reading.file.path,
        content,
        ...(reading.file.executable ? { executable: true } : {}),
      };
    }
  }

  async importWorkspace(
    computer: ComputerRef,
    files: AsyncIterable<PortableFile>,
    context: AdapterContext,
  ) {
    for await (const file of files) await this.writeFile(computer, file, context);
  }

  async snapshot(): Promise<never> {
    throw new Error("Snapshots are not available on Wuying computers");
  }

  /** Computers share the desktop, so it powers off only when the last one stops. */
  async stop(computer: ComputerRef, context: AdapterContext) {
    if (computer.providerRef !== this.options.desktopId) return;
    if (await this.options.referenceInUse?.(computer)) return;
    const status = await this.control.desktopStatus(this.options.desktopId, context.signal);
    if (status === "Stopped" || status === null) return;
    if (status !== "Stopping")
      await this.control.stopDesktop(this.options.desktopId, context.signal);
    await this.waitFor("Stopped", STOP_TIMEOUT_MS, context.signal);
    // A computer that started on the desktop while it powered off needs it back on.
    if (await this.options.referenceInUse?.(computer)) {
      await this.control.startDesktop(this.options.desktopId, context.signal);
      await this.waitFor("Running", START_TIMEOUT_MS, context.signal);
    }
  }

  /** The desktop belongs to the account, so only this computer's home folder is removed. */
  async destroy(computer: ComputerRef, context: AdapterContext) {
    if (computer.providerRef !== this.options.desktopId || !HOME_KEY.test(computer.botId)) return;
    const status = await this.control.desktopStatus(this.options.desktopId, context.signal);
    if (status !== "Running") return;
    const home = await this.home(computer.botId, context.signal);
    if (await this.exists(home, context.signal)) {
      await this.tools.call("fs_delete", { path: home, recursive: true }, context.signal);
    }
  }

  private noScreen(): ScreenSession {
    return { url: null, mimeType: "text/html", close: async () => undefined };
  }

  /** Starts the desktop when it is off. True when this call started it. */
  private async ensureRunning(signal: AbortSignal) {
    const status = await this.control.desktopStatus(this.options.desktopId, signal);
    if (status === null) {
      throw sandboxNotFoundError("Wuying desktop not found");
    }
    if (status === "Running") return false;
    if (status === "Stopping") await this.waitFor("Stopped", STOP_TIMEOUT_MS, signal);
    if (status !== "Starting" && status !== "Pending")
      await this.control.startDesktop(this.options.desktopId, signal);
    await this.waitFor("Running", START_TIMEOUT_MS, signal);
    return true;
  }

  private async waitFor(wanted: "Running" | "Stopped", timeoutMs: number, signal: AbortSignal) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if ((await this.control.desktopStatus(this.options.desktopId, signal)) === wanted) return;
      if (Date.now() >= deadline) throw new SandboxUnavailableError();
      await sleep(POLL_MS, undefined, { signal });
    }
  }

  /** Until the desktop's gateway answers, or the time runs out on a gateway that stays down. */
  private async waitForGateway(timeoutMs: number, signal: AbortSignal) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.desktop(signal);
        return;
      } catch (error) {
        if (!(error instanceof SandboxUnresponsiveError) || Date.now() >= deadline) throw error;
        await abortableDelay(GATEWAY_POLL_MS, signal);
      }
    }
  }

  private async home(homeKey: string, signal: AbortSignal) {
    if (!HOME_KEY.test(homeKey)) throw new Error("computer home key is not portable");
    const desktop = await this.desktop(signal);
    return desktop.join(desktop.profile, "rakazo", homeKey);
  }

  /** The desktop's OS and home folder, asked of its gateway once. */
  private desktop(signal: AbortSignal) {
    this.platform ??= detectWuyingPlatform(this.tools, signal);
    const pending = this.platform;
    pending.catch(() => {
      if (this.platform === pending) this.platform = undefined;
    });
    return pending;
  }

  /** A folder of its own for one detached command or key chord, removed when it ends. */
  private runDir(desktop: WuyingPlatform) {
    return desktop.join(desktop.profile, "rakazo", ".runs", randomUUID());
  }

  /** A workspace-relative path as an absolute path inside this computer's home. */
  private async target(computer: ComputerRef, relative: string, signal: AbortSignal) {
    const desktop = await this.desktop(signal);
    const normalized = normalizeDesktopWorkspacePath(relative, desktop.os);
    const home = await this.home(computer.botId, signal);
    return normalized ? desktop.join(home, ...normalized.split("/")) : home;
  }

  private async exists(target: string, signal: AbortSignal) {
    try {
      await this.tools.call("fs_info", { path: target }, signal);
      return true;
    } catch (error) {
      if (error instanceof WuyingToolError && error.code === "not_found") return false;
      throw error;
    }
  }

  /** fs_mkdir makes one level, so walk down from the profile creating what is missing. */
  private async mkdirs(target: string, signal: AbortSignal) {
    if (await this.exists(target, signal)) return;
    const desktop = await this.desktop(signal);
    const below = desktop.below(target);
    if (!below) throw new Error("Path escapes the computer workspace");
    let current = desktop.profile;
    for (const segment of below) {
      current = desktop.join(current, segment);
      if (await this.exists(current, signal)) continue;
      const folder = current;
      await this.tools.call("fs_mkdir", { path: folder }, signal).catch(async (error: unknown) => {
        // The gateway refuses a folder that is already there, as when another call just made it.
        if (!(error instanceof WuyingToolError) || !(await this.exists(folder, signal)))
          throw error;
      });
    }
  }

  private async list(
    directory: string,
    signal: AbortSignal,
    overflow = () => new Error(`computer folder has more than ${LIST_LIMIT} entries`),
  ) {
    const { separator } = await this.desktop(signal);
    const { data } = await this.tools.call(
      "fs_list",
      { path: directory, limit: LIST_LIMIT },
      signal,
    );
    const listing = data as {
      entries?: { kind?: string; path?: string; size?: number }[];
      truncated?: boolean;
    };
    if (listing.truncated) throw overflow();
    return (listing.entries ?? []).flatMap((entry) => {
      const name = entry.path?.split(separator).pop();
      if (!name || entry.kind === "symlink") return [];
      return [
        {
          name,
          kind: entry.kind === "directory" ? ("dir" as const) : ("file" as const),
          size: entry.kind === "directory" ? 0 : (entry.size ?? 0),
        },
      ];
    });
  }

  private native(computer: ComputerRef, x: number, y: number) {
    const scale = this.scales.get(computer.providerRef) ?? { x: 1, y: 1 };
    return { x: Math.round(x * scale.x), y: Math.round(y * scale.y) };
  }

  private async apply(computer: ComputerRef, action: ComputerAction, signal: AbortSignal) {
    if (action.kind === "wait") {
      await sleep(Math.min(Math.max(action.ms, 0), 5_000), undefined, { signal });
      return;
    }
    if (action.kind === "clipboard") {
      (await this.desktop(signal)).assertTypeable(action.text);
      await this.tools.call("input_text", { text: action.text }, signal);
      return;
    }
    if (action.kind === "key") {
      const press = (await this.desktop(signal)).keyPress(action.key, action.modifiers);
      if (press.chord !== undefined) await this.sendChord(press.chord, signal);
      else await this.tools.call("input_keyboard", { key: press.native, action: "press" }, signal);
      return;
    }
    if (action.kind === "pointer") {
      const at = this.native(computer, action.x, action.y);
      if (action.type === "down") {
        this.pointers.set(computer.providerRef, { ...at, button: action.button ?? "left" });
        await this.tools.call("input_mouse", { action: "move", ...at }, signal);
        return;
      }
      if (action.type === "up") {
        // The gateway has no separate button press and release; down then up is a drag or a click.
        const down = this.pointers.get(computer.providerRef);
        this.pointers.delete(computer.providerRef);
        const moved = down && (down.x !== at.x || down.y !== at.y);
        await this.tools.call(
          "input_mouse",
          moved
            ? { action: "drag", button: down.button, x: down.x, y: down.y, to_x: at.x, to_y: at.y }
            : { action: "click", button: down?.button ?? "left", ...at },
          signal,
        );
        return;
      }
      await this.tools.call(
        "input_mouse",
        action.type === "move"
          ? { action: "move", ...at }
          : { action: "click", button: action.button ?? "left", ...at },
        signal,
      );
      return;
    }
    if (action.kind === "scroll") {
      if (action.direction === "left" || action.direction === "right")
        throw new Error("Horizontal scrolling is not available on this computer");
      const amount = Math.max(1, Math.min(Math.round(action.amount ?? 3), 20));
      await this.tools.call(
        "input_mouse",
        {
          action: "scroll",
          scroll: action.direction === "up" ? amount : -amount,
          ...(action.x !== undefined && action.y !== undefined
            ? this.native(computer, action.x, action.y)
            : {}),
        },
        signal,
      );
      return;
    }
    if (action.kind === "open") {
      const target = await this.target(computer, action.path, signal);
      const { opener } = await this.desktop(signal);
      await this.tools.call("app_start", { program: opener, args: [target] }, signal);
      return;
    }
    if (action.kind === "launch") {
      await this.tools.call(
        "app_start",
        { program: action.application, args: action.uri ? [action.uri] : [] },
        signal,
      );
      return;
    }
    const { data } = await this.tools.call("window_list", {}, signal);
    const wanted = action.application.toLowerCase();
    const windows =
      (data as { windows?: { window_id?: string; title?: string; visible?: boolean }[] }).windows ??
      [];
    const match = windows.find(
      (window) => window.visible !== false && window.title?.toLowerCase().includes(wanted),
    );
    if (match?.window_id) {
      await this.tools.call(
        "window_update",
        { window_id: match.window_id, action: "activate" },
        signal,
      );
      return;
    }
    await this.tools.call(
      "app_start",
      { program: action.application, args: action.uri ? [action.uri] : [] },
      signal,
    );
  }
}
