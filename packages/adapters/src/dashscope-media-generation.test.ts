import type { AdapterContext } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { DashScopeMediaGenerationProvider } from "./dashscope-media-generation.js";
import { createMediaGenerationProvider } from "./media-generation-factory.js";

const context: AdapterContext = {
  spaceId: "space",
  userId: "owner",
  operationId: "op",
  traceId: "trace",
  signal: new AbortController().signal,
};
const json = (value: unknown) => new Response(JSON.stringify(value));

function setup(baseUrl: string | undefined, ...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  const provider = new DashScopeMediaGenerationProvider({
    apiKey: "fake-key",
    baseUrl,
    videoModel: "wan3.0-video",
    fetch,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  return { fetch, provider };
}

describe("Model Studio video generation", () => {
  it("is chosen by the shared media settings and needs a video model", () => {
    const env = {
      MEDIA_GENERATION_PROVIDER: "dashscope",
      MEDIA_GENERATION_API_KEY: "fake-key",
      MEDIA_GENERATION_VIDEO_MODEL: "wan3.0-video",
    };
    expect(createMediaGenerationProvider(env)?.capabilities).toEqual({
      images: false,
      video: true,
      offline: false,
    });
    expect(() =>
      createMediaGenerationProvider({ ...env, MEDIA_GENERATION_VIDEO_MODEL: "" }),
    ).toThrow();
  });

  it("accepts videos up to the deployment's upload limit", async () => {
    const big = new Uint8Array(12 * 1024 * 1024);
    const responses = () => [
      json({ output: { task_status: "SUCCEEDED", video_url: "https://cdn.example.test/v.mp4" } }),
      new Response(big, { headers: { "content-type": "video/mp4" } }),
    ];
    const { provider } = setup(undefined, ...responses());
    await expect(provider.pollVideo("task-1", context)).rejects.toMatchObject({
      code: "output_limit",
    });
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const response of responses()) fetch.mockResolvedValueOnce(response);
    const larger = new DashScopeMediaGenerationProvider({
      apiKey: "fake-key",
      videoModel: "wan3.0-video",
      maxBytes: 50 * 1024 * 1024,
      fetch,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(await larger.pollVideo("task-1", context)).toMatchObject({ status: "completed" });
  });

  it("submits an async task, polls it, and downloads the video without the key", async () => {
    const { fetch, provider } = setup(
      "https://gateway.example.test/compatible-mode/v1",
      json({ output: { task_id: "task-1", task_status: "PENDING" } }),
      json({ output: { task_status: "RUNNING" } }),
      json({
        output: { task_status: "SUCCEEDED", video_url: "https://cdn.example.test/v.mp4" },
      }),
      new Response("video", { headers: { "content-type": "video/mp4" } }),
    );
    expect(await provider.generateVideo({ prompt: "a cat" }, context)).toEqual({
      id: "task-1",
      status: "queued",
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(
      "https://gateway.example.test/api/v1/services/aigc/video-generation/video-synthesis",
    );
    expect(new Headers(init?.headers).get("x-dashscope-async")).toBe("enable");
    expect(JSON.parse(init!.body as string)).toMatchObject({
      model: "wan3.0-video",
      input: { prompt: "a cat" },
    });
    expect(await provider.pollVideo("task-1", context)).toEqual({
      id: "task-1",
      status: "running",
    });
    expect(fetch.mock.calls[1]![0]).toBe("https://gateway.example.test/api/v1/tasks/task-1");
    expect(await provider.pollVideo("task-1", context)).toMatchObject({
      status: "completed",
      output: { mimeType: "video/mp4" },
    });
    expect(new Headers(fetch.mock.calls[3]![1]?.headers).has("authorization")).toBe(false);
  });

  it("reports failed tasks and rejects unsafe task ids before HTTP", async () => {
    const { fetch, provider } = setup(undefined, json({ output: { task_status: "FAILED" } }));
    expect(await provider.pollVideo("task-1", context)).toEqual({ id: "task-1", status: "failed" });
    expect(fetch.mock.calls[0]![0]).toBe("https://dashscope.aliyuncs.com/api/v1/tasks/task-1");
    await expect(provider.pollVideo("../x", context)).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(provider.generateImage()).rejects.toMatchObject({ code: "unsupported" });
  });
});
