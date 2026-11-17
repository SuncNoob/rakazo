import { expect, it, vi } from "vitest";
import { onScreenUpload, sendThroughScreen } from "./computer-screen-upload";

it("hands a file to every open screen until it closes", () => {
  const screen = vi.fn();
  const stop = onScreenUpload(screen);
  const file = new File(["x"], "art1.docx");
  sendThroughScreen("bot-1", file);
  expect(screen).toHaveBeenCalledWith("bot-1", file);
  stop();
  sendThroughScreen("bot-1", file);
  expect(screen).toHaveBeenCalledTimes(1);
});
