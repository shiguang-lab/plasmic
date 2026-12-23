import * as React from "react";

interface NavigationEntry {
  index: number;
}
function readEntry(): NavigationEntry | undefined {
  const entry = window.history.state?.plasmicNavigation;
  return entry && Number.isInteger(entry.index) ? entry : undefined;
}

export function usePublishedRoute() {
  // PublishedPage is client-only; read the destination before its first paint.
  const [hash, setHash] = React.useState(() => window.location.hash);

  const commit = React.useCallback(() => {
    setHash(window.location.hash);
  }, []);

  React.useEffect(() => {
    if (!readEntry()) {
      window.history.replaceState({ ...window.history.state, plasmicNavigation: { index: 0 } }, "");
    }
    commit();
    window.addEventListener("popstate", commit);
    window.addEventListener("hashchange", commit);
    return () => {
      window.removeEventListener("popstate", commit);
      window.removeEventListener("hashchange", commit);
    };
  }, [commit]);

  const navigate = React.useCallback(async (href: string, replace: boolean) => {
    if (href === window.location.pathname + window.location.hash) { return; }
    const entry: NavigationEntry = {
      index: (readEntry()?.index ?? 0) + (replace ? 0 : 1),
    };
    window.history[replace ? "replaceState" : "pushState"]({ ...window.history.state, plasmicNavigation: entry }, "", href);
    commit();
  }, [commit]);

  const goBack = React.useCallback(() => {
    if ((readEntry()?.index ?? 0) > 0) { window.history.back(); }
  }, []);
  return { hash, navigate, goBack };
}
