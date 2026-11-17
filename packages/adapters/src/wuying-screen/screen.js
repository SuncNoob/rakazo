// Draws a Wuying cloud desktop with the Wuying Web SDK and reports its state to the app the way
// the /novnc screen pages do, through { rakazoScreen } messages to the parent frame.
(() => {
  const params = new URLSearchParams(window.location.hash.slice(1));
  // Opaque frames cannot rewrite a URL with history.replaceState. The fragment is never sent
  // in HTTP requests or Referer headers.

  const report = (state) => window.parent.postMessage({ rakazoScreen: state }, "*");

  const desktopId = params.get("desktop_id");
  const regionId = params.get("region_id") || "cn-hangzhou";
  const authCode = params.get("auth_code");
  const viewOnly = params.get("view_only") !== "false";
  // The small preview in the side panel trades detail for a lighter, smoother stream.
  const preview = params.get("preview") === "1";
  const lang = params.get("lang") || "";
  const language = lang.startsWith("zh") ? "zh-CN" : lang.startsWith("ja") ? "ja-JP" : "en-US";
  if (!desktopId || !authCode || !window.Wuying?.WebSDK) {
    report("failed");
    return;
  }

  report("connecting");
  // The SDK can stall before connecting without reporting anything.
  let connected = false;
  setTimeout(() => {
    if (!connected) report("failed");
  }, 60_000);
  const session = window.Wuying.WebSDK.createSession("rakazo-desktop", {
    iframeId: "session",
    openType: "inline",
    resourceType: "local",
    logDisabled: true,
    connectType: "desktop",
    regionId,
    userInfo: { authCode },
    desktopInfo: { desktopId, loginRegionId: regionId },
    uiConfig: {
      // By default the SDK resizes the desktop to whatever frame shows it, so opening the small
      // preview shrank Windows and the full view stretched it again, moving everything the bot
      // was about to click. One fixed size keeps the desktop still; each view scales it to fit.
      fixedResolution: { width: 1440, height: 900 },
      graphicConfig: preview ? "fluent" : "auto",
      // The app draws its own controls, errors and reconnects around the frame.
      toolbar: { visible: false },
      allowErrorDialog: false,
      hideProgressDialog: true,
      exitCheck: false,
      backgroundColor: "#000000",
      language,
    },
  });
  session.addHandle("onConnected", () => {
    // Only the user holding control may type into the desktop; everyone else watches.
    session.enableInput(!viewOnly);
    connected = true;
    report("connected");
  });
  session.addHandle("onDisConnected", () => report("disconnected"));
  session.addHandle("getConnectionTicketInfo", (data) => {
    if (data?.status === "error") report("failed");
  });
  session.addHandle("onError", () => report("failed"));
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    if (event.data?.rakazoScreenFocus) document.getElementById("session")?.focus();
    // A chat attachment lands in the desktop's Downloads folder, where the run picks it up.
    const file = event.data?.rakazoUpload;
    if (!connected || !(file instanceof File)) return;
    try {
      session.uploadFile([file], false);
    } catch {
      // The run still copies it through the gateway.
    }
  });
  window.addEventListener("pagehide", () => session.stop());
  session.start();
})();
