import styles from "../ui/EditorLayout.module.less";
import { usePreviewCtx, usePreviewSelector } from "@/wab/client/components/live/PreviewCtx";
import { PreviewFrame } from "@/wab/client/components/live/PreviewFrame";
import { PreviewTopBar } from "@/wab/client/components/live/PreviewTopBar";
import { TopFrameObserver } from "@/wab/client/components/studio/TopFrameObserver";
import { fixStudioIframePositionAndOverflow } from "@/wab/client/dom-utils";
import { PREVIEW_SHORTCUTS } from "@/wab/client/shortcuts/preview/preview-shortcuts";
import { useBindShortcutHandlers } from "@/wab/client/shortcuts/shortcut-handler";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { spawn } from "@/wab/shared/common";
import * as React from "react";

interface PreviewProps {
  studioCtx: StudioCtx;
}

function Preview(props: PreviewProps) {
  const { studioCtx } = props;

  const previewCtx = usePreviewCtx();
  const full = usePreviewSelector(previewCtx, (state) => state.previewData?.full ?? false);
  const isLive = usePreviewSelector(previewCtx, (state) => state.isLive);
  const refreshKey = usePreviewSelector(previewCtx, (state) => state.refreshKey);
  const [dimensions, setDimensions] = React.useState<{
    width: number;
    height: number;
  }>();
  const [scaleMetrics, setScaleMetrics] = React.useState<{
    scale: number;
    fitScale: number;
  }>();

  React.useEffect(() => {
    fixStudioIframePositionAndOverflow();
  }, [studioCtx]);

  useBindShortcutHandlers(
    document.body,
    PREVIEW_SHORTCUTS,
    !full
      ? {
          EXIT_PREVIEW_MODE: () => {
            spawn(previewCtx.stopLiveMode());
          },
        }
      : {},
  );
  return (
    <div
      className={styles.root}
      style={{
        display: "flex",
        flexDirection: "column",
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      }}
    >
      {!full && isLive && (
        <TopFrameObserver preview={true} />
      )}
      {!full && isLive && (
        <PreviewTopBar dimensions={dimensions} scaleMetrics={scaleMetrics} />
      )}
      <PreviewFrame
        key={refreshKey}
        previewCtx={previewCtx}
        onDimensionsChange={setDimensions}
        onScaleChange={setScaleMetrics}
      />
    </div>
  );
}

export default Preview;
