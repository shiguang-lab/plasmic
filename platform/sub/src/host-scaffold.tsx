import { PlasmicCanvasHost } from "@plasmicapp/host";
import { createRoot } from "react-dom/client";

export function renderHostScaffold() {
  const appRoot = document.querySelector(".app-root");
  if (appRoot) {
    if (document.querySelector(".host-ready:not([hidden])")) {
      return;
    }
    const root = createRoot(appRoot);
    return root.render(<PlasmicCanvasHost />);
  }
}

export function autoRenderHostScaffold() {
  if (
    location.pathname === "/static/host.html" ||
    /^\/static\/host\.[a-f0-9]{64}\.html$/.test(location.pathname)
  ) {
    renderHostScaffold();
  }
}
