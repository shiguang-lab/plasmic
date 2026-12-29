export type ExportFormat = "png" | "jpeg" | "webp" | "pdf" | "svg";

export type ExportColorProfile = "same" | "srgb" | "display-p3";
export type ExportImageResampling = "detailed" | "basic";
export type ExportQualityPreset = "high" | "medium" | "low";

export type ExportConstraint =
  | { type: "scale"; value: number }
  | { type: "width"; value: number }
  | { type: "height"; value: number };

export interface ExportSetting {
  id: string;
  format: ExportFormat;
  constraint: ExportConstraint;
  suffix: string;
  colorProfile: ExportColorProfile;
  imageResampling: ExportImageResampling;
  contentsOnly: boolean;
  includeBoundingBox: boolean;
  svgIdAttribute: boolean;
  svgOutlineText: boolean;
  backgroundColor?: string | null;
  quality: number;
}

export const EXPORT_COLOR_PROFILES: readonly ExportColorProfile[] = [
  "same",
  "srgb",
  "display-p3",
];

export const EXPORT_IMAGE_RESAMPLING_MODES: readonly ExportImageResampling[] = [
  "detailed",
  "basic",
];

export const EXPORT_QUALITY_VALUES: Record<ExportQualityPreset, number> = {
  high: 90,
  medium: 75,
  low: 50,
};

export function qualityToPreset(quality: number): ExportQualityPreset {
  if (quality >= 85) {
    return "high";
  }
  if (quality >= 60) {
    return "medium";
  }
  return "low";
}

export function defaultQualityForFormat(format: ExportFormat): number {
  return format === "pdf"
    ? EXPORT_QUALITY_VALUES.medium
    : EXPORT_QUALITY_VALUES.high;
}

export function formatShowsQuality(format: ExportFormat): boolean {
  return format === "jpeg" || format === "webp" || format === "pdf";
}

export function formatShowsImageResampling(format: ExportFormat): boolean {
  return format !== "svg";
}

export function formatShowsIgnoreOverlapping(format: ExportFormat): boolean {
  return format !== "pdf";
}

export function formatShowsSvgOptions(format: ExportFormat): boolean {
  return format === "svg";
}

export const EXPORT_FORMATS: readonly ExportFormat[] = [
  "png",
  "jpeg",
  "webp",
  "pdf",
  "svg",
];

export const EXPORT_SCALE_PRESETS: readonly number[] = [
  0.5, 1, 1.5, 2, 3, 4,
];

export const MAX_EXPORT_SIDE = 16383;
export const MAX_EXPORT_PIXELS = 40_000_000;
export const MIN_EXPORT_SCALE = 0.1;
export const MAX_EXPORT_SCALE = 16;

const VALID_FORMATS = new Set<string>(EXPORT_FORMATS);
const VALID_COLOR_PROFILES = new Set<string>(EXPORT_COLOR_PROFILES);
const VALID_RESAMPLING = new Set<string>(EXPORT_IMAGE_RESAMPLING_MODES);

export function formatExtension(format: ExportFormat): string {
  return format === "jpeg" ? ".jpg" : `.${format}`;
}

export function formatNumberCompact(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return String(Number(value.toFixed(2)));
}

export function formatConstraint(constraint: ExportConstraint): string {
  if (constraint.type === "scale") {
    return `${formatNumberCompact(constraint.value)}x`;
  }
  if (constraint.type === "width") {
    return `${Math.round(constraint.value)}w`;
  }
  return `${Math.round(constraint.value)}h`;
}

export function defaultExportSuffix(constraint: ExportConstraint): string {
  if (constraint.type === "scale") {
    if (constraint.value === 1) {
      return "";
    }
    return `@${formatNumberCompact(constraint.value)}x`;
  }
  return `@${formatConstraint(constraint)}`;
}

export function parseConstraintInput(raw: string): ExportConstraint | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)\s*([xwh])?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  const unit = match[2] ?? "x";
  if (unit === "w") {
    return {
      type: "width",
      value: Math.min(MAX_EXPORT_SIDE, Math.max(1, Math.round(num))),
    };
  }
  if (unit === "h") {
    return {
      type: "height",
      value: Math.min(MAX_EXPORT_SIDE, Math.max(1, Math.round(num))),
    };
  }
  return {
    type: "scale",
    value: Math.min(MAX_EXPORT_SCALE, Math.max(MIN_EXPORT_SCALE, Number(num.toFixed(2)))),
  };
}

let idCounter = 0;

export function makeExportSettingId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `exp-${Date.now().toString(36)}-${idCounter}`;
}

