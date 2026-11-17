import * as z from "zod";
import { Id, SandboxKind } from "./ids.js";

export const ComputerModeSchema = z.enum(["team", "dedicated"]);
export type ComputerMode = z.infer<typeof ComputerModeSchema>;

/** How big a machine a cloud computer runs on. Providers without sizes ignore it. */
export const ComputerSizeSchema = z.enum(["standard", "large", "xlarge"]);
export type ComputerSize = z.infer<typeof ComputerSizeSchema>;

export const COMPUTER_UPDATE_STAGES = [
  "preparing",
  "saving",
  "recreating",
  "restoring",
  "reconnecting",
] as const;
export const ComputerUpdateSchema = z.object({
  canReleaseReservation: z.boolean().optional(),
  action: z.enum(["update", "recover"]),
  id: Id,
  botId: Id,
  name: z.string(),
  mode: ComputerModeSchema,
  status: z.enum(["queued", "running", "interrupted", "completed", "failed"]),
  stage: z.enum(COMPUTER_UPDATE_STAGES),
});
export type ComputerUpdate = z.infer<typeof ComputerUpdateSchema>;

export const ComputerStatusSchema = z.object({
  botId: Id,
  mode: ComputerModeSchema,
  kind: SandboxKind,
  state: z.enum(["stopped", "booting", "running", "suspended", "error"]),
  controlHolder: z.enum(["bot", "user", "none"]),
  controlBotId: Id.nullable(),
  takeoverRequested: z.boolean(),
  screenAvailable: z.boolean(),
  screenWidth: z.number().int().positive(),
  screenHeight: z.number().int().positive(),
  homeRevision: z.string().nullable(),
  busyBotName: z.string().nullable(),
  canUpdate: z.boolean(),
  terminalAvailable: z.boolean(),
  /** Set only while the user should see that the disk is nearly full. */
  diskFullPercent: z.number().int().min(0).max(100).optional(),
  /** True when other people share the Space, and with it this computer and its browser sign-ins. */
  shared: z.boolean().optional(),
  /** True when another person in the Space has control, so this viewer only watches. */
  controlledByOther: z.boolean().optional(),
  /** Whether the computer powers off after a while idle; false keeps it on around the clock. */
  idleSleep: z.boolean().optional(),
});
export type ComputerStatus = z.infer<typeof ComputerStatusSchema>;

export const ComputerReleaseReasonSchema = z.enum(["done", "skipped"]);
export type ComputerReleaseReason = z.infer<typeof ComputerReleaseReasonSchema>;

/** Public metadata only; adapter validation and constructor options stay server-side. */
export const ComputerProviderFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(["text", "secret", "url", "select"]),
  required: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  validation: z.enum(["public-https"]).optional(),
  /** A saved credential must be re-entered when its destination changes. */
  destination: z.string().optional(),
});
export type ComputerProviderField = z.infer<typeof ComputerProviderFieldSchema>;
export const ComputerProviderDescriptorSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  fields: z.array(ComputerProviderFieldSchema),
  capabilities: z.object({ perAccount: z.boolean() }),
});
export type ComputerProviderDescriptor = z.infer<typeof ComputerProviderDescriptorSchema>;
export const ComputerProviderSettingsSchema = z.object({
  provider: z.string(),
  defaultProvider: z.string(),
  providers: z.array(ComputerProviderDescriptorSchema),
  values: z.record(z.string(), z.string()),
  savedSecrets: z.record(z.string(), z.boolean()),
});
export type ComputerProviderSettings = z.infer<typeof ComputerProviderSettingsSchema>;
export const ComputerProviderUpdateSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  values: z.record(z.string().max(64), z.string().trim().max(4096)).default({}),
});
export type ComputerProviderUpdate = z.infer<typeof ComputerProviderUpdateSchema>;

/**
 * The deployment's own computers as a cloud computer: every account sees it and no one edits it
 * here. A bot chooses it by this id.
 */
export const DEPLOYMENT_CLOUD_COMPUTER_ID = "deployment";

/** A cloud computer bots can choose: one saved in Settings, or the deployment's own. Secrets are never returned. */
export const CloudComputerSchema = z.object({
  id: Id,
  name: z.string(),
  provider: z.string(),
  /** Saved by an admin for every account; otherwise it belongs to the signed-in account. */
  shared: z.boolean(),
  /** Whether the signed-in account may change or remove it. */
  editable: z.boolean(),
  /** Its field values and which secrets are saved, only for an account that may edit it. */
  values: z.record(z.string(), z.string()),
  savedSecrets: z.record(z.string(), z.boolean()),
});
export type CloudComputer = z.infer<typeof CloudComputerSchema>;

export const CloudComputerListSchema = z.object({
  computers: z.array(CloudComputerSchema),
  /** Where this account's bots run when they chose none; null when unavailable. */
  defaultId: Id.nullable(),
  /** Providers a cloud computer can be added on. */
  providers: z.array(ComputerProviderDescriptorSchema),
  /** Whether the signed-in account may save cloud computers for every account. */
  canShare: z.boolean(),
  /** False on deployments that run every computer on their own provider. */
  available: z.boolean(),
});
export type CloudComputerList = z.infer<typeof CloudComputerListSchema>;

/** What a bot in the current space can run on. */
export const CloudComputerChoicesSchema = z.object({
  /** The computer a bot that chose none runs on. */
  defaultName: z.string(),
  /** Every other one it can choose; empty when there is nothing to choose. */
  computers: z.array(z.object({ id: Id, name: z.string() })),
});
export type CloudComputerChoices = z.infer<typeof CloudComputerChoicesSchema>;

export const CloudComputerSaveSchema = z.object({
  /** The cloud computer to change; omitted to add one. */
  id: Id.optional(),
  /** Admins only, and only when adding: save it for every account. */
  shared: z.boolean().optional(),
  name: z.string().trim().min(1).max(60),
  provider: z.string().trim().min(1).max(64),
  /** Blank secret fields keep the ones already saved. */
  values: z.record(z.string().max(64), z.string().trim().max(4096)).default({}),
});
export type CloudComputerSave = z.infer<typeof CloudComputerSaveSchema>;

/** The vCPUs and memory each computer size provides. */
export const COMPUTER_SIZE_SPECS: Record<ComputerSize, { vcpus: number; memoryGb: number }> = {
  standard: { vcpus: 4, memoryGb: 8 },
  large: { vcpus: 8, memoryGb: 16 },
  xlarge: { vcpus: 16, memoryGb: 32 },
};
