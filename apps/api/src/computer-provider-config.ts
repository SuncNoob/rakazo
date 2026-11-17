import { ORPCError } from "@orpc/server";
import type { SandboxProvider, SecretStore } from "@rakazo/adapter-kit";
import type {
  ResolveHostname,
  StoredCloudComputer,
  StoredComputerSettings,
} from "@rakazo/adapters";
import {
  assertSafeWebUrl,
  COMPUTER_PROVIDER_SECRET_KIND,
  computerProviderDescriptor,
  computerProviderDescriptors,
  computerSettingsForProvider,
  DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
  listCloudComputers,
  loadCloudComputer,
  loadComputerProviderSelection,
  loadAccountComputerSettings as loadSavedAccountComputerSettings,
  refreshComputerProvider,
  SHARED_COMPUTER_PROVIDER_SECRET_KIND,
  serializeCloudComputer,
} from "@rakazo/adapters";
import type {
  Actor,
  CloudComputer,
  CloudComputerChoices,
  CloudComputerList,
  CloudComputerSave,
  ComputerProviderSettings,
  ComputerProviderUpdate,
} from "@rakazo/contracts";
import { DEPLOYMENT_CLOUD_COMPUTER_ID } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  ComputerLimitError,
  ensureComputerRecord,
  Prisma,
  runAsSystem,
  teamComputerUserId,
  withTransactionRetry,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { isAdmin, requireAdmin } from "./admins.js";
import type { RouterDeps } from "./router.js";

export interface ComputerProviderConfigDeps {
  prisma: PrismaClient;
  secrets: Pick<SecretStore, "put" | "load" | "delete">;
  /** The computers this process runs, told when a connection changes; a CLI runs none. */
  sandbox?: SandboxProvider;
  env: Pick<RouterDeps["env"], "sandboxProvider" | "adminEmails" | "computerSettingsEnabled">;
  resolveHostname?: ResolveHostname;
  /** Test seam: confirm the desktop answers before saving. */
  verifyConnection?: (settings: StoredComputerSettings, signal: AbortSignal) => Promise<void>;
}

const VERIFY_TIMEOUT_MS = 20_000;

function view(
  provider: string,
  saved: StoredComputerSettings | null,
  defaultProvider: string,
  account = false,
  enabled = true,
): ComputerProviderSettings {
  if (!enabled) provider = "default";
  const values: Record<string, string> = {};
  const savedSecrets: Record<string, boolean> = {};
  if (saved && saved.provider === provider) {
    for (const field of computerProviderDescriptor(provider).fields) {
      if (field.kind === "secret") savedSecrets[field.key] = Boolean(saved.values[field.key]);
      else values[field.key] = saved.values[field.key] ?? "";
    }
  }
  return {
    provider,
    defaultProvider,
    values,
    savedSecrets,
    providers: enabled ? computerProviderDescriptors(account) : [],
  };
}

async function checkedSettings(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: ComputerProviderUpdate,
  previous: StoredComputerSettings | null,
  account = false,
): Promise<StoredComputerSettings> {
  try {
    const descriptor = computerProviderDescriptor(input.provider);
    if (account && !descriptor.capabilities.perAccount)
      throw new Error("Provider does not support account settings");
    const values = { ...input.values };
    const saved = computerSettingsForProvider(previous, input.provider)?.values ?? {};
    const destinationChanged = descriptor.fields.some(
      (field) => field.kind === "url" && (values[field.key] ?? "") !== (saved[field.key] ?? ""),
    );
    for (const field of descriptor.fields) {
      if (
        field.kind === "secret" &&
        !values[field.key] &&
        !destinationChanged &&
        (!field.destination || values[field.destination] === saved[field.destination])
      )
        values[field.key] = saved[field.key] ?? "";
    }
    descriptor.verify(values);
    const signal = AbortSignal.timeout(VERIFY_TIMEOUT_MS);
    for (const field of descriptor.fields) {
      if (field.kind === "url" && values[field.key])
        await assertSafeWebUrl(values[field.key]!, deps.resolveHostname, signal);
    }
    // Only the connection being left stays, for computers still on it; older ones are dropped.
    const connections: Record<string, Record<string, string>> | undefined =
      !account && previous ? { [previous.provider]: previous.values } : undefined;
    if (connections) delete connections[input.provider];
    const settings = {
      provider: input.provider,
      values,
      ...(connections && Object.keys(connections).length ? { connections } : {}),
    };
    if (deps.verifyConnection) await deps.verifyConnection(settings, signal);
    else await descriptor.verifyConnection?.(values, signal);
    return settings;
  } catch (error) {
    // Provider failures and schema errors can contain credentials: log only the error's class.
    getLogger().warn("computer_provider.verify_failed", {
      provider: input.provider,
      scope: account ? "account" : "deployment",
      "user.id": actor.userId,
      "error.name": error instanceof Error ? error.name : typeof error,
    });
    throw new ORPCError("BAD_REQUEST", { message: "Could not verify computer settings" });
  }
}

