import type { SandboxProvider } from "@rakazo/adapter-kit";
import { computerProviderDescriptors } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  effectiveSandboxProvider,
  getAccountComputerSettings,
  getComputerProviderSettings,
  listAccountCloudComputers,
  listCloudComputerChoices,
  removeCloudComputer,
  resolveCloudComputerChoice,
  saveCloudComputer,
  saveSharedCloudComputer,
  updateAccountComputerSettings,
  updateComputerProviderSettings,
} from "./computer-provider-config.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "admin@example.com" } as never;

const testDesktop = {
  desktopId: "ecd-test",
  endUserId: "test-user",
  mcpUrl: "https://gateway.example.com/mcp",
  accessKeyId: "test-id",
  accessKeySecret: "test-secret",
  mcpToken: "test-token",
};

/** An in-memory deployment settings row and secret table behind the calls the config makes. */
function makeDeps(options: { admin?: boolean; computerSettingsEnabled?: boolean } = {}) {
  const state = {
    settings: null as null | {
      computerProvider: string | null;
      computerProviderCipher: string | null;
    },
    secrets: new Map<string, string>(),
  };
  let nextSecret = 0;
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ email: "admin@example.com", emailVerified: true })),
    },
    deploymentSettings: {
      findUnique: vi.fn(async () => state.settings),
      upsert: vi.fn(async ({ update }: { update: Record<string, string | null> }) => {
        state.settings = {
          computerProvider: null,
          computerProviderCipher: null,
          ...state.settings,
          ...update,
        };
        return state.settings;
      }),
    },
    secret: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.secrets.has(where.id) ? { id: where.id, ciphertext: where.id } : null,
      ),
      create: vi.fn(async ({ data }: { data: { id: string } }) => ({ id: data.id })),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.secrets.delete(where.id);
        return { count: 1 };
      }),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  const deps = {
    prisma: prisma as unknown as PrismaClient,
    secrets: {
      put: vi.fn(async (plaintext: string, _context?: unknown, _put?: { recordId?: string }) => {
        const id = `secret-${++nextSecret}`;
        state.secrets.set(id, plaintext);
        return { id, ref: id, ciphertext: id };
      }),
      load: vi.fn(async (ciphertext: string) => state.secrets.get(ciphertext) ?? ""),
      delete: vi.fn(async (ciphertext: string) => {
        state.secrets.delete(ciphertext);
      }),
    },
    sandbox: { describe: () => ({ id: "docker" }) } as unknown as SandboxProvider,
    env: {
      sandboxProvider: "docker",
      adminEmails: options.admin === false ? [] : ["admin@example.com"],
      computerSettingsEnabled: options.computerSettingsEnabled ?? true,
    },
    resolveHostname: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
    verifyConnection: vi.fn(async () => undefined),
  };
  return { deps, state, prisma };
}

