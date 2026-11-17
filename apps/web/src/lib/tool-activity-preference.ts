import { createStoredPreference } from "./stored-preference";

export const TOOL_ACTIVITY_STORAGE_KEY = "rakazo.showToolActivity";

/**
 * Tool cards show unless this browser saved "off". A finished run's card is one folded line, so a
 * past reply can be traced without the chat filling with steps.
 */
export function normalizeToolActivityEnabled(raw: string | null | undefined): boolean {
  return raw?.trim().toLowerCase() !== "off";
}

export const toolActivityPreference = createStoredPreference({
  key: TOOL_ACTIVITY_STORAGE_KEY,
  parse: normalizeToolActivityEnabled,
  serialize: (enabled) => (enabled ? "on" : "off"),
});
