import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import React from "react";

// react-window reads the scrolling element from currentTarget and uses the
// outer ref for scrollToItem(). Both must point at the OverlayScrollbars viewport.
export const VirtualListScrollbar = React.forwardRef<
  HTMLElement,
  Omit<React.HTMLAttributes<HTMLDivElement>, "onScroll"> & {
    onScroll?: (event: { currentTarget: HTMLElement }) => void;
  }
>(function VirtualListScrollbar({ onScroll, style, ...props }, ref) {
  const onScrollRef = React.useRef(onScroll);
  React.useLayoutEffect(() => {
    onScrollRef.current = onScroll;
  });
  const events = React.useMemo(
    () => ({
      scroll: (instance: { elements(): { viewport: HTMLElement } }) =>
        onScrollRef.current?.({ currentTarget: instance.elements().viewport }),
    }),
    [],
  );
  const mergedStyle = React.useMemo(
    () => ({ ...style, overflow: "hidden" as const }),
    [style],
  );
  return (
    <Scrollbar
      {...props}
      ref={ref}
      defer={false}
      style={mergedStyle}
      events={events}
    />
  );
});