describe("computer provider settings", () => {
  it("is for admins only", async () => {
    const { deps } = makeDeps({ admin: false });
    await expect(getComputerProviderSettings(deps, actor)).rejects.toThrow("Admins only");
    await expect(
      updateComputerProviderSettings(deps, actor, {
        provider: "desktop",
        values: testDesktop,
      }),
    ).rejects.toThrow("Admins only");
  });

  it("offers no providers and refuses one unless the deployment enables computer settings", async () => {
    const { deps, state } = makeDeps({ computerSettingsEnabled: false });
    await expect(getComputerProviderSettings(deps, actor)).resolves.toMatchObject({
      provider: "default",
      providers: [],
    });
    await expect(
      updateComputerProviderSettings(deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("This deployment cannot use computer settings");
    expect(state.secrets.size).toBe(0);
  });

  it("checks the desktop, stores the connection encrypted and never returns secrets", async () => {
    const { deps, state } = makeDeps();
    const saved = await updateComputerProviderSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    expect(deps.verifyConnection).toHaveBeenCalledOnce();
    expect(state.settings).toMatchObject({ computerProvider: "desktop" });
    expect(saved).toMatchObject({
      provider: "desktop",
      defaultProvider: "docker",
      values: { desktopId: "ecd-test", mcpUrl: testDesktop.mcpUrl },
      savedSecrets: { accessKeyId: true, accessKeySecret: true, mcpToken: true },
    });
    expect(saved.values).not.toHaveProperty("accessKeyId");
    expect(JSON.stringify(saved)).not.toContain("test-secret");
    expect(await getComputerProviderSettings(deps, actor)).toEqual(saved);
  });

  it("keeps saved secrets when their fields are left blank", async () => {
    const { deps, state } = makeDeps();
    await updateComputerProviderSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    await updateComputerProviderSettings(deps, actor, {
      provider: "desktop",
      values: { ...testDesktop, desktopId: "ecd-other", accessKeySecret: "", mcpToken: "" },
    });
    const current = state.secrets.get(state.settings?.computerProviderCipher ?? "") ?? "";
    expect(JSON.parse(current).values).toMatchObject({
      desktopId: "ecd-other",
      accessKeySecret: "test-secret",
      mcpToken: "test-token",
    });
    // The replaced ciphertext is removed.
    expect(state.secrets.size).toBe(1);
  });

  it("removes the new ciphertext when saving it fails", async () => {
    const { deps, prisma, state } = makeDeps();
    prisma.deploymentSettings.upsert.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      updateComputerProviderSettings(deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("database unavailable");
    expect(deps.secrets.delete).toHaveBeenCalledWith("secret-1", "deployment-computer-provider");
    expect(state.secrets.size).toBe(0);
  });

  it("sends the saved token only to the gateway it was saved for", async () => {
    const { deps } = makeDeps();
    await updateComputerProviderSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    await expect(
      updateComputerProviderSettings(deps, actor, {
        provider: "desktop",
        values: { ...testDesktop, mcpUrl: "https://other.example.com/mcp", mcpToken: "" },
      }),
    ).rejects.toThrow("Could not verify computer settings");
    expect(deps.verifyConnection).toHaveBeenCalledTimes(1);
  });

  it("refuses incomplete or unreachable settings without saving", async () => {
    const { deps, state } = makeDeps();
    await expect(
      updateComputerProviderSettings(deps, actor, {
        provider: "desktop",
        values: { ...testDesktop, mcpToken: "" },
      }),
    ).rejects.toThrow("Could not verify computer settings");
    deps.verifyConnection.mockRejectedValueOnce(new Error("ConnectionRefused"));
    await expect(
      updateComputerProviderSettings(deps, actor, {
        provider: "desktop",
        values: testDesktop,
      }),
    ).rejects.toThrow("Could not verify computer settings");
    expect(state.settings).toBeNull();
  });

  it("removes the saved keys when switching back to the default", async () => {
    const { deps, state } = makeDeps();
    await updateComputerProviderSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    const back = await updateComputerProviderSettings(deps, actor, {
      provider: "default",
      values: {},
    });
    expect(back.provider).toBe("default");
    expect(back.values).toEqual({});
    expect(state.settings?.computerProvider).toBeNull();
    expect(state.settings?.computerProviderCipher).toBeNull();
    expect(state.secrets.size).toBe(0);
  });

  it("reports the selected provider as the sandbox only with a saved connection", () => {
    expect(effectiveSandboxProvider(null, "docker")).toBe("docker");
    expect(
      effectiveSandboxProvider(
        { computerProvider: "desktop", computerProviderCipher: null },
        "none",
      ),
    ).toBe("none");
    expect(
      effectiveSandboxProvider(
        { computerProvider: "desktop", computerProviderCipher: "c" },
        "none",
      ),
    ).toBe("desktop");
  });
});

type SecretRow = {
  id: string;
  userId: string;
  spaceId: string | null;
  kind: string;
  ciphertext: string;
  createdAt: Date;
};
type Where = Record<string, unknown>;

/** Matches a row the way the config's Prisma filters do: equality, `not`, `in` and `OR`. */
function matches(row: Record<string, unknown>, where: Where = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as Where[]).some((branch) => matches(row, branch));
    if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
    if (value && typeof value === "object" && "in" in value)
      return (value.in as unknown[]).includes(row[key]);
    return row[key] === value;
  });
}

