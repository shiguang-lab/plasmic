import { handleError, normalizeError } from "@/wab/client/ErrorNotifications";
import Button from "@/wab/client/components/widgets/Button";
import { useI18n } from "@/wab/client/i18n";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import {
  useStudioSelection,
  useViewSelection,
} from "@/wab/client/studio-ctx/selection-state";
import React from "react";
import { ErrorBoundary } from "react-error-boundary";
import { useShallow } from "zustand/react/shallow";

/**
 * Resets a localized Studio boundary automatically when canvas selection or
 * active frame changes, only subscribing while the fallback is mounted.
 */
function SelectionAutoReset({
  studioCtx,
  resetErrorBoundary,
}: {
  studioCtx: StudioCtx;
  resetErrorBoundary: () => void;
}) {
  const [frames, view] = useStudioSelection(
    studioCtx,
    useShallow((state) => [state.frames, state.view] as const),
  );
  const targets = useViewSelection(
    view && !view.isDisposed ? view : undefined,
    (state) => state.targets,
  );
  const initialRef = React.useRef({ frames, view, targets });
  React.useEffect(() => {
    if (
      initialRef.current.frames !== frames ||
      initialRef.current.view !== view ||
      initialRef.current.targets !== targets
    ) {
      resetErrorBoundary();
    }
  }, [frames, view, targets, resetErrorBoundary]);
  return null;
}

function StudioPanelFallback({
  studioCtx,
  resetErrorBoundary,
  className,
}: {
  studioCtx: StudioCtx;
  resetErrorBoundary: () => void;
  className?: string;
}) {
  const { t: uiT } = useI18n();
  return (
    <div className={className ?? "p-md flex flex-col gap-sm"}>
      <SelectionAutoReset
        studioCtx={studioCtx}
        resetErrorBoundary={resetErrorBoundary}
      />
      <span>{uiT("Error")}</span>
      <Button size="small" onClick={resetErrorBoundary}>
        {uiT("Retry")}
      </Button>
    </div>
  );
}

/**
 * Isolates volatile canvas overlays and inspector subtrees from React 19's
 * root-unmounting `onUncaughtError` while still logging/reporting via `handleError`.
 */
export function StudioErrorBoundary({
  studioCtx,
  resetKeys,
  fallback,
  fallbackClassName,
  fallbackWrapperClassName,
  children,
}: {
  studioCtx: StudioCtx;
  resetKeys?: unknown[];
  fallback?: "none" | "panel";
  fallbackClassName?: string;
  fallbackWrapperClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <ErrorBoundary
      resetKeys={resetKeys}
      onError={(error) => handleError(normalizeError(error))}
      fallbackRender={({ resetErrorBoundary }) => {
        if (fallback === "none") {
          return (
            <SelectionAutoReset
              studioCtx={studioCtx}
              resetErrorBoundary={resetErrorBoundary}
            />
          );
        }
        const panel = (
          <StudioPanelFallback
            studioCtx={studioCtx}
            resetErrorBoundary={resetErrorBoundary}
            className={fallbackClassName}
          />
        );
        return fallbackWrapperClassName ? (
          <div className={fallbackWrapperClassName}>{panel}</div>
        ) : (
          panel
        );
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
