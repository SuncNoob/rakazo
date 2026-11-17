// @vitest-environment jsdom
import type { CloudComputerList } from "@rakazo/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CloudComputerSettings } from "./CloudComputerSettings";

vi.mock("@lingui/react/macro", () => {
  // Stable like Lingui's own, since the list reloads when it changes.
  const t = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (values[index] ?? ""), "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@rakazo/ui-web", () => {
  const Open = ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? <div>{children}</div> : null;
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Button: ({
      size: _size,
      variant: _variant,
      ...props
    }: ComponentProps<"button"> & { size?: string; variant?: string }) => <button {...props} />,
    Dialog: Open,
    DialogContent: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
    Field: Box,
    FieldLabel: ({ children, htmlFor }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
    NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
    SwitchField: ({
      label,
      checked,
      onCheckedChange,
      "data-testid": testId,
    }: {
      label: ReactNode;
      checked: boolean;
      onCheckedChange: (checked: boolean) => void;
      "data-testid"?: string;
    }) => (
      <label>
        <input
          type="checkbox"
          data-testid={testId}
          checked={checked}
          onChange={(event) => onCheckedChange(event.target.checked)}
        />
        {label}
      </label>
    ),
  };
});
vi.mock("./ConfirmDialog", () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel,
    onConfirm,
  }: {
    open: boolean;
    title: ReactNode;
    confirmLabel: ReactNode;
    onConfirm: () => void;
  }) =>
    open ? (
      <div data-testid="confirm">
        {title}
        <button type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    ) : null,
}));
const cloud = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), remove: vi.fn() }));
// Like the real client, every property read returns a new object.
vi.mock("../lib/rpc", () => ({
  rpc: {
    get computerProvider() {
      return {
        get cloud() {
          return { ...cloud };
        },
      };
    },
  },
}));