/** In-memory secrets, bots and computers that filter the way the account settings query them. */
function makeAccountDeps(sandboxProvider = "docker", options: { admin?: boolean } = {}) {
  const { deps, state } = makeDeps({ admin: options.admin ?? false });
  const rows: SecretRow[] = [];
  const bots: {
    id: string;
    cloudComputerId: string | null;
    spaceId?: string;
    computerId?: string;
  }[] = [];
  const computers: {
    id: string;
    cloudComputerId: string | null;
    state: string;
    scope?: string;
    scopeKey?: string;
    homeKey?: string;
    userId?: string;
    kind?: string;
  }[] = [];
  /** The owner of the space every bot here is in; without one a Team Computer is its bot's person's. */
  const space: { ownerId?: string } = {};
  const updateMany =
    <T extends Record<string, unknown>>(table: T[]) =>
    async ({ where, data }: { where: Where; data: Partial<T> }) => {
      const hit = table.filter((row) => matches(row, where));
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    };
  // Rows are kept in the order they were saved, which is the order every query asks for.
  const secret = {
    findUnique: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        rows.find((row) => row.id === where.id) ?? null,
    ),
    findFirst: vi.fn(
      async ({ where }: { where: Where }) =>
        rows.find((candidate) => matches(candidate, where)) ?? null,
    ),
    findMany: vi.fn(async ({ where }: { where: Where }) =>
      rows.filter((candidate) => matches(candidate, where)),
    ),
    count: vi.fn(
      async ({ where }: { where: Where }) =>
        rows.filter((candidate) => matches(candidate, where)).length,
    ),
    create: vi.fn(async ({ data }: { data: Omit<SecretRow, "createdAt"> }) => {
      const row = { ...data, createdAt: new Date(rows.length) };
      rows.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<SecretRow> }) =>
      Object.assign(rows.find((row) => row.id === where.id) as SecretRow, data),
    ),
    deleteMany: vi.fn(async ({ where }: { where: Where }) => {
      const before = rows.length;
      rows.splice(0, rows.length, ...rows.filter((row) => !matches(row, where)));
      return { count: before - rows.length };
    }),
  };
  const prisma = deps.prisma as unknown as Record<string, unknown>;
  Object.assign(prisma, {
    secret,
    bot: {
      updateMany: vi.fn(updateMany(bots)),
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        bots
          .filter((row) => matches(row, where))
          .map((row) => ({
            ...row,
            computer: computers.find((computer) => computer.id === row.computerId) ?? null,
          })),
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) =>
        Object.assign(bots.find((row) => row.id === where.id) as object, data),
      ),
    },
    spaceMember: {
      findFirst: vi.fn(async () => (space.ownerId ? { userId: space.ownerId } : null)),
    },
    computer: {
      findUnique: vi.fn(
        async ({ where }: { where: Where }) => computers.find((row) => matches(row, where)) ?? null,
      ),
      upsert: vi.fn(async ({ where, create }: { where: { scopeKey: string }; create: object }) => {
        const found = computers.find((row) => row.scopeKey === where.scopeKey);
        if (found) return found;
        const made = {
          id: `computer-${computers.length + 1}`,
          cloudComputerId: null,
          state: "stopped",
          ...create,
        };
        computers.push(made);
        return made;
      }),
      updateMany: vi.fn(updateMany(computers)),
      count: vi.fn(
        async ({ where }: { where: Where }) =>
          computers.filter((row) => matches(row, where)).length,
      ),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        email: where.id === "user-1" ? "admin@example.com" : "other@example.com",
        emailVerified: true,
      })),
    },
  });
  // A fresh ciphertext on every save, kept under the record it belongs to, like the real store.
  let version = 0;
  deps.secrets.put.mockImplementation(
    async (plaintext: string, _context: unknown, put?: { recordId?: string }) => {
      const ciphertext = `cipher-${++version}`;
      state.secrets.set(ciphertext, plaintext);
      return { id: put?.recordId ?? `secret-${version}`, ref: ciphertext, ciphertext };
    },
  );
  deps.env.sandboxProvider = sandboxProvider;
  /** The decrypted payload of a saved row. */
  const saved = (id: string) =>
    JSON.parse(state.secrets.get(rows.find((row) => row.id === id)?.ciphertext ?? "") ?? "null");
  return { deps, state, rows, bots, computers, space, saved };
}