export function createDefaultExportSetting(
  overrides: Partial<ExportSetting> = {},
): ExportSetting {
  const format: ExportFormat = overrides.format ?? "png";
  const constraint: ExportConstraint = overrides.constraint ?? {
    type: "scale",
    value: 1,
  };
  return {
    id: overrides.id ?? makeExportSettingId(),
    format,
    constraint,
    suffix:
      overrides.suffix !== undefined
        ? overrides.suffix
        : defaultExportSuffix(constraint),
    colorProfile: overrides.colorProfile ?? "same",
    imageResampling: overrides.imageResampling ?? "detailed",
    contentsOnly: overrides.contentsOnly ?? true,
    includeBoundingBox: overrides.includeBoundingBox ?? false,
    svgIdAttribute: overrides.svgIdAttribute ?? false,
    svgOutlineText: overrides.svgOutlineText ?? true,
    backgroundColor:
      overrides.backgroundColor !== undefined
        ? overrides.backgroundColor
        : null,
    quality:
      overrides.quality !== undefined
        ? Math.min(100, Math.max(1, Math.round(overrides.quality)))
        : defaultQualityForFormat(format),
  };
}

function normalizeSetting(raw: unknown): ExportSetting | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const format =
    typeof record.format === "string" && VALID_FORMATS.has(record.format)
      ? (record.format as ExportFormat)
      : "png";
  let constraint: ExportConstraint = { type: "scale", value: 1 };
  const rawConstraint = record.constraint;
  if (rawConstraint && typeof rawConstraint === "object" && !Array.isArray(rawConstraint)) {
    const c = rawConstraint as Record<string, unknown>;
    const val = Number(c.value);
    if (Number.isFinite(val) && val > 0) {
      if (c.type === "width") {
        constraint = {
          type: "width",
          value: Math.min(MAX_EXPORT_SIDE, Math.max(1, Math.round(val))),
        };
      } else if (c.type === "height") {
        constraint = {
          type: "height",
          value: Math.min(MAX_EXPORT_SIDE, Math.max(1, Math.round(val))),
        };
      } else {
        constraint = {
          type: "scale",
          value: Math.min(MAX_EXPORT_SCALE, Math.max(MIN_EXPORT_SCALE, Number(val.toFixed(2)))),
        };
      }
    }
  }
  const suffix =
    typeof record.suffix === "string"
      ? record.suffix.slice(0, 40)
      : defaultExportSuffix(constraint);
  const qualityNum = Number(record.quality);
  const quality = Number.isFinite(qualityNum)
    ? Math.min(100, Math.max(1, Math.round(qualityNum)))
    : defaultQualityForFormat(format);
  const colorProfile =
    typeof record.colorProfile === "string" &&
    VALID_COLOR_PROFILES.has(record.colorProfile)
      ? (record.colorProfile as ExportColorProfile)
      : "same";
  const imageResampling =
    typeof record.imageResampling === "string" &&
    VALID_RESAMPLING.has(record.imageResampling)
      ? (record.imageResampling as ExportImageResampling)
      : "detailed";
  const backgroundColor =
    typeof record.backgroundColor === "string" && record.backgroundColor.trim()
      ? record.backgroundColor.trim().slice(0, 64)
      : null;
  return {
    id:
      typeof record.id === "string" && record.id.trim()
        ? record.id.trim().slice(0, 64)
        : makeExportSettingId(),
    format,
    constraint,
    suffix,
    colorProfile,
    imageResampling,
    contentsOnly: record.contentsOnly !== false,
    includeBoundingBox: Boolean(record.includeBoundingBox),
    svgIdAttribute: Boolean(record.svgIdAttribute),
    svgOutlineText: record.svgOutlineText !== false,
    backgroundColor,
    quality,
  };
}

