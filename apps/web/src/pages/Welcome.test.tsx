// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUiLocale } from "../lib/i18n";
import { WelcomePage } from "./Welcome";

vi.mock("@lingui/react", () => ({ useLingui: () => ({ i18n: { locale: "en" } }) }));
vi.mock("../lib/i18n", () => ({ setUiLocale: vi.fn(async (locale: string) => locale) }));
vi.mock("./WindowChrome", () => ({ WindowChrome: () => null }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <MemoryRouter>
        <WelcomePage />
      </MemoryRouter>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.mocked(setUiLocale).mockClear();
});

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((element) =>
    element.textContent?.startsWith(name),
  );
  if (!found) throw new Error(`no ${name} button`);
  return found;
}

it("introduces the service in the app's language and leads to sign in", () => {
  expect(container.querySelector("h1")?.textContent).toBe("Hire a bot coworker");
  const main = container.querySelector("main");
  const links = [...(main?.querySelectorAll("a") ?? [])].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
  expect(links).toContainEqual(["Sign in", "/sign-in"]);
  expect(links).toContainEqual(["Create account", "/sign-up"]);
  expect(container.querySelector("[data-rakazo-surface='welcome']")?.getAttribute("lang")).toBe(
    "en",
  );
});

it("switches the page and the app to Chinese", () => {
  act(() => button("中文").click());
  expect(container.querySelector("h1")?.textContent).toBe("招一个 Bot 同事");
  expect(button("中文").getAttribute("aria-pressed")).toBe("true");
  expect(setUiLocale).toHaveBeenCalledWith("zh-CN");
  expect(container.querySelector("[data-rakazo-surface='welcome']")?.getAttribute("lang")).toBe(
    "zh-CN",
  );
});

it("turns the badge over to the next role", () => {
  const badge = () => container.querySelector("[role='img']")?.getAttribute("aria-label");
  expect(badge()).toBe("Bot badge: Scout, Researcher");
  act(() => button("Next role").click());
  expect(badge()).toBe("Bot badge: Minute, Meeting secretary");
  expect(button("Next role").textContent).toBe("Next role 2 / 6");
});
