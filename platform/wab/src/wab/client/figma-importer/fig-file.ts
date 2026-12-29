import type {
  FigmaData,
  JSONObject,
  Serializable,
} from "@/wab/client/figma-importer/types";
import { assert, ensure } from "@/wab/shared/common";
import { Buffer } from "buffer";
import { decompressSync, unzipSync } from "fflate";
import { decompress as decompressZstd } from "fzstd";
import { compileSchema, decodeBinarySchema } from "kiwi-schema";
import { inverse } from "transformation-matrix";

export interface FigPage {
  id: string;
  name: string;
  layerCount: number;
}

export interface FigLayerData {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  data: FigmaData;
}

export interface FigFileReader {
  read(bytes: Uint8Array): FigPage[];
  convert(pageId: string): FigmaData;
  convertPageLayers(pageId: string): FigLayerData[];
}

type Guid = { sessionID: number; localID: number };
type Point = { x: number; y: number };
type Color = { r: number; g: number; b: number; a?: number };
type Matrix = {
  m00: number;
  m01: number;
  m02: number;
  m10: number;
  m11: number;
  m12: number;
};
type Paint = {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: Color;
  colorVar?: any;
  blendMode?: string;
  transform?: Matrix;
  stops?: { position: number; color: Color; colorVar?: any }[];
  image?: { hash?: Uint8Array };
  imageScaleMode?: string;
  imageScale?: number;
};

// Kiwi fields are distinct from the plugin API fields consumed by figma.tsx.
// The embedded binary schema decodes these records before they are converted.
interface FigNode {
  [field: string]: any;
  guid: Guid;
  type: string;
  parentIndex?: { guid: Guid; position: string };
  name?: string;
  visible?: boolean;
  size?: Point;
  transform?: Matrix;
  fillPaints?: Paint[];
  strokePaints?: Paint[];
}

interface FigMessage {
  nodeChanges: FigNode[];
  blobs?: { bytes: Uint8Array }[];
}

const TOP_LEVEL_CONTAINER_TYPES = new Set([
  "FRAME",
  "SECTION",
  "SYMBOL",
  "INSTANCE",
  "GROUP",
  "COMPONENT_SET",
]);

function expandUnclippedFrameBounds(root: JSONObject): {
  width: number;
  height: number;
} {
  let width = Math.max(0, finite(root.width, 0));
  let height = Math.max(0, finite(root.height, 0));
  // Canvas artboards are rendered in iframes that hard-clip to their frame
  // bounds, so unclipped Figma frames must expand to encompass overflowing
  // descendants on the right/bottom edges.
  if (root.type !== "FRAME" || root.clipsContent !== false) {
    return { width, height };
  }
  const visitChildren = (node: JSONObject, offsetX: number, offsetY: number) => {
    const children = Array.isArray(node.children)
      ? (node.children as JSONObject[])
      : [];
    for (const child of children) {
      if (child.visible === false) {
        continue;
      }
      const x = offsetX + finite(child.x, 0);
      const y = offsetY + finite(child.y, 0);
      const w = Math.max(0, finite(child.width, 0));
      const h = Math.max(0, finite(child.height, 0));
      width = Math.max(width, x + w);
      height = Math.max(height, y + h);
      if (child.clipsContent === false) {
        visitChildren(child, x, y);
      }
    }
  };
  visitChildren(root, 0, 0);
  return { width, height };
}

function isTopLevelPageLayer(node: FigNode) {
  return (
    node.visible !== false &&
    !node.internalOnly &&
    TOP_LEVEL_CONTAINER_TYPES.has(node.type)
  );
}

const guidKey = (guid: Guid) => `${guid.sessionID}:${guid.localID}`;
const finite = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const transform = (matrix?: Matrix): number[][] => [
  [finite(matrix?.m00, 1), finite(matrix?.m01, 0), finite(matrix?.m02, 0)],
  [finite(matrix?.m10, 0), finite(matrix?.m11, 1), finite(matrix?.m12, 0)],
];

function inflate(bytes: Uint8Array) {
  return bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
    ? decompressZstd(bytes)
    : decompressSync(bytes);
}

