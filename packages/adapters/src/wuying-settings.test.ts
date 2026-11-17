import { afterEach, describe, expect, it, vi } from "vitest";
import { McpSession } from "./mcp-transport.js";
import { wuyingComputerSettings } from "./wuying-settings.js";

const control = vi.hoisted(() => ({ status: "Running" as string | null }));
vi.mock("./wuying-openapi.js", () => ({
  WuyingOpenApi: class {
    desktopStatus = async () => control.status;
    authCode = async () => "one-time-code";
  },
}));

const signal = new AbortController().signal;
const values = {
  desktopId: "ecd-fake",
  endUserId: "fake-user",
  accessKeyId: "fake-key",
  accessKeySecret: "fake-secret",
  mcpUrl: "https://gateway.example.test/mcp",
  mcpToken: "fake-gateway-token",
};

/** A gateway whose desktop reports these environment variables and no others. */
function gateway(variables: Record<string, string>) {
  vi.spyOn(McpSession.prototype, "connectRemote").mockResolvedValue({
    transport: "streamable-http",
    usedFallback: false,
  });
  return vi.spyOn(McpSession.prototype, "callTool").mockImplementation(async (_tool, args) => {
    const name = String((args as { name?: string }).name);
    return { content: [], structuredContent: { data: { name, value: variables[name] ?? "" } } };
  });
}

afterEach(() => {
  control.status = "Running";
  vi.restoreAllMocks();
});

describe("Wuying connection check", () => {
  it("accepts a running Linux desktop by its home folder", async () => {
    const call = gateway({ HOME: "/home/rakazo", SHELL: "/bin/bash" });
    await wuyingComputerSettings.verifyConnection(values, signal);
    expect(call.mock.calls.map(([tool, args]) => [tool, args])).toEqual([
      ["wuying-system-tool__env_get", { name: "USERPROFILE" }],
      ["wuying-system-tool__env_get", { name: "HOME" }],
      ["wuying-system-tool__env_get", { name: "SHELL" }],
    ]);
  });

  it("accepts a running Windows desktop with the one question it always asked", async () => {
    const call = gateway({ USERPROFILE: "C:\\Users\\rakazo" });
    await wuyingComputerSettings.verifyConnection(values, signal);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("refuses a running desktop that reports no home folder", async () => {
    gateway({});
    await expect(wuyingComputerSettings.verifyConnection(values, signal)).rejects.toThrow(
      "The computer has no home folder",
    );
  });

  it("leaves the gateway of a stopped desktop alone", async () => {
    control.status = "Stopped";
    const call = gateway({});
    await wuyingComputerSettings.verifyConnection(values, signal);
    expect(call).not.toHaveBeenCalled();
  });
});
