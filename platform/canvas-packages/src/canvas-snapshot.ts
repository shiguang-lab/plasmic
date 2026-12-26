import * as React from "react";

/** Reads an external canvas snapshot during render, but schedules updates with
 * ordinary React state so `startTransition` can defer expensive redraws.
 * `useSyncExternalStore` would force those updates to stay urgent. */
export function useCanvasSnapshot<T>(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => T,
): T {
  "use no memo";
  const [, setRevision] = React.useState(0);
  const snapshot = getSnapshot();
  const committedSnapshot = React.useRef(snapshot);

  React.useLayoutEffect(() => {
    committedSnapshot.current = snapshot;
  }, [snapshot]);

  React.useLayoutEffect(() => {
    let active = true;
    const onChange = () => {
      if (active) {
        setRevision((current) => current + 1);
      }
    };
    const unsubscribe = subscribe(onChange);
    if (!Object.is(getSnapshot(), committedSnapshot.current)) {
      setRevision((current) => current + 1);
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [subscribe, getSnapshot]);

  return snapshot;
}