describe("an account's own computer", () => {
  const other = { userId: "user-2", spaceId: "space-1", email: "other@example.com" } as never;

  it("offers no providers and refuses one unless the deployment enables computer settings", async () => {
    const { deps, rows } = makeAccountDeps();
    deps.env.computerSettingsEnabled = false;
    await expect(getAccountComputerSettings(deps, actor)).resolves.toMatchObject({ providers: [] });
    await expect(
      updateAccountComputerSettings(deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("This deployment cannot use account computer settings");
    await expect(
      updateAccountComputerSettings(deps, actor, { provider: "default", values: {} }),
    ).resolves.toMatchObject({ provider: "default", providers: [] });
    expect(rows).toEqual([]);
  });

  it("lets any account save its own desktop, kept to that account", async () => {
    const { deps, rows } = makeAccountDeps();
    expect(await getAccountComputerSettings(deps, actor)).toMatchObject({
      provider: "default",
      defaultProvider: "docker",
      values: {},
      savedSecrets: {},
    });
    const saved = await updateAccountComputerSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    expect(deps.verifyConnection).toHaveBeenCalledOnce();
    expect(saved).toMatchObject({
      provider: "desktop",
      defaultProvider: "docker",
      values: { desktopId: "ecd-test" },
      savedSecrets: { accessKeyId: true, accessKeySecret: true, mcpToken: true },
    });
    expect(JSON.stringify(saved)).not.toContain("test-secret");
    // Account-level, so it outlives any one space and no teammate can read it.
    expect(rows).toMatchObject([
      { id: "secret-1", userId: "user-1", spaceId: null, kind: "computer-provider" },
    ]);
    expect(await getAccountComputerSettings(deps, actor)).toEqual(saved);
    expect((await getAccountComputerSettings(deps, other)).provider).toBe("default");
  });

  it("changes the saved desktop in place, keeping blank secrets", async () => {
    const { deps, rows, saved } = makeAccountDeps();
    await updateAccountComputerSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    await updateAccountComputerSettings(deps, actor, {
      provider: "desktop",
      values: { ...testDesktop, desktopId: "ecd-other", accessKeySecret: "", mcpToken: "" },
    });
    // Same id, so bots that chose it stay on it; the old ciphertext is removed from the store.
    expect(rows.map((row) => row.id)).toEqual(["secret-1"]);
    expect(deps.secrets.delete).toHaveBeenCalledWith("cipher-1", "secret-1");
    expect(saved("secret-1").values).toMatchObject({
      desktopId: "ecd-other",
      accessKeySecret: "test-secret",
      mcpToken: "test-token",
    });
  });

  it("goes back to the deployment default by removing the saved desktop", async () => {
    const { deps, rows } = makeAccountDeps();
    await updateAccountComputerSettings(deps, actor, {
      provider: "desktop",
      values: testDesktop,
    });
    await updateAccountComputerSettings(deps, other, {
      provider: "desktop",
      values: testDesktop,
    });
    const back = await updateAccountComputerSettings(deps, actor, {
      provider: "default",
      values: {},
    });
    expect(back).toMatchObject({ provider: "default", defaultProvider: "docker", values: {} });
    expect(rows.map((row) => row.userId)).toEqual(["user-2"]);
    expect(deps.secrets.delete).toHaveBeenCalledWith("cipher-1", "secret-1");
    expect(deps.secrets.delete).not.toHaveBeenCalledWith("cipher-2", "secret-2");
  });

  it("refuses unreachable desktops and deployments that never route by Settings", async () => {
    const { deps, rows } = makeAccountDeps();
    deps.verifyConnection.mockRejectedValueOnce(new Error("ConnectionRefused"));
    await expect(
      updateAccountComputerSettings(deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("Could not verify computer settings");
    expect(rows).toEqual([]);
    const local = makeAccountDeps("desktop");
    await expect(
      updateAccountComputerSettings(local.deps, actor, {
        provider: "desktop",
        values: testDesktop,
      }),
    ).rejects.toThrow("This deployment cannot use account computer settings");
    // Without computers, an account's private computers would have nowhere to run.
    const none = makeAccountDeps("none");
    await expect(
      updateAccountComputerSettings(none.deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("This deployment cannot use account computer settings");
    expect(await getAccountComputerSettings(none.deps, actor)).toMatchObject({ providers: [] });
  });

  it("removes the new keys when saving an account's desktop fails", async () => {
    const { deps, rows } = makeAccountDeps();
    (
      deps.prisma as unknown as { secret: { create: ReturnType<typeof vi.fn> } }
    ).secret.create.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      updateAccountComputerSettings(deps, actor, { provider: "desktop", values: testDesktop }),
    ).rejects.toThrow("database unavailable");
    expect(rows).toEqual([]);
    expect(deps.secrets.delete).toHaveBeenCalledWith("cipher-1", "secret-1");
  });

  it("lets an account remove its saved desktop after the deployment stops offering one", async () => {
    const { deps, rows } = makeAccountDeps();
    await updateAccountComputerSettings(deps, actor, { provider: "desktop", values: testDesktop });
    deps.env.sandboxProvider = "none";
    expect((await getAccountComputerSettings(deps, actor)).providers.length).toBeGreaterThan(0);
    await updateAccountComputerSettings(deps, actor, { provider: "default", values: {} });
    expect(rows).toEqual([]);
  });
});

describe("cloud computers", () => {
  const other = { userId: "user-2", spaceId: "space-1", email: "other@example.com" } as never;
  const windows = { name: "Windows", provider: "desktop", values: testDesktop };
  const ubuntu = {
    name: "Ubuntu",
    provider: "desktop",
    values: { ...testDesktop, desktopId: "ecd-ubuntu" },
  };

  it("lists shared computers for everyone and an account's own only for itself", async () => {
    const { deps } = makeAccountDeps("docker", { admin: true });
    await saveCloudComputer(deps, actor, { ...windows, shared: true });
    await saveCloudComputer(deps, actor, { ...ubuntu, shared: true });
    await saveCloudComputer(deps, other, { ...windows, name: "Mine" });

    const mine = await listAccountCloudComputers(deps, other);
    // The deployment's own computers come first: everyone's bots can run there, no one edits them here.
    expect(
      mine.computers.map((c) => [c.id === "deployment", c.name, c.shared, c.editable]),
    ).toEqual([
      [true, "", true, false],
      [false, "Windows", true, false],
      [false, "Ubuntu", true, false],
      [false, "Mine", false, true],
    ]);
    // An account that cannot change a shared computer never sees its fields.
    expect(mine.computers[1]).toMatchObject({ values: {}, savedSecrets: {} });
    expect(mine.computers[3]).toMatchObject({
      values: { desktopId: "ecd-test" },
      savedSecrets: { accessKeySecret: true },
    });
    expect(JSON.stringify(mine)).not.toContain("test-secret");
    expect(mine).toMatchObject({ canShare: false, available: true });
    expect(mine.providers.length).toBeGreaterThan(0);

    const admin = await listAccountCloudComputers(deps, actor);
    expect(admin.computers.map((c) => [c.name, c.editable])).toEqual([
      ["", false],
      ["Windows", true],
      ["Ubuntu", true],
    ]);
    expect(admin.canShare).toBe(true);
  });

  it("runs bots that chose none on the account's first computer, else the deployment's", async () => {
    const { deps } = makeAccountDeps("docker", { admin: true });
    await saveCloudComputer(deps, actor, { ...windows, shared: true });
    // A shared computer does not move anyone's bots onto it.
    expect((await listAccountCloudComputers(deps, other)).defaultId).toBe("deployment");
    const first = await saveCloudComputer(deps, other, { ...windows, name: "First" });
    const firstId = first.computers.find((c) => !c.shared)?.id;
    expect(first.defaultId).toBe(firstId);
    // A second one of its own does not take over.
    expect((await saveCloudComputer(deps, other, { ...ubuntu, name: "Second" })).defaultId).toBe(
      firstId,
    );
  });

  it("keeps shared computers to admins and each account's own to itself", async () => {
    const { deps, rows } = makeAccountDeps("docker", { admin: true });
    await expect(saveCloudComputer(deps, other, { ...windows, shared: true })).rejects.toThrow(
      "Admins only",
    );
    const shared = await saveCloudComputer(deps, actor, { ...windows, shared: true });
    const sharedId = shared.computers.find((c) => c.editable)?.id as string;
    await expect(saveCloudComputer(deps, other, { id: sharedId, ...windows })).rejects.toThrow(
      "Admins only",
    );
    await expect(removeCloudComputer(deps, other, sharedId)).rejects.toThrow("Admins only");
    const mine = await saveCloudComputer(deps, other, { ...windows, name: "Mine" });
    const mineId = mine.computers.find((c) => !c.shared)?.id as string;
    // Not even an admin can change, remove or choose another account's computer.
    await expect(saveCloudComputer(deps, actor, { id: mineId, ...windows })).rejects.toThrow(
      "Cloud computer not found",
    );
    await expect(removeCloudComputer(deps, actor, mineId)).rejects.toThrow(
      "Cloud computer not found",
    );
    // The deployment's own computers are no one's to change either.
    await expect(saveCloudComputer(deps, actor, { id: "deployment", ...windows })).rejects.toThrow(
      "Cloud computer not found",
    );
    await expect(removeCloudComputer(deps, actor, "deployment")).rejects.toThrow(
      "Cloud computer not found",
    );
    expect(rows).toHaveLength(2);
  });

  it("lets a bot choose what its space's Team Computer can run on", async () => {
    const { deps, space } = makeAccountDeps("docker", { admin: true });
    const shared = await saveCloudComputer(deps, actor, { ...windows, shared: true });
    const sharedId = shared.computers.find((c) => c.editable)?.id as string;
    // With no computer of its own an account's default is the deployment's, so only the
    // shared one is left to choose.
    expect(await listCloudComputerChoices(deps, other)).toEqual({
      defaultName: "",
      computers: [{ id: sharedId, name: "Windows" }],
    });
    // Asking for the default saves no choice: it is never a Team Computer of its own.
    await expect(
      resolveCloudComputerChoice(deps, other, "user-2", "deployment"),
    ).resolves.toBeNull();
    await expect(resolveCloudComputerChoice(deps, other, "user-2", sharedId)).resolves.toBe(
      sharedId,
    );

    const first = await saveCloudComputer(deps, other, { ...windows, name: "First" });
    const firstId = first.computers.find((c) => !c.shared)?.id as string;
    const second = await saveCloudComputer(deps, other, { ...ubuntu, name: "Second" });
    const secondId = second.computers.find((c) => c.name === "Second")?.id as string;
    // Its first computer becomes the default, and the deployment's becomes a choice.
    expect(await listCloudComputerChoices(deps, other)).toEqual({
      defaultName: "First",
      computers: [
        { id: "deployment", name: "" },
        { id: sharedId, name: "Windows" },
        { id: secondId, name: "Second" },
      ],
    });
    await expect(resolveCloudComputerChoice(deps, other, "user-2", firstId)).resolves.toBeNull();
    await expect(resolveCloudComputerChoice(deps, other, "user-2", "deployment")).resolves.toBe(
      "deployment",
    );
    await expect(resolveCloudComputerChoice(deps, other, "user-2", secondId)).resolves.toBe(
      secondId,
    );

    // Another account's bots cannot run on it, not even an admin's.
    expect((await listCloudComputerChoices(deps, actor)).computers).toEqual([
      { id: sharedId, name: "Windows" },
    ]);
    await expect(resolveCloudComputerChoice(deps, actor, "user-1", secondId)).rejects.toThrow(
      "Cloud computer not found",
    );

    // A shared Space has one Team Computer, its owner's: every member's bots there choose
    // among the owner's cloud computers, not the member's own.
    space.ownerId = "user-2";
    expect((await listCloudComputerChoices(deps, actor)).defaultName).toBe("First");
    await expect(resolveCloudComputerChoice(deps, actor, "user-1", secondId)).resolves.toBe(
      secondId,
    );
    space.ownerId = "user-1";
    await expect(resolveCloudComputerChoice(deps, other, "user-2", secondId)).rejects.toThrow(
      "Cloud computer not found",
    );
  });

  it("removes a computer and sends the bots that chose it back to the default", async () => {
    const { deps, rows, bots, computers } = makeAccountDeps();
    const added = await saveCloudComputer(deps, actor, windows);
    const id = added.computers.find((c) => c.editable)?.id as string;
    bots.push(
      { id: "bot-1", cloudComputerId: id, spaceId: "space-1", computerId: "computer-1" },
      { id: "bot-2", cloudComputerId: "x" },
    );
    computers.push({
      id: "computer-1",
      cloudComputerId: id,
      state: "running",
      scope: "team",
      scopeKey: `team:space-1:user-1:cloud:${id}`,
      userId: "user-1",
      kind: "desktop",
    });
    // A computer running there would be left with a desktop nothing can reach.
    await expect(removeCloudComputer(deps, actor, id)).rejects.toThrow(
      "Stop the computers running on it first",
    );
    expect(rows).toHaveLength(1);
    (computers[0] as { state: string }).state = "stopped";
    expect((await removeCloudComputer(deps, actor, id)).computers.map((c) => c.id)).toEqual([
      "deployment",
    ]);
    expect(rows).toEqual([]);
    // Its bot joins the Team Computer the rest of its space uses, so they share files again.
    const team = computers.find((computer) => computer.scopeKey === "team:space-1:user-1");
    expect(team).toMatchObject({ scope: "team", userId: "user-1", kind: "desktop" });
    expect(bots).toEqual([
      { id: "bot-1", cloudComputerId: null, spaceId: "space-1", computerId: team?.id },
      { id: "bot-2", cloudComputerId: "x" },
    ]);
    expect(computers[0]?.cloudComputerId).toBeNull();
  });

  it("saves a shared computer by name, changing the one already there", async () => {
    const { deps, rows, saved } = makeAccountDeps("docker", { admin: true });
    const first = await saveSharedCloudComputer(deps, actor, ubuntu);
    const id = first.computers.find((c) => c.name === "Ubuntu")?.id as string;
    expect(first.computers.find((c) => c.id === id)).toMatchObject({
      shared: true,
      editable: true,
    });
    // Saved again under the same name, as after its gateway token changed: same computer, so
    // the bots that chose it stay on it.
    const again = await saveSharedCloudComputer(deps, actor, {
      ...ubuntu,
      values: { ...ubuntu.values, mcpToken: "new-token" },
    });
    expect(again.computers.filter((c) => c.name === "Ubuntu").map((c) => c.id)).toEqual([id]);
    expect(rows).toHaveLength(1);
    expect(saved(id).values.mcpToken).toBe("new-token");
    // Another name is another computer, and only admins save shared ones.
    await saveSharedCloudComputer(deps, actor, windows);
    expect(rows).toHaveLength(2);
    await expect(saveSharedCloudComputer(deps, other, ubuntu)).rejects.toThrow("Admins only");
  });

  it("checks the computer before saving and saves nothing when it fails", async () => {
    const { deps, rows } = makeAccountDeps();
    deps.verifyConnection.mockRejectedValueOnce(new Error("ConnectionRefused"));
    await expect(saveCloudComputer(deps, actor, windows)).rejects.toThrow(
      "Could not verify computer settings",
    );
    expect(rows).toEqual([]);
  });

  it("is unavailable on deployments that never route computers by Settings", async () => {
    const { deps } = makeAccountDeps("desktop");
    expect(await listAccountCloudComputers(deps, actor)).toMatchObject({
      available: false,
      defaultId: null,
      providers: [],
    });
    await expect(saveCloudComputer(deps, actor, windows)).rejects.toThrow(
      "This deployment cannot use account computer settings",
    );
  });

  it("caps how many an account can save", async () => {
    const { deps } = makeAccountDeps();
    for (let i = 0; i < 20; i++)
      await saveCloudComputer(deps, actor, { ...windows, name: `PC ${i}` });
    await expect(saveCloudComputer(deps, actor, windows)).rejects.toThrow(
      "Too many cloud computers",
    );
    await expect(saveCloudComputer(deps, other, windows)).resolves.toBeDefined();
  });
});

// The same API sanitization checks cover every settings-configurable adapter.
it.each(computerProviderDescriptors())(
  "stores $id settings without echoing any credentials",
  async (descriptor) => {
    const { deps } = makeDeps();
    const values = Object.fromEntries(
      descriptor.fields
        .filter((field) => field.required)
        .map((field) => [
          field.key,
          field.kind === "url" ? "https://gateway.example.com/mcp" : "example-value",
        ]),
    );
    const saved = await updateComputerProviderSettings(deps, actor, {
      provider: descriptor.id,
      values,
    });
    for (const field of descriptor.fields) {
      if (field.kind === "secret") {
        expect(saved.values).not.toHaveProperty(field.key);
        expect(saved.savedSecrets[field.key]).toBe(true);
      }
    }
    expect(await getComputerProviderSettings(deps, actor)).toEqual(saved);
  },
);

it("rejects unregistered providers and deployment-only providers for accounts", async () => {
  const { deps } = makeAccountDeps();
  await expect(
    updateAccountComputerSettings(deps, actor, { provider: "unknown", values: {} }),
  ).rejects.toThrow("Could not verify");
  await expect(
    updateAccountComputerSettings(deps, actor, {
      provider: "test-cloud",
      values: { apiKey: "test-key" },
    }),
  ).rejects.toThrow("Could not verify");
});

it("refuses a gateway resolving to a private address before using credentials", async () => {
  const { deps } = makeDeps();
  deps.resolveHostname.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
  await expect(
    updateComputerProviderSettings(deps, actor, { provider: "desktop", values: testDesktop }),
  ).rejects.toThrow("Could not verify");
  expect(deps.verifyConnection).not.toHaveBeenCalled();
  expect(deps.secrets.put).not.toHaveBeenCalled();
});

it("retains previous deployment connections when changing providers", async () => {
  const { deps, state } = makeDeps();
  await updateComputerProviderSettings(deps, actor, {
    provider: "desktop",
    values: testDesktop,
  });
  await updateComputerProviderSettings(deps, actor, {
    provider: "test-cloud",
    values: { apiKey: "test-key" },
  });
  const stored = JSON.parse(state.secrets.get(state.settings!.computerProviderCipher!)!);
  expect(stored).toMatchObject({
    provider: "test-cloud",
    connections: { desktop: testDesktop },
  });
});

vi.mock(
  "../../../packages/adapters/src/computer-provider-registry.js",
  () => import("../../../packages/adapters/src/fake-computer-settings.test-support.js"),
);
