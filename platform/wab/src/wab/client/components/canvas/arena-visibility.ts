import React from "react";

/**
 * Tracks whether the enclosing CanvasArenaShell is the currently visible arena.
 * Cached/background arenas stay mounted with `content-visibility: hidden` so
 * switching back is instant, while viewport-driven hooks skip subscribing and
 * mutating hidden DOM until the arena becomes visible again.
 * Defaults to `true` outside a CanvasArenaShell.
 */
export const ArenaVisibilityContext = React.createContext<boolean>(true);

export function useIsArenaVisible(): boolean {
  return React.useContext(ArenaVisibilityContext);
}
