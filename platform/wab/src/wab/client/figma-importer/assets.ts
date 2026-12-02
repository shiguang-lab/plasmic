import { AppCtx } from "@/wab/client/app-ctx";
import {
  SiteOps,
  uploadSvgImage,
} from "@/wab/client/components/canvas/site-ops";
import {
  ImageAssetOpts,
  ResizableImage,
  maybeUploadImage,
  parseImage,
} from "@/wab/client/dom-utils";
import { vectorNodeTypes } from "@/wab/client/figma-importer/constants";
import { processSvgLocally } from "@/wab/client/figma-importer/local-svgo";
import { SceneNode } from "@/wab/client/figma-importer/plugin-types";
import { FigmaData } from "@/wab/client/figma-importer/types";
import { ensure } from "@/wab/shared/common";
import { ImageAssetType } from "@/wab/shared/core/image-asset-type";
import { imageDataUriToBlob } from "@/wab/shared/data-urls";
import { ImageAsset } from "@/wab/shared/model/classes";
import { keys } from "lodash";

const FIGMA_UPLOAD_CONCURRENCY = 8;
const FIGMA_RASTER_UPLOAD_CONCURRENCY = 4;
const MAX_FIGMA_IMAGE_DIM = 2560;
const COMPRESS_DATA_URL_THRESHOLD = 350 * 1024;
const UPLOAD_REQUEST_TIMEOUT_MS = 45_000;

type UploadedAssetResult = {
  imageResult: ResizableImage;
  opts: ImageAssetOpts;
};

/**
 * Shared in-flight and resolved asset cache used during a Figma import so
 * identical bitmaps and SVGs across nodes or pages are uploaded only once.
 */
export interface FigmaUploadCache {
  rasterImages: Map<string, Promise<UploadedAssetResult>>;
  processedSvgs: Map<string, ReturnType<AppCtx["api"]["processSvg"]>>;
  svgNodes: Map<string, Promise<UploadedAssetResult>>;
}

export function createFigmaUploadCache(): FigmaUploadCache {
  return {
    rasterImages: new Map(),
    processedSvgs: new Map(),
    svgNodes: new Map(),
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await fn(items[index], index);
      }
    }),
  );
  return results;
}

function cloneAssetResult(result: UploadedAssetResult): UploadedAssetResult {
  return {
    imageResult: result.imageResult,
    opts: { ...result.opts },
  };
}

async function withUploadTimeout<T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = UPLOAD_REQUEST_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function compressRasterImageForUpload(
  image: ResizableImage,
): Promise<ResizableImage> {
  if (
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function" ||
    !image.url.startsWith("data:image/") ||
    image.url.startsWith("data:image/svg+xml") ||
    image.url.startsWith("data:image/gif")
  ) {
    return image;
  }
  const maxDim = Math.max(image.width, image.height);
  if (
    maxDim <= MAX_FIGMA_IMAGE_DIM &&
    image.url.length <= COMPRESS_DATA_URL_THRESHOLD
  ) {
    return image;
  }
  const scale =
    maxDim > MAX_FIGMA_IMAGE_DIM ? MAX_FIGMA_IMAGE_DIM / maxDim : 1;
  const targetWidth = Math.max(1, Math.round(image.width * scale));
  const targetHeight = Math.max(1, Math.round(image.height * scale));
  try {
    const compressedUrl = await withUploadTimeout(
      (async () => {
        const bitmap = await createImageBitmap(imageDataUriToBlob(image.url));
        try {
          const canvas = document.createElement("canvas");
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            return undefined;
          }
          ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
          return canvas.toDataURL("image/webp", 0.88);
        } finally {
          bitmap.close();
        }
      })(),
      "Image compression",
      10_000,
    );
    if (
      compressedUrl &&
      compressedUrl.startsWith("data:image/webp") &&
      (maxDim > MAX_FIGMA_IMAGE_DIM || compressedUrl.length < image.url.length)
    ) {
      return new ResizableImage(
        compressedUrl,
        targetWidth,
        targetHeight,
        image.actualAspectRatio,
      );
    }
  } catch {
    // Fall back to the original image when canvas decoding/encoding is unsupported.
  }
  return image;
}