export function parseExportSettings(
  raw: string | null | undefined,
): ExportSetting[] {
  if (!raw || typeof raw !== "string") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const result: ExportSetting[] = [];
    for (const item of parsed) {
      const normalized = normalizeSetting(item);
      if (normalized) {
        result.push(normalized);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function serializeExportSettings(
  settings: readonly ExportSetting[],
): string | null {
  if (!settings.length) {
    return null;
  }
  return JSON.stringify(
    settings.map((setting) => ({
      id: setting.id,
      format: setting.format,
      constraint: setting.constraint,
      suffix: setting.suffix,
      colorProfile: setting.colorProfile,
      imageResampling: setting.imageResampling,
      contentsOnly: setting.contentsOnly,
      includeBoundingBox: setting.includeBoundingBox,
      svgIdAttribute: setting.svgIdAttribute,
      svgOutlineText: setting.svgOutlineText,
      ...(setting.backgroundColor ? { backgroundColor: setting.backgroundColor } : {}),
      quality: setting.quality,
    })),
  );
}

export function exportSettingSignature(setting: ExportSetting): string {
  return JSON.stringify([
    setting.format,
    setting.constraint.type,
    setting.constraint.value,
    setting.suffix,
    setting.colorProfile,
    setting.imageResampling,
    setting.contentsOnly,
    setting.includeBoundingBox,
    setting.svgIdAttribute,
    setting.svgOutlineText,
    setting.backgroundColor ?? null,
    setting.quality,
  ]);
}

export function areExportSettingsEqual(
  a: readonly ExportSetting[],
  b: readonly ExportSetting[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every(
    (item, index) => exportSettingSignature(item) === exportSettingSignature(b[index]),
  );
}

export function resolveExportScale(
  constraint: ExportConstraint,
  baseWidth: number,
  baseHeight: number,
): number {
  if (constraint.type === "scale") {
    return Math.min(MAX_EXPORT_SCALE, Math.max(MIN_EXPORT_SCALE, constraint.value));
  }
  if (constraint.type === "width") {
    return baseWidth > 0 ? constraint.value / baseWidth : 1;
  }
  return baseHeight > 0 ? constraint.value / baseHeight : 1;
}

export function estimateExportDimensions(
  constraint: ExportConstraint,
  baseWidth: number,
  baseHeight: number,
): { width: number; height: number; scale: number; exceedsLimit: boolean } {
  const safeW = Math.max(0, baseWidth);
  const safeH = Math.max(0, baseHeight);
  const scale = resolveExportScale(constraint, safeW, safeH);
  const width = Math.max(1, Math.round(safeW * scale));
  const height = Math.max(1, Math.round(safeH * scale));
  const exceedsLimit =
    width > MAX_EXPORT_SIDE ||
    height > MAX_EXPORT_SIDE ||
    width * height > MAX_EXPORT_PIXELS;
  return { width, height, scale, exceedsLimit };
}

function sanitizeSegment(segment: string, fallback: string): string {
  const cleaned = segment
    .normalize("NFKC")
    .trim()
    .replace(/[<>:"\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\-]+|[.\-]+$/g, "")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

/**
 * Formats a relative export path following Figma's `/` folder convention:
 * `icon/home` + suffix `@2x` + format `png` -> `icon/home@2x.png`.
 */
export function formatExportRelativePath(
  layerName: string,
  setting: Pick<ExportSetting, "format" | "suffix">,
  fallbackName = "Layer",
): string {
  const rawParts = String(layerName || "")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "." && part !== "..");
  const safeParts = rawParts.length
    ? rawParts.map((part, idx) =>
        sanitizeSegment(part, idx === rawParts.length - 1 ? fallbackName : "group"),
      )
    : [sanitizeSegment(fallbackName, "Layer")];
  const rawSuffix = String(setting.suffix || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .slice(0, 40);
  const lastIndex = safeParts.length - 1;
  safeParts[lastIndex] = `${safeParts[lastIndex]}${rawSuffix}${formatExtension(setting.format)}`;
  return safeParts.join("/");
}

export function dedupeExportRelativePath(
  relativePath: string,
  usedPaths: Set<string>,
): string {
  const normalized = relativePath.toLowerCase();
  if (!usedPaths.has(normalized)) {
    usedPaths.add(normalized);
    return relativePath;
  }
  const slash = relativePath.lastIndexOf("/");
  const dir = slash >= 0 ? relativePath.slice(0, slash + 1) : "";
  const file = slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : "";
  for (let i = 2; i < 10000; i += 1) {
    const candidate = `${dir}${stem}-${i}${ext}`;
    const key = candidate.toLowerCase();
    if (!usedPaths.has(key)) {
      usedPaths.add(key);
      return candidate;
    }
  }
  const fallback = `${dir}${stem}-${Date.now()}${ext}`;
  usedPaths.add(fallback.toLowerCase());
  return fallback;
}

export interface LayerExportItem {
  id: string;
  name: string;
  relativePath: string;
  frameUuid: string;
  elementUuid?: string;
  format: ExportFormat;
  constraint: ExportConstraint;
  colorProfile?: ExportColorProfile;
  imageResampling?: ExportImageResampling;
  contentsOnly: boolean;
  includeBoundingBox: boolean;
  svgIdAttribute?: boolean;
  svgOutlineText?: boolean;
  backgroundColor?: string | null;
  quality: number;
  baseWidth?: number;
  baseHeight?: number;
  svgSource?: string;
}

export interface LayerExportPayload {
  requestId?: string;
  mode: "save" | "preview" | "clipboard";
  items: LayerExportItem[];
  zip?: boolean;
  mergePdf?: boolean;
  defaultName?: string;
}

export interface LayerExportFailure {
  id: string;
  name: string;
  error: string;
}

export interface LayerExportResult {
  ok?: boolean;
  canceled?: boolean;
  dataUrl?: string;
  error?: string;
  width?: number;
  height?: number;
  bytes?: number;
  destination?: string;
  zipped?: boolean;
  mergedPdf?: boolean;
  exported?: { id: string; path: string; relativePath: string; bytes: number }[];
  failed?: LayerExportFailure[];
}