function imageDataUri(bytes: Uint8Array): string {
  const mime =
    bytes[0] === 0xff && bytes[1] === 0xd8
      ? "image/jpeg"
      : bytes[0] === 0x47 && bytes[1] === 0x49
        ? "image/gif"
        : bytes[0] === 0x52 && bytes[8] === 0x57
          ? "image/webp"
          : "image/png";
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

function decodeCanvas(bytes: Uint8Array): FigMessage {
  assert(
    bytes.length >= 12 &&
      Buffer.from(bytes.subarray(0, 8)).toString() === "fig-kiwi",
    "Invalid Figma file header",
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  const chunks: Uint8Array[] = [];
  while (offset < bytes.length) {
    assert(offset + 4 <= bytes.length, "Truncated Figma file");
    const size = view.getUint32(offset, true);
    offset += 4;
    assert(
      size > 0 && size <= bytes.length - offset,
      "Invalid Figma chunk size",
    );
    chunks.push(bytes.subarray(offset, offset + size));
    offset += size;
  }
  assert(chunks.length >= 2, "Figma schema or document is missing");
  const schema = decodeBinarySchema(inflate(chunks[0]));
  // compileSchema generates JS. Never allow file-controlled names to become code.
  const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
  assert(
    schema.package === null || identifier.test(schema.package),
    "Invalid Figma schema package",
  );
  for (const definition of schema.definitions) {
    assert(identifier.test(definition.name), "Invalid Figma schema definition");
    for (const field of definition.fields) {
      assert(identifier.test(field.name), "Invalid Figma schema field");
      assert(
        field.type === null || identifier.test(field.type),
        "Invalid Figma schema type",
      );
    }
  }
  const codec = compileSchema(schema);
  assert(
    typeof codec.decodeMessage === "function",
    "Figma Message schema is missing",
  );
  const message: FigMessage = codec.decodeMessage(inflate(chunks[1]));
  assert(Array.isArray(message.nodeChanges), "Figma document has no node data");
  return message;
}

/** Reads both ZIP exports and the raw fig-kiwi stream, entirely in the browser. */
export class FigFile implements FigFileReader {
  private nodes = new Map<string, FigNode>();
  private children = new Map<string, FigNode[]>();
  private images: Record<string, Uint8Array> = {};
  private blobs: { bytes: Uint8Array }[] = [];
  private pages: FigPage[] = [];
  private references = new Map<string, FigNode>();

  read(bytes: Uint8Array): FigPage[] {
    this.nodes.clear();
    this.children.clear();
    this.references.clear();
    this.images = {};
    let canvas = bytes;
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const files = unzipSync(bytes, {
        filter: (file) =>
          file.name === "canvas.fig" || file.name.startsWith("images/"),
      });
      canvas = ensure(files["canvas.fig"], "Figma ZIP has no canvas.fig");
      for (const [path, contents] of Object.entries(files)) {
        if (path.startsWith("images/") && contents.length) {
          this.images[path.slice("images/".length)] = contents;
        }
      }
    }
    const message = decodeCanvas(canvas);
    this.blobs = message.blobs ?? [];
    for (const node of message.nodeChanges) {
      if (node.guid && node.phase !== "REMOVED") {
        this.nodes.set(guidKey(node.guid), node);
        this.references.set(guidKey(node.guid), node);
        if (node.key) {
          this.references.set(node.key, node);
        }
        const setRef = this.referenceKey(node.variableSetID);
        if (node.type === "VARIABLE_SET" && setRef) {
          this.references.set(setRef, node);
        }
      }
    }
    for (const node of this.nodes.values()) {
      if (!node.parentIndex) {
        continue;
      }
      const parent = guidKey(node.parentIndex.guid);
      const siblings = this.children.get(parent) ?? [];
      siblings.push(node);
      this.children.set(parent, siblings);
    }
    for (const siblings of this.children.values()) {
      siblings.sort((a, b) => {
        const x = a.parentIndex?.position ?? "",
          y = b.parentIndex?.position ?? "";
        return x < y ? -1 : x > y ? 1 : 0;
      });
    }
    this.pages = (this.children.get("0:0") ?? [])
      .filter(
        (node) =>
          node.type === "CANVAS" &&
          node.visible !== false &&
          !node.internalOnly,
      )
      .map((node, index) => {
        const id = guidKey(node.guid);
        const layerCount = (this.children.get(id) ?? []).filter(
          isTopLevelPageLayer,
        ).length;
        return {
          id,
          name: node.name || `Page${index + 1}`,
          layerCount,
        };
      });
    return this.pages;
  }

  convert(pageId: string): FigmaData {
    assert(
      this.pages.some((page) => page.id === pageId),
      "Unknown Figma page",
    );
    const images: Record<string, string> = {};
    const vectors: Record<string, string> = {};
    const convert = this.createNodeConverter(images, vectors);
    const nodes = (this.children.get(pageId) ?? []).flatMap((child) => {
      const node = convert(child, new Set());
      return node ? [node] : [];
    });
    return normalize(nodes, images, vectors);
  }

  convertPageLayers(pageId: string): FigLayerData[] {
    assert(
      this.pages.some((page) => page.id === pageId),
      "Unknown Figma page",
    );
    const layers: FigLayerData[] = [];
    for (const child of (this.children.get(pageId) ?? []).filter(
      isTopLevelPageLayer,
    )) {
      const images: Record<string, string> = {};
      const vectors: Record<string, string> = {};
      const convert = this.createNodeConverter(images, vectors);
      const node = convert(child, new Set());
      if (!node) {
        continue;
      }
      const name = String(node.name || child.name || "").trim() || "Page";
      const bounds = expandUnclippedFrameBounds(node);
      layers.push({
        id: guidKey(child.guid),
        name,
        x: finite(node.x, 0),
        y: finite(node.y, 0),
        width: bounds.width,
        height: bounds.height,
        data: normalize([node], images, vectors),
      });
    }
    return layers;
  }

  private createNodeConverter(
    images: Record<string, string>,
    vectors: Record<string, string>,
  ) {
    let vectorIndex = 0;
    const convertPaints = (paints: Paint[] = []): JSONObject[] =>
      paints.flatMap((paint): JSONObject[] => {
        const base = {
          visible: paint.visible !== false,
          opacity: paint.opacity ?? 1,
          blendMode: paint.blendMode ?? "NORMAL",
        };
        if (paint.type === "SOLID" && paint.color) {
          return [
            {
              ...base,
              type: "SOLID",
              color: { ...paint.color },
              opacity: base.opacity * (paint.color.a ?? 1),
            },
          ];
        }
        if (paint.type.startsWith("GRADIENT_") && paint.stops) {
          return [
            {
              ...base,
              type: paint.type,
              gradientTransform: transform(paint.transform),
              gradientStops: paint.stops.map((stop) => ({
                position: stop.position,
                color: { ...stop.color },
              })),
            },
          ];
        }
        if (paint.type === "IMAGE" && paint.image?.hash) {
          if (paint.visible === false) {
            return [];
          }
          const hash = Buffer.from(paint.image.hash).toString("hex");
          const bytes = ensure(
            this.images[hash],
            "Figma image is missing from the file",
          );
          images[hash] = Buffer.from(bytes).toString("base64");
          return [
            {
              ...base,
              type: "IMAGE",
              imageHash: hash,
              scaleMode:
                paint.imageScaleMode === "STRETCH"
                  ? "CROP"
                  : (paint.imageScaleMode ?? "FILL"),
              imageTransform: transform(paint.transform),
              scalingFactor: paint.imageScale ?? 1,
            },
          ];
        }
        return [];
      });

    type ScopedOverride = { node: FigNode; scale: number };

    const convert = (
      source: FigNode,
      ancestors: Set<string>,
      overrides: ScopedOverride[] = [],
      inheritedModes = new Map<string, string>(),
      inheritedProps = new Map<string, any>(),
      inSection = false,
      inheritedScale = 1,
    ): JSONObject | undefined => {
      const id = guidKey(source.guid);
      assert(!ancestors.has(id), "Cyclic Figma node hierarchy");
      const path = new Set(ancestors).add(id);
      assert(path.size <= 512, "Figma hierarchy is too deep");
      let raw = scaleFigNode(source, inheritedScale);
      let fillGeometryScale = inheritedScale;
      let strokeGeometryScale = inheritedScale;
      const selfKey = source.overrideKey
        ? guidKey(source.overrideKey)
        : undefined;
      const ownKey = source.guid ? guidKey(source.guid) : undefined;
      const matchedOverrides: ScopedOverride[] = [];
      const nestedOverrides: ScopedOverride[] = [];
      for (const override of overrides) {
        const guids: Guid[] = override.node.guidPath?.guids ?? [];
        const target = guids[0];
        if (!target) {
          continue;
        }
        const targetKey = guidKey(target);
        if (targetKey !== selfKey && targetKey !== ownKey) {
          // Non-instance containers (FRAME, GROUP, BOOLEAN_OPERATION) inside a
          // symbol still wrap descendants referenced directly by an ancestor's
          // overrideKey path, so pass unmatched overrides down unless crossing
          // into a nested INSTANCE (which introduces its own guidPath scope).
          if (source.type !== "INSTANCE") {
            nestedOverrides.push(override);
          }
          continue;
        }
        if (guids.length === 1) {
          matchedOverrides.push(override);
        } else {
          nestedOverrides.push({
            node: {
              ...override.node,
              guidPath: { guids: guids.slice(1) },
            },
            scale: override.scale,
          });
        }
      }
      const applyOverrides = (items: ScopedOverride[]) => {
        for (const { node: override, scale } of items) {
          const scaledOverride = scaleFigNode(override, scale);
          if (scaledOverride.fillGeometry !== undefined) {
            fillGeometryScale = scale;
          }
          if (scaledOverride.strokeGeometry !== undefined) {
            strokeGeometryScale = scale;
          }
          raw = {
            ...raw,
            ...scaledOverride,
            componentPropAssignments: scaledOverride.componentPropAssignments
              ? [
                  ...(raw.componentPropAssignments ?? []),
                  ...scaledOverride.componentPropAssignments,
                ]
              : raw.componentPropAssignments,
          };
        }
      };
      // Apply matched overrides before INSTANCE lookup so overridden symbol IDs
      // or componentPropAssignments take effect; re-apply after merging master
      // SYMBOL defaults so overrides still win over master fields.
      applyOverrides(matchedOverrides);
      const collectScopes = (
        target: FigNode,
        baseModes: Map<string, string>,
        baseProps: Map<string, any>,
      ) => {
        const nextModes = new Map(baseModes),
          nextProps = new Map(baseProps);
        for (const entry of target.variableModeBySetMap?.entries ?? []) {
          const key = this.referenceKey(entry.variableSetID);
          if (key && entry.variableModeID) {
            nextModes.set(this.setKey(key), guidKey(entry.variableModeID));
          }
        }
        for (const definition of target.componentPropDefs ?? []) {
          if (definition.id && !nextProps.has(guidKey(definition.id))) {
            nextProps.set(
              guidKey(definition.id),
              definition.varValue ?? { value: definition.initialValue },
            );
          }
        }
        for (const assignment of target.componentPropAssignments ?? []) {
          if (assignment.defID) {
            nextProps.set(
              guidKey(assignment.defID),
              assignment.varValue ?? { value: assignment.value },
            );
          }
        }
        return { modes: nextModes, properties: nextProps };
      };
      let childSource = id;
      let childScale = inheritedScale;
      if (raw.type === "INSTANCE") {
        // Resolve INSTANCE_SWAP property bindings before looking up the master
        // SYMBOL so swapped nested instances expand the overridden component.
        const { modes: preModes, properties: preProps } = collectScopes(
          raw,
          inheritedModes,
          inheritedProps,
        );
        let boundSymbolID: Guid | undefined;
        for (const binding of this.nodeBindings(raw)) {
          if (binding.variableField !== "OVERRIDDEN_SYMBOL_ID") {
            continue;
          }
          const value = this.variableValue(
            binding.variableData,
            preModes,
            preProps,
          );
          boundSymbolID =
            value?.symbolIdValue?.guid ?? value?.guidValue ?? boundSymbolID;
        }
        const ref: Guid | undefined =
          boundSymbolID ?? raw.overriddenSymbolID ?? raw.symbolData?.symbolID;
        const main = ref && this.nodes.get(guidKey(ref));
        if (main) {
          assert(
            !path.has(guidKey(main.guid)),
            "Cyclic Figma component instance",
          );
          path.add(guidKey(main.guid));
          const uniformScale = raw.symbolData?.uniformScaleFactor;
          const instanceScale =
            typeof uniformScale === "number" &&
            Number.isFinite(uniformScale) &&
            uniformScale > 0
              ? uniformScale
              : 1;
          childScale = inheritedScale * instanceScale;
          // Master SYMBOL defaults live in the master's coordinate space, so
          // scale them by childScale while keeping instance-own fields scaled
          // by inheritedScale. Constraints and auto-layout child flags belong
          // to the instance's placement in its own parent rather than the
          // master SYMBOL's canvas.
          const scaledMain = scaleFigNode(main, childScale);
          const instanceRaw = raw;
          const mainKey = guidKey(main.guid);
          const mainSelfKey = main.overrideKey
            ? guidKey(main.overrideKey)
            : undefined;
          // Figma can encode root-level instance overrides (for example
          // clearing master fillPaints or cornerRadius) as a single-element
          // guidPath pointing at the master SYMBOL itself. Apply those over
          // master defaults while letting direct instance fields (which carry
          // freshly resolved variable values) and outer matchedOverrides win.
          const selfOverrides: ScopedOverride[] = [];
          const ownOverrides: ScopedOverride[] = [];
          for (const entry of [
            ...(instanceRaw.derivedSymbolData ?? []),
            ...(instanceRaw.symbolData?.symbolOverrides ?? []),
          ]) {
            const guids: Guid[] = entry.guidPath?.guids ?? [];
            const targetKey =
              guids.length === 1 ? guidKey(guids[0]) : undefined;
            if (
              targetKey &&
              (targetKey === mainKey || targetKey === mainSelfKey)
            ) {
              selfOverrides.push({ node: entry, scale: inheritedScale });
            } else {
              ownOverrides.push({ node: entry, scale: inheritedScale });
            }
          }
          let mergedMain = scaledMain;
          let mainFillGeometryScale = childScale;
          let mainStrokeGeometryScale = childScale;
          for (const { node: override, scale } of selfOverrides) {
            const scaledOverride = scaleFigNode(override, scale);
            if (scaledOverride.fillGeometry !== undefined) {
              mainFillGeometryScale = scale;
            }
            if (scaledOverride.strokeGeometry !== undefined) {
              mainStrokeGeometryScale = scale;
            }
            mergedMain = {
              ...mergedMain,
              ...scaledOverride,
            };
          }
          raw = {
            ...mergedMain,
            ...instanceRaw,
            horizontalConstraint: instanceRaw.horizontalConstraint,
            verticalConstraint: instanceRaw.verticalConstraint,
            stackChildAlignSelf: instanceRaw.stackChildAlignSelf,
            stackPositioning: instanceRaw.stackPositioning,
            stackChildPrimaryGrow: instanceRaw.stackChildPrimaryGrow,
          };
          if (
            instanceRaw.fillGeometry === undefined &&
            mergedMain.fillGeometry !== undefined
          ) {
            fillGeometryScale = mainFillGeometryScale;
          }
          if (
            instanceRaw.strokeGeometry === undefined &&
            mergedMain.strokeGeometry !== undefined
          ) {
            strokeGeometryScale = mainStrokeGeometryScale;
          }
          // Re-apply matched overrides on top of master defaults.
          applyOverrides(matchedOverrides);
          childSource = mainKey;
          // Apply derived instance layout/geometry first so explicit author
          // overrides in symbolOverrides and outer instances take precedence.
          // Each override carries inheritedScale so nested scaled instances
          // don't double-scale or lose an outer instance's scale factor.
          nestedOverrides.unshift(...ownOverrides);
        }
      }
      const { modes, properties } = collectScopes(
        raw,
        inheritedModes,
        inheritedProps,
      );
      raw = this.resolveBindings(raw, modes, properties, inheritedScale);
      const isDynamicStrokedRect =
        raw.type === "ROUNDED_RECTANGLE" &&
        !!raw.dynamicStrokeSettings &&
        !!raw.strokeGeometry?.length &&
        (raw.strokePaints ?? []).some(
          (paint: Paint) => paint.visible !== false,
        );
      const isVectorCandidate =
        isDynamicStrokedRect ||
        [
          "BOOLEAN_OPERATION",
          "VECTOR",
          "ELLIPSE",
          "LINE",
          "REGULAR_POLYGON",
          "POLYGON",
          "STAR",
        ].includes(raw.type);
      const hasVisiblePaint = [
        ...(raw.fillPaints ?? []),
        ...(raw.strokePaints ?? []),
      ].some((paint) => paint.visible !== false);
      const vectorSvg =
        isVectorCandidate && hasVisiblePaint
          ? this.svg(raw, fillGeometryScale, strokeGeometryScale)
          : undefined;
      if (isVectorCandidate && raw.type !== "BOOLEAN_OPERATION" && !vectorSvg) {
        return;
      }
      const isFallbackBooleanFrame =
        raw.type === "BOOLEAN_OPERATION" && !vectorSvg;
      const type =
        raw.type === "SYMBOL" ||
        raw.type === "INSTANCE" ||
        raw.type === "SECTION" ||
        raw.type === "GROUP" ||
        raw.type === "COMPONENT_SET" ||
        isFallbackBooleanFrame
          ? "FRAME"
          : raw.type === "ROUNDED_RECTANGLE"
            ? vectorSvg
              ? "VECTOR"
              : "RECTANGLE"
            : raw.type === "REGULAR_POLYGON"
              ? "POLYGON"
              : raw.type;
      if (
        ![
          "FRAME",
          "RECTANGLE",
          "TEXT",
          "BOOLEAN_OPERATION",
          "ELLIPSE",
          "VECTOR",
          "LINE",
          "POLYGON",
          "STAR",
        ].includes(type)
      ) {
        return;
      }
      // Exported horizontal vector paths can have tiny negative float rounding,
      // and empty boolean operations or hidden frames may have NaN bounds.
      const width = Math.max(0, finite(raw.size?.x, 0)),
        height = Math.max(0, finite(raw.size?.y, 0));
      const matrix = transform(raw.transform);
      const minW = raw.minSize?.value?.x;
      const minH = raw.minSize?.value?.y;
      const maxW = raw.maxSize?.value?.x;
      const maxH = raw.maxSize?.value?.y;
      const node: JSONObject = {
        id,
        type,
        name: raw.name ?? type,
        visible: raw.visible !== false,
        locked: raw.locked ?? false,
        x: matrix[0][2],
        y: matrix[1][2],
        width,
        height,
        ...(typeof minW === "number" && Number.isFinite(minW) && minW > 0
          ? { minWidth: minW }
          : {}),
        ...(typeof minH === "number" && Number.isFinite(minH) && minH > 0
          ? { minHeight: minH }
          : {}),
        ...(typeof maxW === "number" && Number.isFinite(maxW) && maxW > 0
          ? { maxWidth: maxW }
          : {}),
        ...(typeof maxH === "number" && Number.isFinite(maxH) && maxH > 0
          ? { maxHeight: maxH }
          : {}),
        relativeTransform: matrix,
        opacity: raw.opacity ?? 1,
        blendMode: raw.blendMode ?? "PASS_THROUGH",
        isMask: raw.mask ?? raw.isMask ?? false,
        constraints: inSection
          ? { horizontal: "MIN", vertical: "MIN" }
          : {
              horizontal: raw.horizontalConstraint ?? "MIN",
              vertical: raw.verticalConstraint ?? "MIN",
            },
        fills: convertPaints(raw.fillPaints),
        strokes: convertPaints(raw.strokePaints),
        strokeWeight: raw.strokeWeight ?? 1,
        ...(raw.borderStrokeWeightsIndependent
          ? {
              strokeTopWeight: raw.borderTopWeight ?? 0,
              strokeRightWeight: raw.borderRightWeight ?? 0,
              strokeBottomWeight: raw.borderBottomWeight ?? 0,
              strokeLeftWeight: raw.borderLeftWeight ?? 0,
            }
          : {}),
        strokeAlign: raw.strokeAlign ?? "INSIDE",
        strokeCap: raw.strokeCap ?? "NONE",
        strokeJoin: raw.strokeJoin ?? "MITER",
        dashPattern: raw.dashPattern ?? [],
        cornerRadius: raw.cornerRadius ?? 0,
        topLeftRadius:
          raw.rectangleTopLeftCornerRadius ?? raw.cornerRadius ?? 0,
        topRightRadius:
          raw.rectangleTopRightCornerRadius ?? raw.cornerRadius ?? 0,
        bottomLeftRadius:
          raw.rectangleBottomLeftCornerRadius ?? raw.cornerRadius ?? 0,
        bottomRightRadius:
          raw.rectangleBottomRightCornerRadius ?? raw.cornerRadius ?? 0,
        effects: (raw.effects ?? []).map((effect: any) => ({
          ...effect,
          type: effect.type === "FOREGROUND_BLUR" ? "LAYER_BLUR" : effect.type,
          visible: effect.visible !== false,
          radius: effect.radius ?? 0,
          offset: effect.offset ?? { x: 0, y: 0 },
          color: effect.color ?? { r: 0, g: 0, b: 0, a: 1 },
        })),
        layoutAlign:
          raw.stackChildAlignSelf === "STRETCH" ? "STRETCH" : "INHERIT",
        layoutPositioning:
          raw.stackPositioning === "ABSOLUTE" ? "ABSOLUTE" : "AUTO",
        layoutGrow: raw.stackChildPrimaryGrow ? 1 : 0,
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
      };
      if (type === "FRAME") {
        const mode = ["HORIZONTAL", "VERTICAL"].includes(raw.stackMode)
          ? raw.stackMode
          : "NONE";
        Object.assign(node, {
          layoutMode: mode,
          primaryAxisSizingMode:
            raw.stackPrimarySizing === "FIXED" ? "FIXED" : "AUTO",
          counterAxisSizingMode:
            raw.stackCounterSizing === "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE"
              ? "AUTO"
              : "FIXED",
          primaryAxisAlignItems: raw.stackPrimaryAlignItems ?? "MIN",
          counterAxisAlignItems:
            raw.stackCounterAlignItems === "BASELINE"
              ? "MIN"
              : (raw.stackCounterAlignItems ?? "MIN"),
          layoutWrap: raw.stackWrap === "WRAP" ? "WRAP" : "NO_WRAP",
          counterAxisAlignContent: "AUTO",
          paddingLeft: raw.stackHorizontalPadding ?? 0,
          paddingTop: raw.stackVerticalPadding ?? 0,
          paddingRight:
            raw.stackPaddingRight ?? raw.stackHorizontalPadding ?? 0,
          paddingBottom:
            raw.stackPaddingBottom ?? raw.stackVerticalPadding ?? 0,
          itemSpacing: raw.stackSpacing ?? 0,
          counterAxisSpacing: raw.stackCounterSpacing ?? 0,
          clipsContent:
            raw.type !== "GROUP" &&
            raw.type !== "SECTION" &&
            raw.type !== "BOOLEAN_OPERATION" &&
            !raw.resizeToFit &&
            !raw.frameMaskDisabled,
          ...(raw.scrollDirection && raw.scrollDirection !== "NONE"
            ? { overflowDirection: raw.scrollDirection }
            : {}),
          children: (this.children.get(childSource) ?? []).flatMap((child) => {
            const result = convert(
              child,
              path,
              nestedOverrides,
              modes,
              properties,
              raw.type === "SECTION",
              childScale,
            );
            return result ? [result] : [];
          }),
        });
      }
      if (isFallbackBooleanFrame) {
        // Fallback boolean containers delegate fills/strokes to their children
        // rather than painting a rectangular box behind them.
        node.fills = [];
        node.strokes = [];
      }
      if (type === "TEXT") {
        const chars = raw.textData?.characters ?? "";
        const styleRuns = convertTextStyleRuns(
          chars,
          raw.textData?.characterStyleIDs,
          raw.textData?.styleOverrideTable,
          convertPaints,
        );
        Object.assign(node, {
          characters: chars,
          fontSize: raw.fontSize ?? 14,
          fontName: {
            family: raw.fontName?.family ?? "Arial",
            style: raw.fontName?.style ?? "Regular",
          },
          textAlignHorizontal: raw.textAlignHorizontal ?? "LEFT",
          textAlignVertical: raw.textAlignVertical ?? "TOP",
          textAutoResize: raw.textAutoResize ?? "NONE",
          textCase: raw.textCase ?? "ORIGINAL",
          textDecoration: raw.textDecoration ?? "NONE",
          letterSpacing: convertLetterSpacing(raw.letterSpacing),
          lineHeight: convertLineHeight(raw.lineHeight),
          ...(styleRuns.length > 0 ? { styleRuns } : {}),
        });
      }
      if (vectorSvg) {
        // Instances can override the same source vector differently.
        const hash = `${id}:${vectorIndex++}`;
        vectors[hash] = vectorSvg;
        node.svgHash = hash;
      }
      return node;
    };
    return convert;
  }

  private referenceKey(reference: any): string | undefined {
    return (
      reference?.assetRef?.key ??
      (reference?.guid ? guidKey(reference.guid) : undefined)
    );
  }

  private setKey(key: string) {
    const set = this.references.get(key);
    return set ? guidKey(set.guid) : key;
  }

  private variableValue(
    data: any,
    modes: Map<string, string>,
    properties: Map<string, any>,
    seen = new Set<string>(),
  ): any {
    const value = data?.value;
    if (value?.propRefValue?.defId) {
      const id = guidKey(value.propRefValue.defId);
      if (seen.has(id)) {
        return;
      }
      return this.variableValue(
        properties.get(id),
        modes,
        properties,
        new Set(seen).add(id),
      );
    }
    const key = this.referenceKey(value?.alias);
    if (!key) {
      return value;
    }
    if (seen.has(key)) {
      return;
    }
    const variable = this.references.get(key);
    const entries = variable?.variableDataValues?.entries;
    if (!entries?.length) {
      return;
    }
    const setKey = this.referenceKey(variable?.variableSetID);
    const set = setKey ? this.references.get(setKey) : undefined;
    const mode =
      (setKey ? modes.get(this.setKey(setKey)) : undefined) ??
      (set?.variableSetModes?.[0]?.id
        ? guidKey(set.variableSetModes[0].id)
        : undefined);
    const entry =
      entries.find(
        (item: any) => item.modeID && guidKey(item.modeID) === mode,
      ) ?? entries[0];
    return this.variableValue(
      entry.variableData,
      modes,
      properties,
      new Set(seen).add(key),
    );
  }

  private nodeBindings(raw: FigNode) {
    return [
      ...(raw.parameterConsumptionMap?.entries ?? []),
      ...(raw.componentPropRefs ?? []).map((ref: any) => ({
        variableField: ref.componentPropNodeField,
        variableData: { value: { propRefValue: { defId: ref.defID } } },
      })),
    ];
  }

  private resolveBindings(
    source: FigNode,
    modes: Map<string, string>,
    properties: Map<string, any>,
    scale = 1,
  ): FigNode {
    const raw = { ...source };
    const fillStyle = this.references.get(
      this.referenceKey(raw.styleIdForFill) ?? "",
    );
    const strokeStyle = this.references.get(
      this.referenceKey(raw.styleIdForStrokeFill) ?? "",
    );
    const textStyle = this.references.get(
      this.referenceKey(raw.styleIdForText) ?? "",
    );
    if (!raw.fillPaints && fillStyle?.fillPaints) {
      raw.fillPaints = fillStyle.fillPaints;
    }
    if (!raw.strokePaints && strokeStyle?.strokePaints) {
      raw.strokePaints = strokeStyle.strokePaints;
    }
    if (textStyle) {
      for (const field of [
        "fontName",
        "fontSize",
        "letterSpacing",
        "lineHeight",
        "textCase",
        "textDecoration",
      ]) {
        if (raw[field] === undefined && textStyle[field] !== undefined) {
          if (field === "fontSize" && typeof textStyle[field] === "number") {
            raw[field] = textStyle[field] * scale;
          } else if (field === "letterSpacing" || field === "lineHeight") {
            raw[field] = scaleTextMetric(textStyle[field], scale);
          } else {
            raw[field] = textStyle[field];
          }
        }
      }
    }
    const paints = (values?: Paint[]) =>
      values?.map((paint) => {
        const variableColor = this.variableValue(
          paint.colorVar,
          modes,
          properties,
        )?.colorValue;
        // Kiwi already bakes a resolved color variable's alpha into paint.opacity
        // (and keeps paint.color.a = 1), so applying colorValue.a as well would
        // square semi-transparent opacities (e.g. 0.6 -> 0.36).
        const color = variableColor ? { ...variableColor, a: 1 } : paint.color;
        const opacity = variableColor
          ? (variableColor.a ?? paint.opacity)
          : paint.opacity;
        return {
          ...paint,
          color,
          opacity,
          stops: paint.stops?.map((stop) => ({
            ...stop,
            color:
              this.variableValue(stop.colorVar, modes, properties)
                ?.colorValue ?? stop.color,
          })),
        };
      });
    raw.fillPaints = paints(raw.fillPaints);
    raw.strokePaints = paints(raw.strokePaints);
    if (raw.textData?.styleOverrideTable?.length) {
      raw.textData = {
        ...raw.textData,
        styleOverrideTable: raw.textData.styleOverrideTable.map(
          (entry: any) =>
            entry.fillPaints
              ? { ...entry, fillPaints: paints(entry.fillPaints) }
              : entry,
        ),
      };
    }
    const numbers: Record<string, string> = {
      OPACITY: "opacity",
      FONT_SIZE: "fontSize",
      CORNER_RADIUS: "cornerRadius",
      STROKE_WEIGHT: "strokeWeight",
      RECTANGLE_TOP_LEFT_CORNER_RADIUS: "rectangleTopLeftCornerRadius",
      RECTANGLE_TOP_RIGHT_CORNER_RADIUS: "rectangleTopRightCornerRadius",
      RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS: "rectangleBottomLeftCornerRadius",
      RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: "rectangleBottomRightCornerRadius",
      STACK_SPACING: "stackSpacing",
      STACK_COUNTER_SPACING: "stackCounterSpacing",
      STACK_PADDING_LEFT: "stackHorizontalPadding",
      STACK_PADDING_TOP: "stackVerticalPadding",
      STACK_PADDING_RIGHT: "stackPaddingRight",
      STACK_PADDING_BOTTOM: "stackPaddingBottom",
    };
    for (const binding of this.nodeBindings(raw)) {
      const value = this.variableValue(binding.variableData, modes, properties);
      if (!value) {
        continue;
      }
      const field = binding.variableField;
      if (field === "OVERRIDDEN_SYMBOL_ID") {
        const guid = value.symbolIdValue?.guid ?? value.guidValue;
        if (guid) {
          raw.overriddenSymbolID = guid;
        }
      }
      if (numbers[field] && value.floatValue !== undefined) {
        raw[numbers[field]] =
          field === "OPACITY" ? value.floatValue : value.floatValue * scale;
      }
      if (
        (field === "WIDTH" || field === "HEIGHT") &&
        value.floatValue !== undefined
      ) {
        raw.size = {
          x: raw.size?.x ?? 0,
          y: raw.size?.y ?? 0,
          [field === "WIDTH" ? "x" : "y"]: value.floatValue * scale,
        };
      }
      if (
        (field === "MIN_WIDTH" ||
          field === "MIN_HEIGHT" ||
          field === "MAX_WIDTH" ||
          field === "MAX_HEIGHT") &&
        value.floatValue !== undefined
      ) {
        const key = field.startsWith("MIN_") ? "minSize" : "maxSize";
        const axis = field.endsWith("_WIDTH") ? "x" : "y";
        raw[key] = {
          value: {
            ...(raw[key]?.value ?? { x: 0, y: 0 }),
            [axis]: value.floatValue * scale,
          },
        };
      }
      if (field === "VISIBLE" && value.boolValue !== undefined) {
        raw.visible = value.boolValue;
      }
      if (field === "TEXT_DATA") {
        raw.textData =
          value.textDataValue ??
          (typeof value.textValue === "string"
            ? { characters: value.textValue }
            : (value.textValue ?? raw.textData));
      }
      if (field === "FONT_FAMILY" && value.textValue !== undefined) {
        raw.fontName = { ...raw.fontName, family: value.textValue };
      }
      if (field === "FONT_STYLE" && value.textValue !== undefined) {
        raw.fontName = { ...raw.fontName, style: value.textValue };
      }
    }
    return raw;
  }

  private svg(
    raw: FigNode,
    fillGeometryScale = 1,
    strokeGeometryScale = 1,
  ): string | undefined {
    const width = Math.max(0, raw.size?.x ?? 0),
      height = Math.max(0, raw.size?.y ?? 0);
    const definitions: string[] = [];
    const rgba = (color: Color, opacity = 1) =>
      `rgba(${Math.round(color.r * 255)},${Math.round(color.g * 255)},${Math.round(color.b * 255)},${opacity * (color.a ?? 1)})`;
    const color = (paint?: Paint): string => {
      if (!paint || paint.visible === false) {
        return "none";
      }
      if (paint.type === "SOLID" && paint.color) {
        return rgba(paint.color, paint.opacity ?? 1);
      }
      const id = `paint${definitions.length}`;
      if (paint.type.startsWith("GRADIENT_") && paint.stops) {
        const m = paint.transform;
        const affine = {
          a: m?.m00 ?? 1,
          b: m?.m10 ?? 0,
          c: m?.m01 ?? 0,
          d: m?.m11 ?? 1,
          e: m?.m02 ?? 0,
          f: m?.m12 ?? 0,
        };
        let matrix = affine;
        try {
          matrix = inverse(affine);
        } catch {
          matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        }
        const stops = paint.stops
          .map(
            (stop) =>
              `<stop offset="${stop.position}" stop-color="${rgba(stop.color, paint.opacity ?? 1)}"/>`,
          )
          .join("");
        const tag =
          paint.type === "GRADIENT_LINEAR"
            ? "linearGradient"
            : "radialGradient";
        definitions.push(
          `<${tag} id="${id}" gradientTransform="matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})" ${tag === "linearGradient" ? 'x1="0" y1="0.5" x2="1" y2="0.5"' : 'cx="0.5" cy="0.5" r="0.5"'}>${stops}</${tag}>`,
        );
        return `url(#${id})`;
      }
      if (paint.type === "IMAGE" && paint.image?.hash) {
        const bytes = ensure(
          this.images[Buffer.from(paint.image.hash).toString("hex")],
          "Missing Figma vector image",
        );
        definitions.push(
          `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${width}" height="${height}"><image href="${imageDataUri(bytes)}" width="${width}" height="${height}"/></pattern>`,
        );
        return `url(#${id})`;
      }
      return "none";
    };
    const bounds: Bounds = { minX: 0, minY: 0, maxX: width, maxY: height };
    type DecodedGeometry = {
      d: string;
      fillRule: "evenodd" | "nonzero";
      pathBounds?: Bounds;
    };
    const decodeGeometry = (
      items: { commandsBlob: number; windingRule?: string }[] = [],
      scale = 1,
    ): DecodedGeometry[] =>
      items
        .map((item) => {
          const bytes = ensure(
            this.blobs[item.commandsBlob]?.bytes,
            "Missing Figma vector geometry",
          );
          const { d, pathBounds } = pathCommandsWithBounds(bytes, scale);
          return {
            d,
            fillRule: (item.windingRule === "ODD" ? "evenodd" : "nonzero") as
              | "evenodd"
              | "nonzero",
            pathBounds,
          };
        })
        .filter((item) => item.d.length > 0);
    const renderGeometry = (items: DecodedGeometry[], paints: Paint[] = []) => {
      const visiblePaints = [...paints]
        .reverse()
        .filter((paint) => paint.visible !== false);
      if (visiblePaints.length === 0 || items.length === 0) {
        return "";
      }
      return visiblePaints
        .map((paint) => {
          const fill = color(paint);
          return items
            .map(
              ({ d, fillRule }) =>
                `<path d="${d}" fill="${fill}" fill-rule="${fillRule}"/>`,
            )
            .join("");
        })
        .join("");
    };
    const networkBlob = raw.vectorData?.vectorNetworkBlob;
    const network =
      networkBlob !== undefined && this.blobs[networkBlob]?.bytes
        ? decodeVectorNetwork(
            this.blobs[networkBlob].bytes,
            width,
            height,
            raw.vectorData?.normalizedSize,
          )
        : undefined;
    const isFullEllipse =
      !raw.arcData ||
      ((raw.arcData.innerRadius ?? 0) === 0 &&
        Math.abs(
          (raw.arcData.endingAngle ?? Math.PI * 2) -
            (raw.arcData.startingAngle ?? 0),
        ) >=
          Math.PI * 2 - 1e-4);
    // Figma stores ELLIPSE strokeGeometry as a 2*strokeWeight centered band even
    // for INSIDE/OUTSIDE; use exact SVG ellipse geometry unless dashed/dynamic.
    const isAnalyticalEllipse =
      raw.type === "ELLIPSE" &&
      !network &&
      isFullEllipse &&
      !raw.dynamicStrokeSettings &&
      width > 0 &&
      height > 0;
    const decodedFillGeometry = decodeGeometry(
      raw.fillGeometry,
      fillGeometryScale,
    );
    let fillContent = renderGeometry(decodedFillGeometry, raw.fillPaints);
    if (fillContent) {
      for (const item of decodedFillGeometry) {
        if (item.pathBounds) {
          mergeBounds(bounds, item.pathBounds);
        }
      }
    }
    if (
      !raw.fillGeometry?.length &&
      !fillContent &&
      network &&
      raw.fillPaints?.some((p) => p.visible !== false)
    ) {
      fillContent = vectorNetworkFills(network, raw.fillPaints, color);
      const netBounds = vectorNetworkBounds(network);
      if (netBounds) {
        mergeBounds(bounds, netBounds);
      }
    }
    const decodedStrokeGeometry = isAnalyticalEllipse
      ? []
      : decodeGeometry(raw.strokeGeometry, strokeGeometryScale);
    let strokeContent = renderGeometry(decodedStrokeGeometry, raw.strokePaints);
    let outsideMaskContours: DecodedGeometry[] | undefined;
    if (strokeContent) {
      const strokeAlign = raw.strokeAlign ?? "INSIDE";
      const closedFillContours = decodedFillGeometry.filter(
        (item) => item.pathBounds,
      );
      const fallbackContours: DecodedGeometry[] =
        closedFillContours.length > 0
          ? closedFillContours
          : raw.type === "ROUNDED_RECTANGLE" && width > 0 && height > 0
            ? [
                {
                  d: roundedRectSvgPath(width, height, raw),
                  fillRule: "nonzero",
                  pathBounds: { minX: 0, minY: 0, maxX: width, maxY: height },
                },
              ]
            : [];
      if (strokeAlign === "INSIDE" && fallbackContours.length > 0) {
        // Kiwi stores INSIDE strokes as a 2*strokeWeight centered band, so clip
        // to the fill contour and keep bounds inside that contour.
        const clipId = `clip${definitions.length}`;
        definitions.push(
          `<clipPath id="${clipId}">${fallbackContours
            .map((item) => `<path d="${item.d}" clip-rule="${item.fillRule}"/>`)
            .join("")}</clipPath>`,
        );
        strokeContent = `<g clip-path="url(#${clipId})">${strokeContent}</g>`;
        for (const item of fallbackContours) {
          if (item.pathBounds) {
            mergeBounds(bounds, item.pathBounds);
          }
        }
      } else {
        for (const item of decodedStrokeGeometry) {
          if (item.pathBounds) {
            mergeBounds(bounds, item.pathBounds);
          }
        }
        if (strokeAlign === "OUTSIDE" && fallbackContours.length > 0) {
          outsideMaskContours = fallbackContours;
        }
      }
    }
    if (
      !strokeContent &&
      network &&
      raw.strokePaints?.some((p) => p.visible !== false)
    ) {
      const strokeWeight = Math.max(0, raw.strokeWeight ?? 1);
      strokeContent = vectorNetworkStrokes(
        network,
        raw.strokePaints,
        strokeWeight,
        raw.strokeCap,
        raw.strokeJoin,
        raw.dashPattern,
        color,
      );
      const netBounds = vectorNetworkBounds(network);
      if (netBounds && strokeWeight > 0) {
        const pad =
          raw.strokeCap === "SQUARE" || raw.strokeJoin === "MITER"
            ? strokeWeight
            : strokeWeight / 2;
        includeRect(
          bounds,
          netBounds.minX - pad,
          netBounds.minY - pad,
          netBounds.maxX + pad,
          netBounds.maxY + pad,
        );
      }
    }
    if (isAnalyticalEllipse) {
      const visibleFills = [...(raw.fillPaints ?? [])]
        .reverse()
        .filter((paint) => paint.visible !== false);
      if (!fillContent && visibleFills.length > 0) {
        fillContent = visibleFills
          .map(
            (paint) =>
              `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${color(paint)}"/>`,
          )
          .join("");
      }
      const visibleStrokes = [...(raw.strokePaints ?? [])]
        .reverse()
        .filter((paint) => paint.visible !== false);
      if (!strokeContent && visibleStrokes.length > 0) {
        const strokeWeight = Math.max(0, raw.strokeWeight ?? 1);
        const strokeAlign = raw.strokeAlign ?? "INSIDE";
        if (strokeWeight > 0) {
          if (
            strokeAlign === "INSIDE" &&
            strokeWeight * 2 >= Math.min(width, height)
          ) {
            strokeContent = visibleStrokes
              .map(
                (paint) =>
                  `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${color(paint)}"/>`,
              )
              .join("");
          } else {
            const attrs = strokeSvgAttrs(
              strokeWeight,
              raw.strokeCap,
              raw.strokeJoin,
              raw.dashPattern,
            );
            const offset =
              strokeAlign === "INSIDE"
                ? -strokeWeight / 2
                : strokeAlign === "OUTSIDE"
                  ? strokeWeight / 2
                  : 0;
            const rx = Math.max(0, width / 2 + offset);
            const ry = Math.max(0, height / 2 + offset);
            const overhang =
              strokeAlign === "INSIDE"
                ? 0
                : strokeAlign === "OUTSIDE"
                  ? strokeWeight
                  : strokeWeight / 2;
            if (overhang > 0) {
              includeRect(
                bounds,
                -overhang,
                -overhang,
                width + overhang,
                height + overhang,
              );
            }
            strokeContent = visibleStrokes
              .map(
                (paint) =>
                  `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${rx}" ry="${ry}" fill="none" stroke="${color(paint)}" ${attrs}/>`,
              )
              .join("");
          }
        }
      }
    }
    if (!fillContent && !strokeContent && raw.type === "LINE") {
      const visibleStrokes = [...(raw.strokePaints ?? [])]
        .reverse()
        .filter((paint) => paint.visible !== false);
      if (visibleStrokes.length > 0) {
        const strokeWeight = Math.max(0, raw.strokeWeight ?? 1);
        const attrs = strokeSvgAttrs(
          strokeWeight,
          raw.strokeCap,
          raw.strokeJoin,
          raw.dashPattern,
        );
        strokeContent = visibleStrokes
          .map(
            (paint) =>
              `<path d="M0 0L${width} ${height}" fill="none" stroke="${color(paint)}" ${attrs}/>`,
          )
          .join("");
        if (strokeWeight > 0) {
          includeLineStrokeBounds(
            bounds,
            0,
            0,
            width,
            height,
            strokeWeight,
            raw.strokeCap,
          );
        }
      }
    }
    if (!fillContent && !strokeContent) {
      return undefined;
    }
    let vbMinX = bounds.minX;
    let vbMinY = bounds.minY;
    let vbWidth = bounds.maxX - bounds.minX;
    let vbHeight = bounds.maxY - bounds.minY;
    if (vbWidth < 1) {
      vbMinX -= (1 - vbWidth) / 2;
      vbWidth = 1;
    }
    if (vbHeight < 1) {
      vbMinY -= (1 - vbHeight) / 2;
      vbHeight = 1;
    }
    if (outsideMaskContours && strokeContent) {
      // Clip OUTSIDE strokes to the complement of fillContours via evenodd without introducing mask colors.
      const clipId = `clip${definitions.length}`;
      const pad = 1;
      const outer = `M${vbMinX - pad} ${vbMinY - pad}H${vbMinX + vbWidth + pad}V${vbMinY + vbHeight + pad}H${vbMinX - pad}Z`;
      const holes = outsideMaskContours.map((item) => item.d).join(" ");
      definitions.push(
        `<clipPath id="${clipId}"><path clip-rule="evenodd" d="${outer} ${holes}"/></clipPath>`,
      );
      strokeContent = `<g clip-path="url(#${clipId})">${strokeContent}</g>`;
    }
    const content = fillContent + strokeContent;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${vbWidth}" height="${vbHeight}" viewBox="${vbMinX} ${vbMinY} ${vbWidth} ${vbHeight}"><defs>${definitions.join("")}</defs>${content}</svg>`;
  }
}

interface VectorNetwork {
  vertices: Point[];
  segments: {
    start: number;
    dx0: number;
    dy0: number;
    end: number;
    dx1: number;
    dy1: number;
  }[];
  regions: { windingRule: "evenodd" | "nonzero"; loops: number[][] }[];
}

function decodeVectorNetwork(
  bytes: Uint8Array,
  width: number,
  height: number,
  normalizedSize?: Point,
): VectorNetwork {
  assert(bytes.length >= 12, "Truncated Figma vector network");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertexCount = view.getUint32(0, true);
  const segmentCount = view.getUint32(4, true);
  const regionCount = view.getUint32(8, true);
  let pos = 12;
  assert(
    pos + vertexCount * 12 + segmentCount * 28 <= bytes.length,
    "Truncated Figma vector network",
  );
  const sx = normalizedSize?.x ? width / normalizedSize.x : 1;
  const sy = normalizedSize?.y ? height / normalizedSize.y : 1;
  const vertices: Point[] = [];
  for (let i = 0; i < vertexCount; i++, pos += 12) {
    const x = view.getFloat32(pos + 4, true) * sx;
    const y = view.getFloat32(pos + 8, true) * sy;
    assert(
      Number.isFinite(x) && Number.isFinite(y),
      "Invalid Figma vector coordinate",
    );
    vertices.push({ x, y });
  }
  const segments: VectorNetwork["segments"] = [];
  for (let i = 0; i < segmentCount; i++, pos += 28) {
    const start = view.getUint32(pos + 4, true);
    const dx0 = view.getFloat32(pos + 8, true) * sx;
    const dy0 = view.getFloat32(pos + 12, true) * sy;
    const end = view.getUint32(pos + 16, true);
    const dx1 = view.getFloat32(pos + 20, true) * sx;
    const dy1 = view.getFloat32(pos + 24, true) * sy;
    assert(
      start < vertexCount && end < vertexCount,
      "Invalid Figma vector segment",
    );
    assert(
      Number.isFinite(dx0) &&
        Number.isFinite(dy0) &&
        Number.isFinite(dx1) &&
        Number.isFinite(dy1),
      "Invalid Figma vector tangent",
    );
    segments.push({ start, dx0, dy0, end, dx1, dy1 });
  }
  const regions: VectorNetwork["regions"] = [];
  for (let i = 0; i < regionCount; i++) {
    assert(pos + 8 <= bytes.length, "Truncated Figma vector region");
    const windingRule =
      (view.getUint32(pos, true) & 1) === 0 ? "evenodd" : "nonzero";
    const loopCount = view.getUint32(pos + 4, true);
    pos += 8;
    const loops: number[][] = [];
    for (let j = 0; j < loopCount; j++) {
      assert(pos + 4 <= bytes.length, "Truncated Figma vector loop");
      const segCount = view.getUint32(pos, true);
      pos += 4;
      assert(
        pos + segCount * 4 <= bytes.length,
        "Truncated Figma vector loop",
      );
      const indices: number[] = [];
      for (let k = 0; k < segCount; k++, pos += 4) {
        const segIndex = view.getUint32(pos, true);
        assert(segIndex < segmentCount, "Invalid Figma vector region segment");
        indices.push(segIndex);
      }
      loops.push(indices);
    }
    regions.push({ windingRule, loops });
  }
  return { vertices, segments, regions };
}

function appendVectorSegment(
  commands: (string | number)[],
  vertices: Point[],
  seg: VectorNetwork["segments"][number],
  reverse: boolean,
) {
  const from = vertices[reverse ? seg.end : seg.start];
  const to = vertices[reverse ? seg.start : seg.end];
  const dx0 = reverse ? seg.dx1 : seg.dx0;
  const dy0 = reverse ? seg.dy1 : seg.dy0;
  const dx1 = reverse ? seg.dx0 : seg.dx1;
  const dy1 = reverse ? seg.dy0 : seg.dy1;
  if (dx0 === 0 && dy0 === 0 && dx1 === 0 && dy1 === 0) {
    commands.push("L", to.x, to.y);
  } else {
    commands.push(
      "C",
      from.x + dx0,
      from.y + dy0,
      to.x + dx1,
      to.y + dy1,
      to.x,
      to.y,
    );
  }
}

function vectorLoopPath(
  vertices: Point[],
  segments: VectorNetwork["segments"],
  indices: number[],
): string {
  if (!indices.length) {
    return "";
  }
  const first = segments[indices[0]];
  let reverse = false;
  if (indices.length > 1) {
    const second = segments[indices[1]];
    reverse = first.end !== second.start && first.end !== second.end;
  }
  let current = reverse ? first.end : first.start;
  const commands: (string | number)[] = [
    "M",
    vertices[current].x,
    vertices[current].y,
  ];
  for (const index of indices) {
    const seg = segments[index];
    const segReverse = seg.start !== current;
    appendVectorSegment(commands, vertices, seg, segReverse);
    current = segReverse ? seg.start : seg.end;
  }
  commands.push("Z");
  return commands.join(" ");
}

function vectorSubpaths(network: VectorNetwork): string {
  const { vertices, segments } = network;
  if (!segments.length) {
    return "";
  }
  const byVertex = new Map<number, number[]>();
  segments.forEach((seg, index) => {
    const startList = byVertex.get(seg.start) ?? [];
    startList.push(index);
    byVertex.set(seg.start, startList);
    if (seg.end !== seg.start) {
      const endList = byVertex.get(seg.end) ?? [];
      endList.push(index);
      byVertex.set(seg.end, endList);
    }
  });
  const used = new Uint8Array(segments.length);
  const commands: (string | number)[] = [];
  const traceFrom = (startIndex: number, startVertex: number) => {
    used[startIndex] = 1;
    const first = segments[startIndex];
    const firstReverse = first.start !== startVertex;
    let current = firstReverse ? first.start : first.end;
    commands.push("M", vertices[startVertex].x, vertices[startVertex].y);
    appendVectorSegment(commands, vertices, first, firstReverse);
    while (current !== startVertex) {
      const nextIndex = (byVertex.get(current) ?? []).find((idx) => !used[idx]);
      if (nextIndex === undefined) {
        break;
      }
      used[nextIndex] = 1;
      const seg = segments[nextIndex];
      const segReverse = seg.start !== current;
      appendVectorSegment(commands, vertices, seg, segReverse);
      current = segReverse ? seg.start : seg.end;
    }
    if (current === startVertex) {
      commands.push("Z");
    }
  };
  // Trace open paths from odd-degree endpoints first so strokes stay continuous.
  for (const [vertex, edges] of byVertex) {
    if (edges.length % 2 === 1) {
      for (const index of edges) {
        if (!used[index]) {
          traceFrom(index, vertex);
        }
      }
    }
  }
  for (let i = 0; i < segments.length; i++) {
    if (!used[i]) {
      traceFrom(i, segments[i].start);
    }
  }
  return commands.join(" ");
}

function vectorNetworkFills(
  network: VectorNetwork,
  paints: Paint[],
  color: (paint?: Paint) => string,
): string {
  const visible = [...paints].reverse().filter((p) => p.visible !== false);
  if (!visible.length) {
    return "";
  }
  if (network.regions.length > 0) {
    return visible
      .map((paint) => {
        const fill = color(paint);
        return network.regions
          .map((region) => {
            const d = region.loops
              .map((loop) =>
                vectorLoopPath(network.vertices, network.segments, loop),
              )
              .filter(Boolean)
              .join(" ");
            return d
              ? `<path d="${d}" fill="${fill}" fill-rule="${region.windingRule}"/>`
              : "";
          })
          .join("");
      })
      .join("");
  }
  const d = vectorSubpaths(network);
  if (!d) {
    return "";
  }
  return visible
    .map(
      (paint) =>
        `<path d="${d}" fill="${color(paint)}" fill-rule="evenodd"/>`,
    )
    .join("");
}

function strokeSvgAttrs(
  strokeWeight: number,
  strokeCap: string | undefined,
  strokeJoin: string | undefined,
  dashPattern?: number[],
): string {
  const cap =
    strokeCap === "ROUND"
      ? "round"
      : strokeCap === "SQUARE"
        ? "square"
        : "butt";
  const join =
    strokeJoin === "ROUND"
      ? "round"
      : strokeJoin === "BEVEL"
        ? "bevel"
        : "miter";
  const dash = dashPattern?.length
    ? ` stroke-dasharray="${dashPattern.join(" ")}"`
    : "";
  return `stroke-width="${strokeWeight}" stroke-linecap="${cap}" stroke-linejoin="${join}"${dash}`;
}

function roundedRectSvgPath(
  width: number,
  height: number,
  raw: FigNode,
): string {
  const base = Math.max(0, raw.cornerRadius ?? 0);
  let tl = Math.max(0, raw.rectangleTopLeftCornerRadius ?? base);
  let tr = Math.max(0, raw.rectangleTopRightCornerRadius ?? base);
  let br = Math.max(0, raw.rectangleBottomRightCornerRadius ?? base);
  let bl = Math.max(0, raw.rectangleBottomLeftCornerRadius ?? base);
  const scale = Math.min(
    1,
    tl + tr > width ? width / (tl + tr) : 1,
    bl + br > width ? width / (bl + br) : 1,
    tl + bl > height ? height / (tl + bl) : 1,
    tr + br > height ? height / (tr + br) : 1,
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    return `M0 0H${width}V${height}H0Z`;
  }
  return [
    `M${tl} 0`,
    `H${width - tr}`,
    tr > 0 ? `A${tr} ${tr} 0 0 1 ${width} ${tr}` : "",
    `V${height - br}`,
    br > 0 ? `A${br} ${br} 0 0 1 ${width - br} ${height}` : "",
    `H${bl}`,
    bl > 0 ? `A${bl} ${bl} 0 0 1 0 ${height - bl}` : "",
    `V${tl}`,
    tl > 0 ? `A${tl} ${tl} 0 0 1 ${tl} 0` : "",
    "Z",
  ].join("");
}

function vectorNetworkStrokes(
  network: VectorNetwork,
  paints: Paint[],
  strokeWeight: number,
  strokeCap: string | undefined,
  strokeJoin: string | undefined,
  dashPattern: number[] | undefined,
  color: (paint?: Paint) => string,
): string {
  const d = vectorSubpaths(network);
  if (!d) {
    return "";
  }
  const attrs = strokeSvgAttrs(strokeWeight, strokeCap, strokeJoin, dashPattern);
  return [...paints]
    .reverse()
    .filter((paint) => paint.visible !== false)
    .map(
      (paint) =>
        `<path d="${d}" fill="none" stroke="${color(paint)}" ${attrs}/>`,
    )
    .join("");
}

function scaleTextMetric(
  metric: { value: number; units?: string } | undefined,
  scale: number,
) {
  if (!metric || scale === 1 || metric.units !== "PIXELS") {
    return metric;
  }
  return { ...metric, value: metric.value * scale };
}

function scaleFigNode(source: FigNode, scale: number): FigNode {
  if (scale === 1) {
    return { ...source };
  }
  const scaled: FigNode = { ...source };
  if (source.transform) {
    scaled.transform = {
      ...source.transform,
      m02: finite(source.transform.m02, 0) * scale,
      m12: finite(source.transform.m12, 0) * scale,
    };
  }
  if (source.size) {
    scaled.size = {
      x: finite(source.size.x, 0) * scale,
      y: finite(source.size.y, 0) * scale,
    };
  }
  for (const key of ["minSize", "maxSize"] as const) {
    const val = source[key]?.value;
    if (val) {
      scaled[key] = {
        ...source[key],
        value: {
          ...val,
          ...(typeof val.x === "number" ? { x: val.x * scale } : {}),
          ...(typeof val.y === "number" ? { y: val.y * scale } : {}),
        },
      };
    }
  }
  for (const field of [
    "cornerRadius",
    "rectangleTopLeftCornerRadius",
    "rectangleTopRightCornerRadius",
    "rectangleBottomLeftCornerRadius",
    "rectangleBottomRightCornerRadius",
    "strokeWeight",
    "borderTopWeight",
    "borderRightWeight",
    "borderBottomWeight",
    "borderLeftWeight",
    "stackSpacing",
    "stackCounterSpacing",
    "stackHorizontalPadding",
    "stackVerticalPadding",
    "stackPaddingRight",
    "stackPaddingBottom",
    "fontSize",
  ] as const) {
    if (typeof source[field] === "number" && Number.isFinite(source[field])) {
      scaled[field] = source[field] * scale;
    }
  }
  if (Array.isArray(source.dashPattern)) {
    scaled.dashPattern = source.dashPattern.map((v: number) => v * scale);
  }
  if (Array.isArray(source.effects)) {
    scaled.effects = source.effects.map((effect: any) => ({
      ...effect,
      ...(typeof effect.radius === "number"
        ? { radius: effect.radius * scale }
        : {}),
      ...(typeof effect.spread === "number"
        ? { spread: effect.spread * scale }
        : {}),
      ...(effect.offset
        ? {
            offset: {
              x: finite(effect.offset.x, 0) * scale,
              y: finite(effect.offset.y, 0) * scale,
            },
          }
        : {}),
    }));
  }
  if (source.letterSpacing) {
    scaled.letterSpacing = scaleTextMetric(source.letterSpacing, scale);
  }
  if (source.lineHeight) {
    scaled.lineHeight = scaleTextMetric(source.lineHeight, scale);
  }
  if (source.textData?.styleOverrideTable?.length) {
    scaled.textData = {
      ...source.textData,
      styleOverrideTable: source.textData.styleOverrideTable.map((entry: any) => ({
        ...entry,
        ...(typeof entry.fontSize === "number"
          ? { fontSize: entry.fontSize * scale }
          : {}),
        ...(entry.letterSpacing
          ? { letterSpacing: scaleTextMetric(entry.letterSpacing, scale) }
          : {}),
        ...(entry.lineHeight
          ? { lineHeight: scaleTextMetric(entry.lineHeight, scale) }
          : {}),
      })),
    };
  }
  return scaled;
}

function convertLetterSpacing(raw?: { value: number; units?: string }): JSONObject {
  return {
    value: raw?.value ?? 0,
    unit: raw?.units === "PERCENT" ? "PERCENT" : "PIXELS",
  };
}

function convertLineHeight(raw?: { value: number; units?: string }): JSONObject {
  if (!raw) {
    return { unit: "AUTO" };
  }
  if (raw.units === "PIXELS") {
    return { value: raw.value, unit: "PIXELS" };
  }
  if (raw.units === "RAW") {
    return { value: raw.value * 100, unit: "PERCENT" };
  }
  return { value: raw.value, unit: "PERCENT" };
}

function convertTextStyleRuns(
  characters: string,
  characterStyleIDs: number[] | undefined,
  styleOverrideTable: FigNode[] | undefined,
  convertPaints: (paints?: Paint[]) => JSONObject[],
): JSONObject[] {
  if (!characters || !characterStyleIDs?.length || !styleOverrideTable?.length) {
    return [];
  }
  const byStyleId = new Map<number, JSONObject>();
  for (const entry of styleOverrideTable) {
    if (typeof entry.styleID !== "number" || entry.styleID === 0) {
      continue;
    }
    const style: JSONObject = {};
    if (entry.fontSize !== undefined) {
      style.fontSize = entry.fontSize;
    }
    if (entry.fontName?.family || entry.fontName?.style) {
      style.fontName = {
        family: entry.fontName.family ?? "",
        style: entry.fontName.style ?? "Regular",
      };
    }
    if (entry.textCase !== undefined) {
      style.textCase = entry.textCase;
    }
    if (entry.textDecoration !== undefined) {
      style.textDecoration = entry.textDecoration;
    }
    if (entry.letterSpacing !== undefined) {
      style.letterSpacing = convertLetterSpacing(entry.letterSpacing);
    }
    if (entry.lineHeight !== undefined) {
      style.lineHeight = convertLineHeight(entry.lineHeight);
    }
    if (entry.fillPaints !== undefined) {
      style.fills = convertPaints(entry.fillPaints);
    }
    if (Object.keys(style).length > 0) {
      byStyleId.set(entry.styleID, style);
    }
  }
  if (byStyleId.size === 0) {
    return [];
  }
  const runs: JSONObject[] = [];
  const limit = Math.min(characters.length, characterStyleIDs.length);
  let i = 0;
  while (i < limit) {
    const id = characterStyleIDs[i];
    let j = i + 1;
    while (j < limit && characterStyleIDs[j] === id) {
      j++;
    }
    const style = byStyleId.get(id);
    if (style) {
      runs.push({ start: i, length: j - i, style });
    }
    i = j;
  }
  return runs;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function includePoint(bounds: Bounds, x: number, y: number) {
  if (x < bounds.minX) {
    bounds.minX = x;
  }
  if (y < bounds.minY) {
    bounds.minY = y;
  }
  if (x > bounds.maxX) {
    bounds.maxX = x;
  }
  if (y > bounds.maxY) {
    bounds.maxY = y;
  }
}

function includeRect(
  bounds: Bounds,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
) {
  includePoint(bounds, minX, minY);
  includePoint(bounds, maxX, maxY);
}

function mergeBounds(target: Bounds, source: Bounds) {
  includeRect(target, source.minX, source.minY, source.maxX, source.maxY);
}

function includeQuadBezier1D(
  minMax: [number, number],
  p0: number,
  p1: number,
  p2: number,
) {
  if (p0 < minMax[0]) {
    minMax[0] = p0;
  }
  if (p0 > minMax[1]) {
    minMax[1] = p0;
  }
  if (p2 < minMax[0]) {
    minMax[0] = p2;
  }
  if (p2 > minMax[1]) {
    minMax[1] = p2;
  }
  const denom = p0 - 2 * p1 + p2;
  if (Math.abs(denom) > 1e-12) {
    const t = (p0 - p1) / denom;
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      const val = mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
      if (val < minMax[0]) {
        minMax[0] = val;
      }
      if (val > minMax[1]) {
        minMax[1] = val;
      }
    }
  }
}

function includeCubicBezier1D(
  minMax: [number, number],
  p0: number,
  p1: number,
  p2: number,
  p3: number,
) {
  for (const p of [p0, p3]) {
    if (p < minMax[0]) {
      minMax[0] = p;
    }
    if (p > minMax[1]) {
      minMax[1] = p;
    }
  }
  const a = p3 - 3 * p2 + 3 * p1 - p0;
  const b = p2 - 2 * p1 + p0;
  const c = p1 - p0;
  const evalAt = (t: number) => {
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      const val =
        mt * mt * mt * p0 +
        3 * mt * mt * t * p1 +
        3 * mt * t * t * p2 +
        t * t * t * p3;
      if (val < minMax[0]) {
        minMax[0] = val;
      }
      if (val > minMax[1]) {
        minMax[1] = val;
      }
    }
  };
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) {
      evalAt(-c / (2 * b));
    }
    return;
  }
  const disc = b * b - a * c;
  if (disc >= 0) {
    const sqrtD = Math.sqrt(disc);
    evalAt((-b + sqrtD) / a);
    evalAt((-b - sqrtD) / a);
  }
}