function encrypt(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  settings: StoredComputerSettings,
  recordId?: string,
) {
  return deps.secrets.put(
    JSON.stringify(settings),
    {
      operationId: "computer-provider-config",
      traceId: "computer-provider-config",
      spaceId: actor.spaceId,
      userId: actor.userId,
      signal: new AbortController().signal,
    },
    recordId ? { recordId } : undefined,
  );
}

export async function getComputerProviderSettings(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
): Promise<ComputerProviderSettings> {
  await requireAdmin(deps, actor.userId);
  const selection = await loadComputerProviderSelection(deps.prisma, deps.secrets);
  return view(
    selection.provider,
    selection.settings,
    deps.env.sandboxProvider,
    false,
    deploymentCanChoose(deps),
  );
}

export async function updateComputerProviderSettings(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: ComputerProviderUpdate,
): Promise<ComputerProviderSettings> {
  await requireAdmin(deps, actor.userId);
  if (input.provider !== "default" && !deploymentCanChoose(deps))
    throw new ORPCError("BAD_REQUEST", { message: "This deployment cannot use computer settings" });
  const existing = await loadComputerProviderSelection(deps.prisma, deps.secrets);
  if (input.provider === "default") {
    // Going back removes the saved keys; computers still on them restart on the default.
    const removed = await runAsSystem("an admin keeps computers on the deployment provider", () =>
      deps.prisma.$transaction(async (tx) => {
        const current = await tx.deploymentSettings.findUnique({
          where: { id: "default" },
          select: { computerProviderCipher: true },
        });
        await tx.deploymentSettings.upsert({
          where: { id: "default" },
          create: { id: "default", computerProvider: null, computerProviderCipher: null },
          update: { computerProvider: null, computerProviderCipher: null },
        });
        return current?.computerProviderCipher;
      }),
    );
    if (removed)
      await deps.secrets
        .delete(removed, DEPLOYMENT_COMPUTER_PROVIDER_RECORD)
        .catch(() => undefined);
    if (deps.sandbox) await refreshComputerProvider(deps.sandbox);
    return view("default", null, deps.env.sandboxProvider, false, deploymentCanChoose(deps));
  }
  // Blank secrets keep the saved ones, so an admin never has to see them again.
  const settings = await checkedSettings(deps, actor, input, existing.settings);
  // Owned by the deployment row, not a user or space, so no account deletion removes it.
  const stored = await encrypt(deps, actor, settings, DEPLOYMENT_COMPUTER_PROVIDER_RECORD);
  const forget = (ciphertext: string) =>
    deps.secrets.delete(ciphertext, DEPLOYMENT_COMPUTER_PROVIDER_RECORD).catch(() => undefined);
  let replaced: string | null | undefined;
  try {
    // Read what this save replaces in the same transaction, so concurrent saves each remove theirs.
    replaced = await withTransactionRetry(() =>
      runAsSystem("an admin configures computers", () =>
        deps.prisma.$transaction(
          async (tx) => {
            const current = await tx.deploymentSettings.findUnique({
              where: { id: "default" },
              select: { computerProviderCipher: true },
            });
            await tx.deploymentSettings.upsert({
              where: { id: "default" },
              create: {
                id: "default",
                computerProvider: input.provider,
                computerProviderCipher: stored.ciphertext,
              },
              update: {
                computerProvider: input.provider,
                computerProviderCipher: stored.ciphertext,
              },
            });
            return current?.computerProviderCipher;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
  } catch (error) {
    await forget(stored.ciphertext);
    throw error;
  }
  if (replaced && replaced !== stored.ciphertext) await forget(replaced);
  if (deps.sandbox) await refreshComputerProvider(deps.sandbox);
  return view(input.provider, settings, deps.env.sandboxProvider);
}

/** Where computers run while an account keeps the deployment default. */
async function deploymentProvider(deps: ComputerProviderConfigDeps) {
  // Only a saved connection that still reads counts; otherwise computers use the environment's.
  const selection = await loadComputerProviderSelection(deps.prisma, deps.secrets);
  if (!routesBySettings(deps.env.sandboxProvider) || selection.provider === "default")
    return deps.env.sandboxProvider;
  return selection.provider;
}

/** Account computer settings. */
export async function getAccountComputerSettings(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
): Promise<ComputerProviderSettings> {
  const [saved, defaultProvider] = await Promise.all([
    loadSavedAccountComputerSettings(deps.prisma, deps.secrets, actor.userId),
    deploymentProvider(deps),
  ]);
  return view(
    saved?.provider ?? "default",
    saved,
    defaultProvider,
    true,
    // An account with saved keys still sees the form, so it can go back to the default.
    Boolean(deps.env.computerSettingsEnabled) &&
      (accountCanChoose(defaultProvider) || Boolean(saved)),
  );
}

export async function updateAccountComputerSettings(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: ComputerProviderUpdate,
): Promise<ComputerProviderSettings> {
  // Those deployments run every computer on their own provider, never one chosen in Settings,
  // and one without computers has none for an account's private computers to fall back on.
  // Going back to the default stays open, so an account can always remove its saved keys.
  if (
    input.provider !== "default" &&
    (!deps.env.computerSettingsEnabled || !accountCanChoose(await deploymentProvider(deps)))
  )
    throw new ORPCError("BAD_REQUEST", {
      message: "This deployment cannot use account computer settings",
    });
  // An account can now save several; this older form edits the first, which bots use by default.
  const first =
    (await listCloudComputers(deps.prisma, deps.secrets, actor.userId)).find(
      (computer) => !computer.shared,
    ) ?? null;
  if (input.provider === "default") {
    if (first) await removeCloudComputer(deps, actor, first.id);
    return view(
      "default",
      null,
      await deploymentProvider(deps),
      true,
      Boolean(deps.env.computerSettingsEnabled),
    );
  }
  const saved = await storeCloudComputer(deps, actor, {
    existing: first,
    shared: false,
    name: first?.name,
    provider: input.provider,
    values: input.values,
  });
  if (deps.sandbox) await refreshComputerProvider(deps.sandbox);
  return view(
    saved.provider,
    saved,
    await deploymentProvider(deps),
    true,
    Boolean(deps.env.computerSettingsEnabled),
  );
}

/** Cloud computers one account, or the admins together, may save. */
const CLOUD_COMPUTER_LIMIT = 20;

/** A cloud computer as Settings shows it; only an account that may edit it sees its fields. */
function cloudView(computer: StoredCloudComputer, editable: boolean): CloudComputer {
  const values: Record<string, string> = {};
  const savedSecrets: Record<string, boolean> = {};
  if (editable && computer.settings) {
    for (const field of computerProviderDescriptor(computer.settings.provider).fields) {
      if (field.kind === "secret")
        savedSecrets[field.key] = Boolean(computer.settings.values[field.key]);
      else values[field.key] = computer.settings.values[field.key] ?? "";
    }
  }
  return {
    id: computer.id,
    name: computer.name,
    provider: computer.settings?.provider ?? "",
    shared: computer.shared,
    editable,
    values,
    savedSecrets,
  };
}

/** The cloud computers the signed-in account's bots can choose, and where the rest run. */
export async function listAccountCloudComputers(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
): Promise<CloudComputerList> {
  const [stored, admin, defaultProvider] = await Promise.all([
    listCloudComputers(deps.prisma, deps.secrets, actor.userId),
    isAdmin(deps, actor.userId),
    deploymentProvider(deps),
  ]);
  const available = Boolean(deps.env.computerSettingsEnabled) && accountCanChoose(defaultProvider);
  // Bots that chose none run on the first cloud computer their account saved, as before
  // accounts could save several; without one they follow the deployment.
  const first = stored.find((computer) => !computer.shared && computer.settings);
  return {
    computers: [
      // The deployment's own computers come first: every account's bots can run there.
      ...(available
        ? [
            {
              id: DEPLOYMENT_CLOUD_COMPUTER_ID,
              name: deploymentComputerName(defaultProvider),
              provider: defaultProvider,
              shared: true,
              editable: false,
              values: {},
              savedSecrets: {},
            },
          ]
        : []),
      ...stored.map((computer) => cloudView(computer, computer.shared ? admin : true)),
    ],
    defaultId: available ? (first?.id ?? DEPLOYMENT_CLOUD_COMPUTER_ID) : null,
    providers: available ? computerProviderDescriptors(true) : [],
    canShare: admin,
    available,
  };
}

async function requireCloudComputers(deps: ComputerProviderConfigDeps) {
  if (!deps.env.computerSettingsEnabled || !accountCanChoose(await deploymentProvider(deps)))
    throw new ORPCError("BAD_REQUEST", {
      message: "This deployment cannot use account computer settings",
    });
}

/** The name shown for the deployment's own computers; providers set only by the environment have none. */
function deploymentComputerName(provider: string) {
  return computerProviderDescriptors().find((entry) => entry.id === provider)?.displayName ?? "";
}

/**
 * What a Team Computer kept for `teamUserId` can run on: its default, then every other choice.
 * The default is the first cloud computer that person saved, else the deployment's own, which
 * then becomes a choice. Null on deployments that run every computer on their own provider.
 */
async function cloudComputerChoices(deps: ComputerProviderConfigDeps, teamUserId: string) {
  const defaultProvider = await deploymentProvider(deps);
  if (!deps.env.computerSettingsEnabled || !accountCanChoose(defaultProvider)) return null;
  const usable = (await listCloudComputers(deps.prisma, deps.secrets, teamUserId)).filter(
    (computer) => computer.settings,
  );
  const first = usable.find((computer) => !computer.shared);
  const deployment = {
    id: DEPLOYMENT_CLOUD_COMPUTER_ID,
    name: deploymentComputerName(defaultProvider),
  };
  return {
    default: first ?? deployment,
    others: [...(first ? [deployment] : []), ...usable.filter((computer) => computer !== first)],
  };
}

/**
 * What a bot in the signed-in person's current space can run on. A shared Space has one Team
 * Computer, its owner's, so these are the owner's cloud computers and the shared ones.
 */
export async function listCloudComputerChoices(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
): Promise<CloudComputerChoices> {
  const choices = await cloudComputerChoices(deps, await teamComputerUserId(deps.prisma, actor));
  return {
    defaultName: choices?.default.name ?? "",
    computers: (choices?.others ?? []).map(({ id, name }) => ({ id, name })),
  };
}

/**
 * The cloud computer to save for a bot that asks for `id`: null for its default, which is never
 * a Team Computer of its own. Refuses one the bot's Team Computer cannot run on.
 */
export async function resolveCloudComputerChoice(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  botUserId: string,
  id: string,
): Promise<string | null> {
  const choices = await cloudComputerChoices(
    deps,
    await teamComputerUserId(deps.prisma, { spaceId: actor.spaceId, userId: botUserId }),
  );
  if (!choices)
    throw new ORPCError("BAD_REQUEST", {
      message: "This deployment cannot use account computer settings",
    });
  if (id === choices.default.id) return null;
  if (!choices.others.some((computer) => computer.id === id))
    throw new ORPCError("NOT_FOUND", { message: "Cloud computer not found" });
  return id;
}

/** The cloud computer to change, when the account may change it. */
async function editableCloudComputer(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  id: string,
): Promise<StoredCloudComputer> {
  const existing = await loadCloudComputer(deps.prisma, deps.secrets, id, actor.userId);
  if (!existing) throw new ORPCError("NOT_FOUND", { message: "Cloud computer not found" });
  if (existing.shared) await requireAdmin(deps, actor.userId);
  return existing;
}

/**
 * Checks a connection against its computer and saves it: a new cloud computer, or `existing`
 * changed in place, so the bots that chose it stay on it.
 */
async function storeCloudComputer(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: {
    existing: StoredCloudComputer | null;
    shared: boolean;
    /** Named after its provider when missing. */
    name?: string;
    provider: string;
    values: Record<string, string>;
  },
): Promise<StoredComputerSettings> {
  const { existing } = input;
  const kind = input.shared ? SHARED_COMPUTER_PROVIDER_SECRET_KIND : COMPUTER_PROVIDER_SECRET_KIND;
  if (!existing) {
    const saved = await runAsSystem("count saved cloud computers", () =>
      deps.prisma.secret.count({
        where: input.shared ? { kind } : { kind, userId: actor.userId, spaceId: null },
      }),
    );
    if (saved >= CLOUD_COMPUTER_LIMIT)
      throw new ORPCError("BAD_REQUEST", { message: "Too many cloud computers" });
  }
  // Blank secrets keep the saved ones, so no one has to see them again.
  const settings = await checkedSettings(
    deps,
    actor,
    { provider: input.provider, values: input.values },
    existing?.settings ?? null,
    true,
  );
  const name = input.name?.trim() || computerProviderDescriptor(settings.provider).displayName;
  const stored = await deps.secrets.put(
    serializeCloudComputer(name, settings),
    {
      operationId: "computer-provider-config",
      traceId: "computer-provider-config",
      spaceId: actor.spaceId,
      userId: actor.userId,
      signal: new AbortController().signal,
    },
    existing ? { recordId: existing.id } : undefined,
  );
  try {
    await runAsSystem("an account saves a cloud computer", () =>
      existing
        ? deps.prisma.secret.update({
            where: { id: existing.id },
            data: { ciphertext: stored.ciphertext },
          })
        : deps.prisma.secret.create({
            // Account-level, so it outlives any one space.
            data: {
              id: stored.id,
              userId: actor.userId,
              spaceId: null,
              kind,
              ciphertext: stored.ciphertext,
            },
          }),
    );
  } catch (error) {
    await deps.secrets.delete(stored.ciphertext, stored.id).catch(() => undefined);
    throw error;
  }
  // A remote secret store keeps the replaced value until it is deleted there too.
  if (existing?.settings?.ciphertext && existing.settings.ciphertext !== stored.ciphertext)
    await deps.secrets.delete(existing.settings.ciphertext, existing.id).catch(() => undefined);
  return settings;
}

/** Adds a cloud computer, or changes one of the account's (or, for admins, a shared one). */
export async function saveCloudComputer(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: CloudComputerSave,
): Promise<CloudComputerList> {
  await requireCloudComputers(deps);
  const existing = input.id ? await editableCloudComputer(deps, actor, input.id) : null;
  const shared = existing ? existing.shared : input.shared === true;
  if (!existing && shared) await requireAdmin(deps, actor.userId);
  await storeCloudComputer(deps, actor, {
    existing,
    shared,
    name: input.name,
    provider: input.provider,
    values: input.values,
  });
  if (deps.sandbox) await refreshComputerProvider(deps.sandbox);
  return listAccountCloudComputers(deps, actor);
}

/**
 * Adds a cloud computer every account's bots can choose, or changes the shared one already
 * saved under that name, so an operator can save it again when its connection changes.
 */
export async function saveSharedCloudComputer(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  input: Omit<CloudComputerSave, "id" | "shared">,
): Promise<CloudComputerList> {
  const existing = (await listCloudComputers(deps.prisma, deps.secrets, actor.userId)).find(
    (computer) => computer.shared && computer.name === input.name,
  );
  return saveCloudComputer(
    deps,
    actor,
    existing ? { ...input, id: existing.id } : { ...input, shared: true },
  );
}

/** Removes a cloud computer. Bots that chose it go back to the default computers. */
export async function removeCloudComputer(
  deps: ComputerProviderConfigDeps,
  actor: Actor,
  id: string,
): Promise<CloudComputerList> {
  await editableCloudComputer(deps, actor, id);
  const removed = await withTransactionRetry(() =>
    runAsSystem("an account removes a cloud computer", () =>
      deps.prisma.$transaction(
        async (tx) => {
          // A computer running there would be left with a desktop nothing can reach.
          const running = await tx.computer.count({
            where: { cloudComputerId: id, state: { in: ["running", "booting"] } },
          });
          if (running > 0)
            throw new ORPCError("CONFLICT", { message: "Stop the computers running on it first" });
          // Its bots go back to the Team Computer the rest of their space uses, so they share
          // its files again instead of keeping one of their own on the default computers.
          const bots = await tx.bot.findMany({
            where: { cloudComputerId: id },
            select: {
              id: true,
              spaceId: true,
              computer: { select: { scope: true, userId: true, kind: true } },
            },
          });
          for (const bot of bots) {
            const team =
              bot.computer?.scope === "team"
                ? await ensureComputerRecord(tx, {
                    mode: "team",
                    spaceId: bot.spaceId,
                    userId: bot.computer.userId,
                    botId: bot.id,
                    kind: bot.computer.kind,
                  }).catch((error: unknown) => {
                    // At its account's computer limit it keeps the one it has, now on the default.
                    if (error instanceof ComputerLimitError) return null;
                    throw error;
                  })
                : null;
            await tx.bot.update({
              where: { id: bot.id },
              data: { cloudComputerId: null, ...(team ? { computerId: team.id } : {}) },
            });
          }
          await tx.computer.updateMany({
            where: { cloudComputerId: id },
            data: { cloudComputerId: null },
          });
          const row = await tx.secret.findUnique({
            where: { id },
            select: { id: true, ciphertext: true },
          });
          await tx.secret.deleteMany({ where: { id } });
          return row;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    ),
  );
  if (removed) await deps.secrets.delete(removed.ciphertext, removed.id).catch(() => undefined);
  if (deps.sandbox) await refreshComputerProvider(deps.sandbox);
  return listAccountCloudComputers(deps, actor);
}

function deploymentCanChoose(deps: ComputerProviderConfigDeps) {
  return Boolean(deps.env.computerSettingsEnabled) && routesBySettings(deps.env.sandboxProvider);
}

/** Whether computers on this deployment can run where Settings says. */
function routesBySettings(envProvider: string) {
  return envProvider !== "desktop" && envProvider !== "fake";
}

function accountCanChoose(deploymentProvider: string) {
  return (
    routesBySettings(deploymentProvider) && deploymentProvider !== "none" && !!deploymentProvider
  );
}

/** Where the deployment's computers run once an admin's choice in Settings applies. */
export function effectiveSandboxProvider(
  settings: { computerProvider?: string | null; computerProviderCipher?: string | null } | null,
  envProvider: string,
) {
  if (!routesBySettings(envProvider)) return envProvider;
  return (settings?.computerProviderCipher && settings.computerProvider) || envProvider;
}
