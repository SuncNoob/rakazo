import type {
  AdapterContext,
  GeneratedMedia,
  MediaGenerationInput,
  MediaGenerationProvider,
  MediaVideoJob,
} from "@rakazo/adapter-kit";
import { MediaGenerationError } from "@rakazo/adapter-kit";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { z } from "zod";
import {
  boundedBytes,
  mediaPromptSchema,
  validateGeneratedMedia,
} from "./media-generation-provider.js";
import type { ResolveHostname } from "./web-ssrf.js";
import { fetchSafeWebBytes } from "./web-ssrf.js";

const submitted = z.object({
  output: z.object({ task_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/) }),
});
const task = z.object({
  output: z.object({
    task_status: z.string(),
    video_url: z.string().url().optional(),
  }),
});

/**
 * Alibaba Cloud Model Studio's async video API (Wan models), directly or through a gateway that
 * serves the same paths. An OpenAI-compatible base URL such as `…/compatible-mode/v1` is accepted
 * and trimmed to its host.
 */
export class DashScopeMediaGenerationProvider implements MediaGenerationProvider {
  readonly id = "dashscope";
  readonly capabilities;
  private readonly baseUrl: string;
  constructor(
    private readonly options: {
      apiKey: string;
      baseUrl?: string;
      videoModel?: string;
      /** Largest file the deployment accepts; defaults to the standard attachment limit. */
      maxBytes?: number;
      fetch?: typeof fetch;
      resolveHostname?: ResolveHostname;
    },
  ) {
    const url = new URL(options.baseUrl ?? "https://dashscope.aliyuncs.com");
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid media generation base URL");
    this.baseUrl = url.href
      .replace(/\/$/, "")
      .replace(/\/(compatible-mode\/)?v1$/, "")
      .replace(/\/api$/, "");
    if (options.videoModel && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(options.videoModel))
      throw new Error("Invalid media model");
    this.capabilities = { images: false, video: Boolean(options.videoModel), offline: false };
  }
  private async request(path: string, context: AdapterContext, body?: unknown): Promise<unknown> {
    context.signal.throwIfAborted();
    try {
      const response = await (this.options.fetch ?? fetch)(`${this.baseUrl}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          ...(body ? { "Content-Type": "application/json", "X-DashScope-Async": "enable" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(30_000)]),
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new MediaGenerationError(
          response.status === 429
            ? "rate_limit"
            : [401, 403].includes(response.status)
              ? "authentication"
              : "provider_failure",
        );
      }
      return JSON.parse(new TextDecoder().decode(await boundedBytes(response, 100_000)));
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError) throw error;
      throw new MediaGenerationError("provider_failure");
    }
  }
  async generateImage(): Promise<GeneratedMedia> {
    throw new MediaGenerationError("unsupported");
  }
  async generateVideo(
    input: MediaGenerationInput,
    context: AdapterContext,
  ): Promise<MediaVideoJob> {
    if (!this.options.videoModel) throw new MediaGenerationError("unsupported");
    const parsed = mediaPromptSchema.safeParse(input);
    if (!parsed.success) throw new MediaGenerationError("invalid_input");
    const job = submitted.safeParse(
      await this.request("/api/v1/services/aigc/video-generation/video-synthesis", context, {
        model: this.options.videoModel,
        input: { prompt: parsed.data.prompt },
        parameters: { resolution: "720P", duration: 5 },
      }),
    );
    if (!job.success) throw new MediaGenerationError("provider_failure");
    return { id: job.data.output.task_id, status: "queued" };
  }
  async pollVideo(id: string, context: AdapterContext): Promise<MediaVideoJob> {
    if (!/^[A-Za-z0-9-]{1,128}$/.test(id)) throw new MediaGenerationError("invalid_input");
    const parsed = task.safeParse(await this.request(`/api/v1/tasks/${id}`, context));
    if (!parsed.success) throw new MediaGenerationError("provider_failure");
    const { task_status: status, video_url: url } = parsed.data.output;
    if (status === "PENDING") return { id, status: "queued" };
    if (status === "RUNNING") return { id, status: "running" };
    if (status !== "SUCCEEDED" || !url) return { id, status: "failed" };
    return { id, status: "completed", output: await this.download(url, context) };
  }
  private async download(url: string, context: AdapterContext): Promise<GeneratedMedia> {
    try {
      // The output URL is untrusted: public DNS only, no redirects, and no API key sent to it.
      const result = await fetchSafeWebBytes(url, {
        fetch: this.options.fetch,
        resolveHostname: this.options.resolveHostname,
        signal: context.signal,
        maxBytes: this.options.maxBytes ?? ATTACHMENT_MAX_BYTES,
        maxRedirects: 0,
        timeoutMs: 60_000,
      });
      const type = result.contentType?.split(";")[0];
      if (type !== "video/mp4" && type !== "application/octet-stream")
        throw new MediaGenerationError("provider_failure");
      const output: GeneratedMedia = { bytes: result.body, mimeType: "video/mp4" };
      validateGeneratedMedia(output, "video/mp4", this.options.maxBytes);
      return output;
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof MediaGenerationError) throw error;
      throw new MediaGenerationError(
        error instanceof Error && error.message.includes("too large")
          ? "output_limit"
          : "provider_failure",
      );
    }
  }
}