function includeQuadBezier(
  bounds: Bounds,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x: number,
  y: number,
) {
  const bx: [number, number] = [bounds.minX, bounds.maxX];
  const by: [number, number] = [bounds.minY, bounds.maxY];
  includeQuadBezier1D(bx, x0, cx, x);
  includeQuadBezier1D(by, y0, cy, y);
  bounds.minX = bx[0];
  bounds.maxX = bx[1];
  bounds.minY = by[0];
  bounds.maxY = by[1];
}

function includeCubicBezier(
  bounds: Bounds,
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x: number,
  y: number,
) {
  const bx: [number, number] = [bounds.minX, bounds.maxX];
  const by: [number, number] = [bounds.minY, bounds.maxY];
  includeCubicBezier1D(bx, x0, c1x, c2x, x);
  includeCubicBezier1D(by, y0, c1y, c2y, y);
  bounds.minX = bx[0];
  bounds.maxX = bx[1];
  bounds.minY = by[0];
  bounds.maxY = by[1];
}

function includeLineStrokeBounds(
  bounds: Bounds,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  strokeWeight: number,
  strokeCap: string | undefined,
) {
  const hw = strokeWeight / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) {
    includeRect(bounds, x0 - hw, y0 - hw, x0 + hw, y0 + hw);
    return;
  }
  const ux = dx / len;
  const uy = dy / len;
  const padX =
    strokeCap === "ROUND"
      ? hw
      : strokeCap === "SQUARE"
        ? (Math.abs(ux) + Math.abs(uy)) * hw
        : Math.abs(uy) * hw;
  const padY =
    strokeCap === "ROUND"
      ? hw
      : strokeCap === "SQUARE"
        ? (Math.abs(ux) + Math.abs(uy)) * hw
        : Math.abs(ux) * hw;
  includeRect(
    bounds,
    Math.min(x0, x1) - padX,
    Math.min(y0, y1) - padY,
    Math.max(x0, x1) + padX,
    Math.max(y0, y1) + padY,
  );
}

