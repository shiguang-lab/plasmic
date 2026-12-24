import type { PreviewDevice } from "@plasmic-shared/preview";
export type PreviewViewportMode = PreviewDevice;
export type PreviewScaleMode = "fit" | "actual";

export interface PreviewViewport {
  viewport: PreviewViewportMode;
  width: number;
  height: number;
}

export interface ArtboardViewportInput {
  isPage: boolean;
  width: number;
  height: number;
  widthHug: boolean;
  heightHug: boolean;
}

export const MIN_VIEWPORT_DIMENSION = 240;
export const MAX_VIEWPORT_DIMENSION = 16384;
const MOBILE_TABLET_MAX_WIDTH = 1024;
const MAX_INITIAL_VIEWPORT_HEIGHT = 1200;
const DEFAULT_MOBILE_VIEWPORT_HEIGHT = 844;
const DEFAULT_TABLET_VIEWPORT_HEIGHT = 1024;

/** Legacy phone/tablet URL modes map to custom dimensions without hardware chrome. */
export function parseViewportMode(value: string | null): PreviewViewportMode {
  return value === "phone" || value === "tablet" || value === "custom"
    ? "custom"
    : "desktop";
}

export function isViewportDimension(value: number) {
  return (
    Number.isInteger(value) &&
    value >= MIN_VIEWPORT_DIMENSION &&
    value <= MAX_VIEWPORT_DIMENSION
  );
}

/** Resolve the natural preview viewport for a page artboard. */
export function resolveArtboardViewport(
  input: ArtboardViewportInput,
): PreviewViewport {
  const { isPage, width, height, widthHug, heightHug } = input;
  if (!isPage || widthHug || !isViewportDimension(width)) {
    return { viewport: "desktop", width, height };
  }
  if (width < MOBILE_TABLET_MAX_WIDTH) {
    const resolvedHeight =
      !heightHug &&
      isViewportDimension(height) &&
      height <= MAX_INITIAL_VIEWPORT_HEIGHT
        ? height
        : width <= 480
          ? DEFAULT_MOBILE_VIEWPORT_HEIGHT
          : DEFAULT_TABLET_VIEWPORT_HEIGHT;
    return { viewport: "custom", width, height: resolvedHeight };
  }
  // Keep every fixed-width page artboard (including 1440×1024) at its authored
  // size; only width-hug pages or manual selection use Responsive window.
  const resolvedHeight =
    !heightHug && isViewportDimension(height)
      ? height
      : Math.min(
          MAX_VIEWPORT_DIMENSION,
          Math.max(768, Math.round(width * 0.75)),
        );
  return { viewport: "custom", width, height: resolvedHeight };
}

/** Keep the iframe's CSS viewport intact; only scale its presentation. */
export function getViewportScale(
  available: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  return Math.min(
    1,
    Math.max(1, available.width - 40) / viewport.width,
    Math.max(1, available.height - 40) / viewport.height,
  );
}