const desktop = {
  id: "wuying",
  displayName: "Wuying",
  capabilities: { perAccount: true },
  fields: [
    { key: "desktopId", label: "Desktop ID", kind: "text" as const, required: true },
    { key: "mcpUrl", label: "Gateway URL", kind: "url" as const, required: true },
    {
      key: "mcpToken",
      label: "Gateway token",
      kind: "secret" as const,
      required: true,
      destination: "mcpUrl",
    },
  ],
};
/** The deployment's own computers: everyone's bots can run there and no one edits them here. */
const deployment = {
  id: "deployment",
  name: "Wuying",
  provider: "wuying",
  shared: true,
  editable: false,
  values: {},
  savedSecrets: {},
};
const shared = {
  id: "shared-1",
  name: "Windows",
  provider: "wuying",
  shared: true,
  editable: false,
  values: {},
  savedSecrets: {},
};
const mine = {
  id: "mine-1",
  name: "Office PC",
  provider: "wuying",
  shared: false,
  editable: true,
  values: { desktopId: "ecd-own", mcpUrl: "https://gateway.example.com/mcp" },
  savedSecrets: { mcpToken: true },
};
const listed = (patch: Partial<CloudComputerList> = {}): CloudComputerList => ({
  computers: [deployment, shared, mine],
  defaultId: "mine-1",
  providers: [desktop],
  canShare: false,
  available: true,
  ...patch,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const tile = (id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="cloud-computer-${id}"]`);
const click = (node: Element | null | undefined) =>
  act(async () => {
    if (!node) throw new Error("nothing to click");
    (node as HTMLElement).click();
  });
const submit = () => act(async () => host.querySelector("form")?.requestSubmit());
function type(label: string, text: string) {
  const id = [...host.querySelectorAll("label")].find(
    (node) => node.textContent === label,
  )?.htmlFor;
  const input = host.querySelector<HTMLInputElement>(`[id="${id}"]`);
  if (!input) throw new Error(`no ${label} field`);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("shows each cloud computer as a tile, then one to add another", async () => {
  cloud.list.mockResolvedValue(listed());
  await act(async () => root.render(<CloudComputerSettings />));
  expect(cloud.list).toHaveBeenCalledOnce();
  expect(tile("deployment")?.textContent).toBe("WuyingShared");
  expect(tile("deployment")?.querySelector("button")).toBeNull();
  expect(tile("shared-1")?.textContent).toBe("WindowsShared");
  expect(tile("mine-1")?.textContent).toBe("Office PCDefault");
  // A shared computer this account cannot change is not a button.
  expect(tile("shared-1")?.querySelector("button")).toBeNull();
  expect(host.querySelector('[data-testid="cloud-computer-add"]')?.getAttribute("aria-label")).toBe(
    "Add cloud computer",
  );
  expect(host.querySelector("form")).toBeNull();
});

it("adds a cloud computer with its provider's fields", async () => {
  cloud.list.mockResolvedValue(listed({ computers: [], defaultId: null }));
  cloud.save.mockResolvedValue(listed({ computers: [mine] }));
  await act(async () => root.render(<CloudComputerSettings />));
  await click(host.querySelector('[data-testid="cloud-computer-add"]'));
  expect(host.querySelector("h2")?.textContent).toBe("Add cloud computer");
  // Only admins can share a computer.
  expect(host.querySelector('[data-testid="cloud-computer-shared"]')).toBeNull();
  await act(async () => {
    type("Name", "Office PC");
    type("Desktop ID", "ecd-own");
    type("Gateway URL", "https://gateway.example.com/mcp");
    type("Gateway token", "test-token");
  });
  await submit();
  expect(cloud.save).toHaveBeenCalledWith({
    id: undefined,
    shared: false,
    name: "Office PC",
    provider: "wuying",
    values: {
      desktopId: "ecd-own",
      mcpUrl: "https://gateway.example.com/mcp",
      mcpToken: "test-token",
    },
  });
  expect(host.querySelector("form")).toBeNull();
  expect(tile("mine-1")).not.toBeNull();
});

it("changes a computer without asking for its saved secret again", async () => {
  cloud.list.mockResolvedValue(listed());
  cloud.save.mockResolvedValue(listed());
  await act(async () => root.render(<CloudComputerSettings />));
  await click(tile("mine-1")?.querySelector("button"));
  expect(host.querySelector("h2")?.textContent).toBe("Office PC");
  const secret = () => host.querySelector<HTMLInputElement>('input[type="password"]');
  expect([secret()?.placeholder, secret()?.required]).toEqual(["Saved", false]);
  // The saved token goes only to the address it was saved for.
  await act(async () => type("Gateway URL", "https://other.example.com/mcp"));
  expect(secret()?.required).toBe(true);
  await act(async () => type("Gateway URL", "https://gateway.example.com/mcp"));
  await act(async () => type("Name", "Studio PC"));
  await submit();
  expect(cloud.save).toHaveBeenCalledWith(
    expect.objectContaining({ id: "mine-1", name: "Studio PC", provider: "wuying" }),
  );
});

it("deletes a computer only after confirming", async () => {
  cloud.list.mockResolvedValue(listed());
  cloud.remove.mockResolvedValue(listed({ computers: [shared], defaultId: null }));
  await act(async () => root.render(<CloudComputerSettings />));
  await click(tile("mine-1")?.querySelector("button"));
  await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Delete"));
  expect(cloud.remove).not.toHaveBeenCalled();
  const confirm = host.querySelector('[data-testid="confirm"]');
  expect(confirm?.textContent).toContain("Delete Office PC?");
  await click(confirm?.querySelector("button"));
  expect(cloud.remove).toHaveBeenCalledWith({ id: "mine-1" });
  expect(tile("mine-1")).toBeNull();
});

it("lets an admin share a new computer", async () => {
  cloud.list.mockResolvedValue(listed({ canShare: true }));
  cloud.save.mockResolvedValue(listed({ canShare: true }));
  await act(async () => root.render(<CloudComputerSettings />));
  await click(host.querySelector('[data-testid="cloud-computer-add"]'));
  await click(host.querySelector('[data-testid="cloud-computer-shared"]'));
  await act(async () => {
    type("Name", "Ubuntu");
    type("Desktop ID", "ecd-ubuntu");
    type("Gateway URL", "https://gateway.example.com/mcp");
    type("Gateway token", "test-token");
  });
  await submit();
  expect(cloud.save).toHaveBeenCalledWith(
    expect.objectContaining({ shared: true, name: "Ubuntu" }),
  );
});

it("keeps the form open with the reason when the computer cannot be reached", async () => {
  cloud.list.mockResolvedValue(listed());
  cloud.save.mockRejectedValue(new Error("Could not verify computer settings"));
  await act(async () => root.render(<CloudComputerSettings />));
  await click(tile("mine-1")?.querySelector("button"));
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not verify computer settings",
  );
  expect(host.querySelector("form")).not.toBeNull();
});

it("marks the deployment's computers as the default until the account saves its own", async () => {
  cloud.list.mockResolvedValue(
    listed({ computers: [deployment, shared], defaultId: "deployment" }),
  );
  await act(async () => root.render(<CloudComputerSettings />));
  expect(tile("deployment")?.textContent).toBe("WuyingDefault");
});

it("offers nothing to add when no provider can be added", async () => {
  cloud.list.mockResolvedValue(listed({ providers: [] }));
  await act(async () => root.render(<CloudComputerSettings />));
  expect(tile("mine-1")).not.toBeNull();
  expect(host.querySelector('[data-testid="cloud-computer-add"]')).toBeNull();
});

it("shows nothing on deployments that run every computer on their own provider", async () => {
  cloud.list.mockResolvedValue(listed({ available: false, computers: [], defaultId: null }));
  await act(async () => root.render(<CloudComputerSettings />));
  expect(host.innerHTML).toBe("");
});