function withFigmaUploadAppCtx(
  appCtx: AppCtx,
  cache?: FigmaUploadCache,
): AppCtx {
  const cachedProcessSvg: AppCtx["api"]["processSvg"] = (req) => {
    const run = () => {
      const local = processSvgLocally(req.svgXml);
      if (local) {
        return Promise.resolve(local);
      }
      return withUploadTimeout(appCtx.api.processSvg(req), "SVG processing");
    };
    if (!cache) {
      return run();
    }
    const existing = cache.processedSvgs.get(req.svgXml);
    if (existing) {
      return existing;
    }
    const promise = run().catch((err) => {
      cache.processedSvgs.delete(req.svgXml);
      throw err;
    });
    cache.processedSvgs.set(req.svgXml, promise);
    return promise;
  };
  const boundedUploadImageFile: AppCtx["api"]["uploadImageFile"] = (req) =>
    withUploadTimeout(appCtx.api.uploadImageFile(req), "Image upload");
  const cachedApi = new Proxy(appCtx.api, {
    get(target, prop) {
      if (prop === "processSvg") {
        return cachedProcessSvg;
      }
      if (prop === "uploadImageFile") {
        return boundedUploadImageFile;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function"
        ? (...args: unknown[]) => Reflect.apply(value, target, args)
        : value;
    },
  });
  return new Proxy(appCtx, {
    get(target, prop) {
      if (prop === "api") {
        return cachedApi;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function"
        ? (...args: unknown[]) => Reflect.apply(value, target, args)
        : value;
    },
  });
}

export async function uploadFigmaImages(
  figmaData: FigmaData,
  appCtx: AppCtx,
  cache: FigmaUploadCache = createFigmaUploadCache(),
) {
  const hashes = [...keys(figmaData.i)];
  const uploadCtx = withFigmaUploadAppCtx(appCtx, cache);
  const entries = await mapWithConcurrency(
    hashes,
    FIGMA_RASTER_UPLOAD_CONCURRENCY,
    async (hash) => {
      let promise = cache.rasterImages.get(hash);
      if (!promise) {
        const imageData = figmaData.i[hash];
        promise = (async () => {
          const parsed = await parseImage(uploadCtx, imageData);
          const image = parsed
            ? await compressRasterImageForUpload(parsed)
            : undefined;
          const { imageResult, opts } = image
            ? await maybeUploadImage(
                uploadCtx,
                image,
                ImageAssetType.Picture,
                "(unnamed)",
              )
            : { imageResult: undefined, opts: undefined };
          return {
            imageResult: ensure(
              imageResult,
              "There should be a resulting image after upload",
            ),
            opts: ensure(opts, "There should be a resulting opts after upload"),
          };
        })().catch((err) => {
          cache.rasterImages.delete(hash);
          throw err;
        });
        cache.rasterImages.set(hash, promise);
      }
      return [hash, cloneAssetResult(await promise)] as const;
    },
  );
  return new Map<string, UploadedAssetResult>(entries);
}

export function createImageAssets(
  uploadedImages: Map<
    string,
    { imageResult: ResizableImage; opts: ImageAssetOpts }
  >,
  siteOps: SiteOps,
) {
  const imageAssets: Map<string, ImageAsset> = new Map();
  uploadedImages.forEach((imageParams, hash) => {
    const { imageResult, opts } = imageParams;
    const asset = siteOps.createImageAsset(imageResult, opts).asset;
    imageAssets.set(hash, asset);
  });
  return imageAssets;
}

export function renameImageAssets(
  siteOps: SiteOps,
  imagesToRename: Map<string, string>,
  imageAssets: Map<string, ImageAsset>,
) {
  imagesToRename.forEach((name, hash) => {
    const imageAsset = ensure(
      imageAssets.get(hash),
      "Should have image asset created for hash",
    );
    siteOps.renameImageAsset(imageAsset, name);
  });
}

async function uploadAssetFromNode(
  node: SceneNode,
  appCtx: AppCtx,
  cache?: FigmaUploadCache,
): Promise<UploadedAssetResult | undefined> {
  if (!("svgData" in node)) {
    // An invisible node. Just discard it.
    return undefined;
  }

  // For Vector node types, attempt to use the svg dimensions as in figma
  // they're usually managed via strokes.
  const nodeWidth = node.width;
  const nodeHeight = node.height;
  const isVector = vectorNodeTypes.includes(node.type);
  const xml = ensure(node.svgData, "Checked before");

  const upload = async () => {
    const { imageResult, opts } = await uploadSvgImage(
      xml,
      isVector,
      nodeWidth,
      nodeHeight,
      cache ? withFigmaUploadAppCtx(appCtx, cache) : withFigmaUploadAppCtx(appCtx),
      node.name,
    );
    return {
      imageResult: ensure(
        imageResult,
        "There should be a resulting image after upload",
      ),
      opts: ensure(opts, "There should be a resulting opts after upload"),
    };
  };

  if (!cache) {
    return upload();
  }

  const cacheKey = `${isVector ? 1 : 0}:${nodeWidth}:${nodeHeight}:${
    node.name ?? ""
  }:${xml}`;
  let promise = cache.svgNodes.get(cacheKey);
  if (!promise) {
    promise = upload().catch((err) => {
      cache.svgNodes.delete(cacheKey);
      throw err;
    });
    cache.svgNodes.set(cacheKey, promise);
  }
  return cloneAssetResult(await promise);
}

export async function uploadNodeImages(
  nodes: SceneNode[],
  appCtx: AppCtx,
  cache: FigmaUploadCache = createFigmaUploadCache(),
) {
  const nodeImages: Map<SceneNode, UploadedAssetResult> = new Map();

  const allNodes: SceneNode[] = [];

  const dfs = (cur: SceneNode) => {
    allNodes.push(cur);
    if (
      cur.type === "COMPONENT" ||
      cur.type === "FRAME" ||
      cur.type === "INSTANCE" ||
      cur.type === "GROUP"
    ) {
      (cur.children || []).forEach(dfs);
    }
  };
  for (const node of nodes) {
    dfs(node);
  }

  const results = await mapWithConcurrency(
    allNodes,
    FIGMA_UPLOAD_CONCURRENCY,
    async (node) =>
      [node, await uploadAssetFromNode(node, appCtx, cache)] as const,
  );
  for (const [node, uploadedImage] of results) {
    if (uploadedImage) {
      nodeImages.set(node, uploadedImage);
    }
  }
  return nodeImages;
}

export function createNodeAssets(
  nodeImages: Map<
    SceneNode,
    { imageResult: ResizableImage; opts: ImageAssetOpts }
  >,
  siteOps: SiteOps,
) {
  const nodeAssets: Map<SceneNode, { asset: ImageAsset; iconColor?: string }> =
    new Map();
  nodeImages.forEach((imageParams, node) => {
    const { imageResult, opts } = imageParams;
    const asset = siteOps.createImageAsset(imageResult, opts);
    nodeAssets.set(node, asset);
  });
  return nodeAssets;
}
