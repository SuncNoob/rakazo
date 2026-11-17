/**
 * Chat attachments an open Wuying screen sends straight to the bot's desktop through the Web
 * SDK. The run then finds each one in place and does not copy it over the gateway again.
 */
type Listener = (botId: string, file: File) => void;

const listeners = new Set<Listener>();

export function onScreenUpload(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function sendThroughScreen(botId: string, file: File): void {
  for (const listener of listeners) listener(botId, file);
}