function vectorNetworkBounds(network: VectorNetwork): Bounds | undefined {
  if (!network.vertices.length) {
    return undefined;
  }
  const bounds: Bounds = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  if (!network.segments.length) {
    for (const v of network.vertices) {
      includePoint(bounds, v.x, v.y);
    }
    return bounds;
  }
  for (const seg of network.segments) {
    const from = network.vertices[seg.start];
    const to = network.vertices[seg.end];
    if (
      seg.dx0 === 0 &&
      seg.dy0 === 0 &&
      seg.dx1 === 0 &&
      seg.dy1 === 0
    ) {
      includePoint(bounds, from.x, from.y);
      includePoint(bounds, to.x, to.y);
    } else {
      includeCubicBezier(
        bounds,
        from.x,
        from.y,
        from.x + seg.dx0,
        from.y + seg.dy0,
        to.x + seg.dx1,
        to.y + seg.dy1,
        to.x,
        to.y,
      );
    }
  }
  return Number.isFinite(bounds.minX) ? bounds : undefined;
}

function pathCommandsWithBounds(
  bytes: Uint8Array,
  scale = 1,
): {
  d: string;
  pathBounds?: Bounds;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const commands = ["Z", "M", "L", "Q", "C"];
  const counts = [0, 2, 2, 4, 6];
  const result: (string | number)[] = [];
  const bounds: Bounds = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  for (let offset = 0; offset < bytes.length;) {
    const opcode = bytes[offset++];
    assert(opcode < commands.length, "Invalid Figma path command");
    result.push(commands[opcode]);
    assert(
      offset + counts[opcode] * 4 <= bytes.length,
      "Truncated Figma vector geometry",
    );
    const nums: number[] = [];
    for (let i = 0; i < counts[opcode]; i++, offset += 4) {
      const value = view.getFloat32(offset, true) * scale;
      assert(Number.isFinite(value), "Invalid Figma path coordinate");
      result.push(value);
      nums.push(value);
    }
    switch (opcode) {
      case 0:
        curX = startX;
        curY = startY;
        break;
      case 1:
        curX = nums[0];
        curY = nums[1];
        startX = curX;
        startY = curY;
        includePoint(bounds, curX, curY);
        break;
      case 2:
        curX = nums[0];
        curY = nums[1];
        includePoint(bounds, curX, curY);
        break;
      case 3:
        includeQuadBezier(bounds, curX, curY, nums[0], nums[1], nums[2], nums[3]);
        curX = nums[2];
        curY = nums[3];
        break;
      case 4:
        includeCubicBezier(
          bounds,
          curX,
          curY,
          nums[0],
          nums[1],
          nums[2],
          nums[3],
          nums[4],
          nums[5],
        );
        curX = nums[4];
        curY = nums[5];
        break;
    }
  }
  return {
    d: result.join(" "),
    pathBounds: Number.isFinite(bounds.minX) ? bounds : undefined,
  };
}

// Reuse the existing plugin importer, including its parent links and SVG assets.
function normalize(
  nodes: JSONObject[],
  images: Record<string, string>,
  vectors: Record<string, string>,
): FigmaData {
  const keys: string[] = [],
    strings: string[] = [];
  const keyIndices = new Map<string, string>(),
    stringIndices = new Map<string, string>();
  const intern = (
    value: string,
    values: string[],
    indices: Map<string, string>,
  ) => {
    let index = indices.get(value);
    if (index === undefined) {
      index = values.length.toString(36);
      values.push(value);
      indices.set(value, index);
    }
    return index;
  };
  const object = (value: JSONObject): JSONObject =>
    Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== null && item !== undefined)
        .map(([key, item]) => [intern(key, keys, keyIndices), visit(item)]),
    );
  const visit = (value: Serializable): Serializable => {
    if (typeof value === "string") {
      return intern(value, strings, stringIndices);
    }
    if (Array.isArray(value)) {
      return value.map(visit);
    }
    if (value !== null && typeof value === "object") {
      return object(value);
    }
    return value;
  };
  return {
    i: images,
    v: vectors,
    k: keys,
    s: strings,
    n: nodes.map(object).reverse(),
  };
}
