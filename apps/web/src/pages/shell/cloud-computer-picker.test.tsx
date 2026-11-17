// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  computerProvider: { cloud: { choices: vi.fn() } },
}));
vi.mock("../../lib/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    String.raw({ raw: parts }, ...values);
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@rakazo/ui-web", () => ({
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
}));

import { QueryUserProvider } from "../../lib/query";
import { CloudComputerPicker } from "./cloud-computer-picker";

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function render(cloudComputerId: string | null, onChoose = vi.fn(async () => undefined)) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-1">
          <CloudComputerPicker bot={{ id: "bot-1", cloudComputerId } as Bot} onChoose={onChoose} />
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
  const select = () => container.querySelector<HTMLSelectElement>("select");
  return {
    container,
    select,
    onChoose,
    async choose(value: string) {
      await act(async () => {
        const node = select();
        if (!node) throw new Error("no picker");
        node.value = value;
        node.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const choices = {
  defaultName: "Wuying",
  computers: [
    { id: "ubuntu", name: "Ubuntu" },
    { id: "office", name: "" },
  ],
};

it("offers the default by name, then every other computer the space can run on", async () => {
  rpcMock.computerProvider.cloud.choices.mockResolvedValue(choices);
  const view = await render("ubuntu");
  await vi.waitFor(() => expect(view.select()).not.toBeNull());
  expect([...(view.select()?.options ?? [])].map((option) => [option.value, option.text])).toEqual([
    ["", "Default (Wuying)"],
    ["ubuntu", "Ubuntu"],
    ["office", "Cloud computer"],
  ]);
  expect(view.select()?.value).toBe("ubuntu");
  expect(view.container.textContent).toContain("Runs on");

  // Saved the moment it changes; the default is saved as no choice.
  await view.choose("");
  expect(view.onChoose).toHaveBeenCalledWith(null);
  await view.cleanup();
});

it("is hidden while the default is the only computer", async () => {
  rpcMock.computerProvider.cloud.choices.mockResolvedValue({
    defaultName: "Wuying",
    computers: [],
  });
  const view = await render(null);
  await vi.waitFor(() => expect(rpcMock.computerProvider.cloud.choices).toHaveBeenCalled());
  expect(view.container.innerHTML).toBe("");
  await view.cleanup();
});

it("shows a choice that was deleted as the default", async () => {
  rpcMock.computerProvider.cloud.choices.mockResolvedValue(choices);
  const view = await render("gone");
  await vi.waitFor(() => expect(view.select()).not.toBeNull());
  expect(view.select()?.value).toBe("");
  await view.cleanup();
});

it("goes back to the saved computer and says why when the change is refused", async () => {
  rpcMock.computerProvider.cloud.choices.mockResolvedValue(choices);
  const view = await render(
    null,
    vi.fn(async () => {
      throw new Error("Stop the bot first");
    }),
  );
  await vi.waitFor(() => expect(view.select()).not.toBeNull());
  await view.choose("ubuntu");
  expect(view.select()?.value).toBe("");
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("Stop the bot first");
  await view.cleanup();
});
