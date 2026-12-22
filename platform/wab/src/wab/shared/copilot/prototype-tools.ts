import { COMMENT_TOOL_META } from "@/wab/shared/copilot/comment-tools";
import { DEFAULT_MARGIN_FOR_NEW_FRAMES } from "@/wab/shared/canvas-constants";
import { componentReviewContextSchema, componentReviewResultSchema } from "@/wab/shared/copilot/component-review";
import { mutationReceiptSchema } from "@/wab/shared/copilot/mutation-receipt";
import { toolPresentationSchema } from "@/wab/shared/copilot/presentation";
import { modelReadOptions, modelReadResultSchema, projectCollections } from "@/wab/shared/copilot/model-read";
import { tokenTypes } from "@/wab/commons/StyleToken";
import {
  localEditBindingSchema,
  localEditToolNames,
} from "@/wab/shared/copilot/local-edit";
import type { JsonValue } from "@/wab/shared/core/lang";
import {
  NORMAL_STATE_VARIABLE_TYPES,
  interactionActionSchema,
  interactionConditionSchema,
} from "@/wab/shared/core/states";
import {
} from "@/wab/shared/web-exporter/schema";
import { z } from "zod";

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(jsonValue),
  ]),
);
const uuid = z.string().min(1);
const element = { componentUuid: uuid, elementUuid: uuid };
const canvasVisibility = z.object({
  visible: z.boolean(),
  reason: z.enum(["visible", "scroll-clipped", "layout-clipped", "outside-viewport", "hidden", "no-layout", "not-rendered"]),
});
const libraryComponent = z.object({
  name: uuid,
  displayName: z.string(),
  description: z.string().optional(),
  importPath: z.string().optional(),
  importName: z.string().optional(),
  section: z.string().optional(),
  isContext: z.boolean(),
});
const librarySummary = z.object({
  name: uuid,
  codeName: z.string().optional(),
  category: z.string().optional(),
  projectIds: z.array(uuid),
  installed: z.boolean(),
  installedProjects: z.array(z.object({ projectId: uuid, version: uuid })),
});
const libraryPublication = z.object({
  projectId: uuid,
  name: uuid,
  version: uuid,
  installedVersion: z.string().nullable(),
  updateAvailable: z.boolean(),
});
const libraryPaging = {
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(30),
};
const libraryPage = { total: z.number().int(), nextOffset: z.number().int().optional() };

/** Wire contracts shared by the browser bridge and host-frame implementations. */
const EDIT_TOOL_META = {
  identify: {
    toolName: "identify",
    title: "Identify AI session",
    description:
      "Start a prototype session; returns project identity and edit permissions. Call before other tools.",
    inputSchema: z
      .object({
        model: uuid,
        client: uuid,
        skill: uuid,
        outputFormat: z.enum(["json", "xml"]).default("json"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: uuid,
      projectName: z.string(),
      canEdit: z.boolean(),
    }),
  },
  read: {
    toolName: "read",
    title: "Read project resources",
    description:
      "Read native models directly by componentUuid and elementUuid regardless of the active canvas. Supports batched targets. tree returns structure/Slot IDs without values; depth expands structure. properties reads base-variant values/styles/attributes/text (root for component targets); propNames selects only named values (requires view:properties with targeted components/elements). contract returns registered Props/Slots/defaults/enums/event signatures and globalActions. isContext:true identifies a project-wide global context, not an insertable component; this identity survives fields projections. Read collection:globalContexts for installed instances/settings and use qualified globalActions directly without a page wrapper. full fields provides parameter IDs and implementation metadata. context reads owning states/events/queries/variants. full preserves complete target markup and models. fields projects values; omitted data is not empty. No targets returns project counts; collection/offset/limit pages inventory. Projects list dependency identities/versions; use fromProject to read each dependency's resources. Inherited nodes expose editable:false and source slot identity; imported definitions are read-only. Model reads include hidden/unmounted nodes; visual absence is not model absence. In the visible editor, a targeted local read temporarily reveals supported content, scrolls nested containers and locates its first explicit element (or first component root) within the current canvas without selecting nodes or switching the property panel. Automatic presentation never navigates to a dedicated Page/component canvas; unavailable targets leave the current canvas unchanged. Automatic presentation runs in the background and never delays model execution. presentation with reason:pending and visible:null acknowledges the request, not verified visibility; it does not require waiting, retrying or recovery. Inventory/dependency/registration reads do not redirect the canvas. If a target is missing, check its defining component, pagination and current UUID before concluding it was never created. Only an explicitly requested visual inspection needs separate screenshot/selection evidence; do not repeat a successful mutation to retry presentation.",
    inputSchema: z
      .object({
        ...modelReadOptions,
        collection: projectCollections.optional(),
        fromProject: uuid.optional().describe("Read scope: current project or a reachable native dependency ID, including indirect dependencies. Targets must belong to that project. Imported models remain read-only."),
        nameContains: uuid.optional().describe("Case-insensitive inventory name filter; requires collection. Discover components and their real UUIDs/contracts together with collection:components, view:contract."),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(50),
        componentUuids: z.array(uuid).max(30).optional().describe("Exact model UUIDs returned by read inventories/contracts, never component names or registration keys. For name-based discovery use collection:components and nameContains, optionally view:contract."),
        elements: z.array(z.object(element).strict()).max(30).optional(),
      })
      .strict(),
    outputSchema: modelReadResultSchema,
  },
  listLibraries: {
    toolName: "listLibraries",
    title: "Find available and installed component libraries",
    description:
      "List the current Component Store catalog and installed dependencies without installing or saving. Search library names, code names (for example icons, overseas, react-ui), and categories with query; punctuation and spaces are ignored. installed filters fully installed libraries. Each result returns exact projectIds for installLibrary/upgradeLibrary. A library with multiple projectIds requires all of them. getLibrary reads its latest published components/version; searchLibraryComponents finds a needed component across libraries before installation. Synthetic session-only palettes are excluded.",
    inputSchema: z.object({ query: uuid.optional(), installed: z.boolean().optional(), ...libraryPaging }).strict(),
    outputSchema: z.object({ libraries: z.array(librarySummary), ...libraryPage }),
  },
  getLibrary: {
    toolName: "getLibrary",
    title: "Inspect a published library before installation",
    description:
      "Read the latest publication for a library projectId, its installed version/update availability, package names, required dependency versions and paginated component inventory. query filters registered names, display names, import names, descriptions and sections. Reads published models through authenticated APIs in an isolated bundler; never installs, opens, saves or executes library code. Inventory metadata is not a live Props/Slots contract. After installLibrary/upgradeLibrary, use read with fromProject, collection:components and view:contract.",
    inputSchema: z.object({ projectId: uuid, query: uuid.optional(), ...libraryPaging }).strict(),
    outputSchema: libraryPublication.extend({
      packages: z.array(z.string()),
      dependencies: z.array(z.object({ projectId: uuid, name: uuid, version: uuid })),
      components: z.array(libraryComponent),
      ...libraryPage,
    }),
  },
  searchLibraryComponents: {
    toolName: "searchLibraryComponents",
    title: "Find which library provides a component",
    description:
      "Search latest published component names, display names, import names, descriptions and sections across the visible Component Store and installed libraries, including libraries not installed yet. Returns exact library projectId/version with each match for installLibrary. projectId optionally restricts to one library. Does not install or execute library code. Global search reads publications and can be slower than listLibraries/getLibrary; failures lists libraries that could not be searched, so incomplete results do not prove absence. Page with offset/limit, then install and read live contracts before composition.",
    inputSchema: z.object({ query: uuid, projectId: uuid.optional(), ...libraryPaging }).strict(),
    outputSchema: z.object({
      components: z.array(libraryComponent.extend({ projectId: uuid, libraryName: uuid, version: uuid })),
      libraries: z.array(libraryPublication),
      failures: z.array(z.object({ projectId: uuid, message: z.string() })),
      ...libraryPage,
    }),
  },
  installLibrary: {
    toolName: "installLibrary",
    title: "Install a published component library",
    description:
      "Install a library through Studio dependency operations and load its component registrations. Discover the exact projectId with listLibraries or searchLibraryComponents; inspect getLibrary for publication details. An already installed library is a no-op; use upgradeLibrary to update it. Requires full edit permission. Save separately and read the installed contracts before inserting components.",
    inputSchema: z.object({ projectId: uuid }).strict(),
    outputSchema: z.object({
      projectId: uuid,
      version: uuid,
      installed: z.boolean(),
    }),
  },
  upgradeLibrary: {
    toolName: "upgradeLibrary",
    title: "Upgrade an installed component library",
    description:
      "Upgrade an already installed library to its latest published package through Studio dependency operations. Discover projectId with listLibraries installed:true; getLibrary reports latest/installed versions and update availability. Atomically aligns its already installed dependencies to the exact versions required by that publication. Keeps local pages and rewrites their references. Requires an editable project; save separately and read the new component contracts before use.",
    inputSchema: z.object({ projectId: uuid }).strict(),
    outputSchema: z.object({
      projectId: uuid,
      previousVersion: uuid,
      version: uuid,
      upgraded: z.boolean(),
    }),
  },
  queryElements: {
    toolName: "queryElements",
    title: "Find editable elements by their contract",
    description:
      "Search a component subtree by element name, native tag or registered component UUID. Returns shallow native nodes, with the same depth/view/fields projection as read. total and nextOffset make pagination explicit. This searches the model, including hidden nodes; finish pagination and verify the defining component before treating an empty result as uncreated.",
    inputSchema: z
      .object({
        ...modelReadOptions,
        offset: z.number().int().nonnegative().default(0),
        componentUuid: uuid,
        elementUuid: uuid.optional(),
        nameContains: uuid.optional(),
        tag: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .optional(),
        registeredComponentUuid: uuid.optional(),
        limit: z.number().int().min(1).max(50).default(20),
      })
      .strict(),
    outputSchema: modelReadResultSchema,
  },
  renameComponent: {
    toolName: "renameComponent",
    title: "Rename a page or component",
    description: "Rename the directory entry by UUID, preserving its route and references.",
    inputSchema: z.object({ componentUuid: uuid, name: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  removeArtboard: {
    toolName: "removeArtboard",
    title: "Remove a shared artboard",
    description: "Remove only this frame reference from its mixed canvas. Preserve the underlying page or component.",
    inputSchema: z.object({ canvasName: uuid, frameUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  updatePageSettings: {
    toolName: "updatePageSettings",
    title: "Update page settings",
    description: "Update the route and plain-text page metadata of a local page. Other settings remain intact.",
    inputSchema: z.object({ componentUuid: uuid, path: z.string().regex(/^\/(?!\/)/).optional(), title: z.string().optional(), description: z.string().optional(), canonical: z.string().optional() }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  duplicateComponent: {
    toolName: "duplicateComponent",
    title: "Duplicate a page or component",
    description: "Clone a local definition with a new name and optionally place it on a canvas. Routes apply only to pages.",
    inputSchema: z.object({ componentUuid: uuid, name: uuid, path: z.string().regex(/^\/(?!\/)/).optional(), canvasName: uuid.optional() }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  replacePageLinks: {
    toolName: "replacePageLinks",
    title: "Replace native page links",
    description: "Replace structured PageHref references to a local page with references to another page. Literal URLs and code expressions are left intact.",
    inputSchema: z.object({ componentUuid: uuid, targetPageUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  readCanvasFlow: {
    toolName: "readCanvasFlow",
    title: "Read group flow and page entrances",
    description: "Read ordered frames and static navigations on each page artboard for its configured variants. Each link identifies its source page, control, event, conditional status, destination and group scope. pagesWithoutInbound lists distinct pages with no statically resolved link from another page in this group, including intentional start pages. Inspects bindings authored on the page tree, including component instance props. Dynamic destinations, nested component implementations and runtime reachability require separate inspection.",
    inputSchema: z.object({ canvasName: uuid }).strict(),
    outputSchema: z.object({
      canvasName: uuid,
      frames: z.array(z.object({ frameUuid: uuid, componentUuid: uuid, name: z.string(), path: z.string().nullable() })),
      links: z.array(z.object({
        sourceFrameUuid: uuid, sourcePageUuid: uuid, sourcePageName: z.string(),
        elementUuid: uuid, elementName: z.string(), event: z.string(), property: z.string(),
        conditional: z.boolean(), kind: z.enum(["page", "external", "dynamic", "anchor"]),
        destination: z.string().nullable(),
        target: z.object({ pageUuid: uuid, name: z.string(), inGroup: z.boolean() }).nullable(),
      })),
      pagesWithoutInbound: z.array(z.object({ pageUuid: uuid, name: z.string() })),
      connectors: z.array(z.object({
        id: uuid,
        sourceFrameUuid: uuid,
        sourceElementUuid: uuid.optional(),
        targetFrameUuid: uuid,
        label: z.string().optional(),
      })),
    }),
  },
  createConnector: {
    toolName: "createConnector",
    title: "Create flow connector",
    description: "Create a persistent visual flow connector arrow between two artboards in a custom canvas group, with an optional action/condition label and optional source element anchor.",
    inputSchema: z.object({
      canvasName: uuid,
      sourceFrameUuid: uuid,
      sourceElementUuid: uuid.optional(),
      targetFrameUuid: uuid,
      label: z.string().optional(),
    }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateConnector: {
    toolName: "updateConnector",
    title: "Update flow connector",
    description: "Update the label, target artboard, or source element anchor of an existing flow connector in a custom canvas group.",
    inputSchema: z.object({
      canvasName: uuid,
      connectorId: uuid,
      label: z.string().optional(),
      targetFrameUuid: uuid.optional(),
      sourceElementUuid: uuid.nullable().optional(),
    }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteConnector: {
    toolName: "deleteConnector",
    title: "Delete flow connector",
    description: "Remove a flow connector from a custom canvas group.",
    inputSchema: z.object({
      canvasName: uuid,
      connectorId: uuid,
    }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  reorderArtboards: {
    toolName: "reorderArtboards",
    title: "Arrange a group in flow order",
    description: "Set the group’s frame order and lay out all frames left to right on one row, anchored at the group’s top-left corner using native frame spacing. Supply every existing frame UUID exactly once in the desired order. Read the sequence with readCanvasFlow. Page definitions and navigation actions are preserved.",
    inputSchema: z.object({ canvasName: uuid, frameUuids: z.array(uuid).min(1) }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  readPageReferences: {
    toolName: "readPageReferences",
    title: "Find incoming page links",
    description: "List structured PageHref references to a local page by source component, element and interaction where applicable.",
    inputSchema: z.object({ componentUuid: uuid }).strict(),
    outputSchema: z.object({ references: z.array(z.object({ componentUuid: uuid, elementUuid: uuid.optional(), interactionUuid: uuid.optional() })) }),
  },
  createCanvas: {
    toolName: "createCanvas",
    title: "Create a freeform canvas",
    description:
      "Create a native mixed arena for arranging multiple component/page artboards. The unique canvas name is its native identity.",
    inputSchema: z.object({ name: uuid, description: z.string().optional() }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteCanvas: {
    toolName: "deleteCanvas",
    title: "Delete a freeform canvas",
    description:
      "Remove a mixed arena and its preview frames; referenced pages and named components remain. Returns standard mutation receipt with created: [] and confirmation messages. Undo is supported.",
    inputSchema: z.object({ canvasName: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateCanvas: {
    toolName: "updateCanvas",
    title: "Rename a freeform canvas",
    description:
      "Rename or describe a mixed canvas without recreating its frames.",
    inputSchema: z.object({ canvasName: uuid, name: uuid.optional(), description: z.string().optional() }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateArtboard: {
    toolName: "updateArtboard",
    title: "Resize and arrange a preview artboard",
    description:
      "Update viewport dimensions, size modes (fixed or hug to fit content), position, or view mode (stretch to fill the canvas or centered with default padding) of an existing mixed-canvas frame, preserving its component reference. Prefer preset from devicePresets for standard Desktop, Phone, or Tablet devices instead of arbitrary dimensions.",
    inputSchema: z
      .object({
        canvasName: uuid,
        frameUuid: uuid,
        targetCanvasName: uuid.optional().describe("Move this existing frame to another mixed canvas."),
        preset: uuid.optional().describe("Native Studio device preset name from devicePresets. Applies that preset's width and height and resets widthMode/heightMode to fixed; cannot be combined with width or height."),
        width: z.number().int().min(320).max(4096).optional(),
        height: z.number().int().min(1).max(16384).optional(),
        widthMode: z.enum(["fixed", "hug"]).optional().describe("Whether frame width is fixed or hugs its content."),
        heightMode: z.enum(["fixed", "hug"]).optional().describe("Whether frame height is fixed or hugs its content."),
        x: z.number().min(0).max(100000).optional(),
        y: z.number().min(0).max(100000).optional(),
        viewMode: z.enum(["stretch", "centered"]).optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  setPageViewport: {
    toolName: "setPageViewport",
    title: "Set page preview device preset",
    description:
      "Set Page arena columns to a single Studio device preset (Desktop by default; choose a Phone or Tablet preset from devicePresets for mobile designs), removing other device columns. Supply componentUuid to change only that page; omission changes all pages. Keeps page definitions and variant rows. Custom variant frames use the same size. Does not change page CSS; update fixed root constraints separately.",
    inputSchema: z
      .object({
        preset: uuid.default("Desktop"),
        componentUuid: uuid.optional(),
        frameUuid: uuid.optional().describe("Change only this dedicated page frame. Requires componentUuid. Omit to consolidate device columns."),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteBreakpoint: {
    toolName: "deleteBreakpoint",
    title: "Remove a screen breakpoint",
    description:
      "Remove an active screen variant through native variant operations, including its style overrides and frame references. Read affected content first; undo is supported.",
    inputSchema: z.object({ variantUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createArtboard: {
    toolName: "createArtboard",
    title: "Place an artboard on a freeform canvas",
    description:
      "Add an existing local page/component at a Studio device preset or explicit viewport size. Prefer preset from devicePresets for standard Desktop, Phone, or Tablet devices instead of arbitrary dimensions. Set widthMode/heightMode to hug to let a custom artboard grow and shrink with its content. Defaults to non-overlapping placement; x/y supply explicit canvas coordinates. Studio normalizes all artboards to a nonnegative origin; read returned canvas positions after insertion.",
    inputSchema: z
      .object({
        canvasName: uuid,
        componentUuid: uuid,
        preset: uuid.optional().describe("Native Studio device preset name from devicePresets. Sets width and height to that preset when width and height are omitted."),
        width: z.number().int().min(320).max(4096).optional(),
        height: z.number().int().min(1).max(16384).optional(),
        widthMode: z.enum(["fixed", "hug"]).optional().describe("Whether frame width is fixed or hugs its content."),
        heightMode: z.enum(["fixed", "hug"]).optional().describe("Whether frame height is fixed or hugs its content."),
        x: z.number().min(-100000).max(100000).optional(),
        y: z.number().min(-100000).max(100000).optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  findEmptySpace: {
    toolName: "findEmptySpace",
    title: "Find a non-overlapping artboard position",
    description:
      "Find a rectangle in native mixed-canvas coordinates. Optional frameUuid anchors placement in one of four directions; padding maintains separation. Use returned x/y with createArtboard.",
    inputSchema: z
      .object({
        canvasName: uuid,
        width: z.number().int().min(1).max(4096),
        height: z.number().int().min(1).max(16384),
        direction: z.enum(["top", "right", "bottom", "left"]).default("right"),
        padding: z.number().min(0).max(4096).default(DEFAULT_MARGIN_FOR_NEW_FRAMES),
        frameUuid: uuid.optional(),
      })
      .strict(),
    outputSchema: z.object({ canvasName: uuid, x: z.number(), y: z.number() }),
  },
  navigateCanvas: {
    toolName: "navigateCanvas",
    title: "Open a freeform canvas",
    description:
      "Open a native mixed canvas and focus the given frameUuid, or its first artboard if omitted. For a Page, prefer its frameUuid in the target group. Find the canvasName and frameUuid with read collection:canvases.",
    inputSchema: z
      .object({ canvasName: uuid, frameUuid: uuid.optional() })
      .strict(),
    outputSchema: z.object({ canvasName: uuid, frameUuid: uuid.optional(), componentUuid: uuid.optional() }),
  },
  readVector: {
    toolName: "readVector",
    title: "Read SVG source geometry",
    description:
      "Read the sanitized SVG source and local asset identity for an SVG-backed image/icon element. Ordinary raster images are rejected.",
    inputSchema: z.object(element).strict(),
    outputSchema: z.object({
      elementUuid: uuid,
      assetUuid: uuid,
      svg: z.string(),
      width: z.number().nullable(),
      height: z.number().nullable(),
    }),
  },
  updateVector: {
    toolName: "updateVector",
    title: "Update SVG source geometry",
    description:
      "Replace the sanitized SVG source of an existing local SVG asset, preserving element and asset UUIDs. All instances referencing that asset update together. ReadVector returns its source for path/fill/stroke editing. Imported assets and raster images are rejected.",
    inputSchema: z
      .object({ ...element, svg: z.string().min(1).max(200000) })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  createComponent: {
    toolName: "createComponent",
    title: "Create page or reusable component",
    description:
      "Create an editable empty page/component. A page starts with one device column using the live Studio preset (Desktop by default; choose a Phone or Tablet preset from devicePresets for mobile designs) and is listed in the read-only project page overview. Specify canvasName to place a frame in a business canvas. Then insertHtml into its root. Names and page paths must be unique.",
    inputSchema: z
      .object({
        name: uuid,
        type: z.enum(["page", "component"]).default("page"),
        canvasName: uuid.optional(),
        preset: uuid.default("Desktop").describe("Native device preset for a new page (choose a Phone or Tablet preset from devicePresets for mobile designs); ignored for reusable components"),
        path: z
          .string()
          .regex(/^\/(?!\/)/)
          .optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  importWebPage: {
    toolName: "importWebPage",
    title: "Import a captured web page",
    description:
      "Import static captured HTML into an independent editable artboard in one undoable transaction. Uses the current mixed canvas or the source page's associated canvas. Does not create a routed page or reusable component. Returns the destination canvas, artboard, inserted element UUIDs and warnings. Captured content cannot define executable bindings or component registrations.",
    inputSchema: z
      .object({
        html: z.string().min(1).max(200000),
        sourceArena: z
          .object({
            id: uuid,
            type: z.enum(["custom", "page", "component"]),
          })
          .strict()
          .optional(),
        name: z
          .string()
          .regex(/^[A-Z][A-Za-z0-9]*$/)
          .default("ImportedPage"),
        width: z.number().int().min(1).max(4096).default(1440),
        height: z.number().int().min(1).max(16384).optional(),
        projectId: uuid,
      })
      .strict(),
    outputSchema: z.object({
      canvasName: z.string(),
      frameUuid: uuid,
      componentUuid: uuid,
      elementUuids: z.array(uuid),
      warnings: z.array(z.string()),
    }),
  },
  insertHtml: {
    toolName: "insertHtml",
    title: "Insert editable prototype markup",
    description:
      'Convert HTML/CSS and <plasmic-component data-plasmic-component="exact registered name" data-plasmic-project="imported project ID" data-props=\'JSON\'> into editable canvas elements. Read contract.props before composition: type:slot accepts a string in data-props or structured content in <slot name="EXACT_PROP_NAME">...</slot>; other props use data-props. The same prop name can have different types on different components. data-plasmic-component uses the discovered registration name, not its UUID. CSS @media must match existing breakpoints. Defaults to append to root; replace requires an explicit elementUuid. Safely discarded styles, unknown props and invalid optional literal props are reported in successful result messages. Missing components and invalid required props, slots or bindings reject the whole call. For a missing component, read installed names/contracts, correct the reference and retry; do not drop the component or abandon the design task.',
    inputSchema: z
      .object({
        componentUuid: uuid,
        elementUuid: uuid.optional(),
        html: z.string().min(1).max(200000),
        location: z
          .enum(["before", "after", "prepend", "append", "replace"])
          .default("append"),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  changeElement: {
    toolName: "changeElement",
    title: "Change element name, props or layout",
    description:
      "Modify an existing element in a local page/component. text updates plain native text without replacing its identity; rich or bound text requires its existing editing contract. name renames a native element or component instance using Studio's reference updates; read back the applied name because conflicts are disambiguated. Props are validated against its registered contract. resetProps removes explicit prop overrides, including empty slot overrides, to restore component defaults; remove nonempty slot content first. styles uses CSS property names (null removes a style); visibleIf and repeat.collection use {{ JS }} bindings (null clears); variantUuids selects existing component/global variants. Unsupported styles, unknown props and invalid optional literal props are ignored with successful result messages; existing valid values are preserved. Invalid required props, slots or bindings reject the whole call. For text or slot content use insertHtml replace on that text element or its slot child. In the visible editor, the result automatically presents the edited target using temporary content reveal, canvas positioning and scrolling within the current canvas without selecting nodes, navigating to a dedicated Page/component canvas, switching the property panel, calling authored business handlers or changing saved display defaults. Presentation is a best-effort background request: reason:pending and visible:null do not block the mutation or establish visibility. Display failures and timeouts never fail or roll back a successful model operation. A missing model target requires inventory/UUID verification, not an invented replacement.",
    inputSchema: z
      .object({
        ...element,
        name: z.string().trim().min(1).optional(),
        text: z.string().max(100000).optional(),
        props: z.record(jsonValue).optional().describe("Public runtime props from the component contract. Internal editing controls are not writable; Studio reveals selected content automatically."),
        resetProps: z.array(uuid).min(1).optional().describe("Public runtime props to reset to their component defaults."),
        styles: z
          .record(z.string().nullable())
          .describe(
            "CSS declarations only. Use actual CSS property names or custom --variables; do not put metadata such as reason in styles. null removes an existing declaration.",
          )
          .optional(),
        variantUuids: z.array(uuid).optional(),
        visibleIf: z.string().min(1).nullable().optional(),
        repeat: z
          .object({
            collection: z.string().min(1),
            itemName: uuid.optional(),
            indexName: uuid.optional(),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteElement: {
    toolName: "deleteElement",
    title: "Delete an element",
    description:
      "Remove an element from a local component using Studio's reference checks. Root elements cannot be deleted. Changes are undoable.",
    inputSchema: z.object(element).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createState: {
    toolName: "createState",
    title: "Create prototype state",
    description:
      "Add private page/component state for interactive prototypes. Bind props with {{ $state.name }} and use createInteraction to change it. Returns a compact receipt with created state identity; read context explicitly when needed.",
    inputSchema: z
      .object({
        componentUuid: uuid,
        name: uuid,
        variableType: z.enum(NORMAL_STATE_VARIABLE_TYPES),
        initialValue: jsonValue.optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  createInteraction: {
    toolName: "createInteraction",
    title: "Add a prototype interaction",
    description:
      "Append an action to a DOM/component event using validated event names and state references. Supports updateVariable, updateVariant, customFunction and navigation. condition gates any action, including navigation, with event arguments or page state. Prefer href for direct links; use navigation on a Form's validated onFinish event when submission must pass validation first. Read the element and component contract first.",
    inputSchema: z
      .object({
        ...element,
        eventName: uuid,
        name: uuid,
        action: interactionActionSchema(),
        condition: interactionConditionSchema.optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateInteraction: {
    toolName: "updateInteraction",
    title: "Update a prototype interaction",
    description:
      "Update an existing event step by its interaction UUID from read. Preserves the step identity, event signature and sibling steps. Renaming rewrites $steps references; action replaces the existing action instead of appending a duplicate. condition changes the run condition; omitted preserves it, true removes it, false disables the step. Unsupported action replacements are rejected.",
    inputSchema: z
      .object({
        ...element,
        interactionUuid: uuid,
        name: uuid.optional(),
        action: interactionActionSchema().optional(),
        condition: interactionConditionSchema.optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteInteraction: {
    toolName: "deleteInteraction",
    title: "Delete a prototype interaction",
    description:
      "Remove an event step by its interaction UUID from read. Rejects deletion when sibling steps reference its result. Removes the event handler when its last step is deleted. Undo restores the step and handler.",
    inputSchema: z.object({ ...element, interactionUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createStyleToken: {
    toolName: "createStyleToken",
    title: "Create a design token",
    description:
      "Create a reusable CSS design token. Use its returned UUID in var(--token-UUID).",
    inputSchema: z
      .object({ name: uuid, type: z.enum(tokenTypes), value: uuid })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  copyElement: {
    toolName: "copyElement",
    title: "Copy an editable subtree",
    description:
      "Copy a subtree with new UUIDs into the same component. Preserves styles, props, slots and interactions. Returns copied root identities in created; use the receipt or a batch binding for subsequent edits.",
    inputSchema: z
      .object({
        ...element,
        targetUuid: uuid,
        location: z
          .enum(["before", "after", "prepend", "append"])
          .default("after"),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  moveElement: {
    toolName: "moveElement",
    title: "Move an editable subtree",
    description:
      "Reparent or reorder a subtree within its component, keeping UUIDs. Root moves, self-targeting and ancestor cycles are rejected.",
    inputSchema: z
      .object({
        ...element,
        targetUuid: uuid,
        location: z.enum(["before", "after", "prepend", "append"]),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateState: {
    toolName: "updateState",
    title: "Update a typed state variable",
    description:
      "Rename a state, update its type or initial literal value. Studio rewrites state references when renaming and validates defaults against the type.",
    inputSchema: z
      .object({
        componentUuid: uuid,
        stateUuid: uuid,
        name: uuid.optional(),
        variableType: z.enum(NORMAL_STATE_VARIABLE_TYPES).optional(),
        initialValue: jsonValue.optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteState: {
    toolName: "deleteState",
    title: "Remove an unused state variable",
    description:
      "Delete a local user state. Referenced, implicit and variant-backed states are rejected with no changes.",
    inputSchema: z.object({ componentUuid: uuid, stateUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  updateStyleToken: {
    toolName: "updateStyleToken",
    title: "Update a design token or themed value",
    description:
      "Rename a local token or set its base/global-variant value. null removes a themed override; base value cannot be null. Read global variant UUIDs first.",
    inputSchema: z
      .object({
        tokenUuid: uuid,
        name: uuid.optional(),
        value: z.string().min(1).nullable().optional(),
        variantUuids: z.array(uuid).optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteStyleToken: {
    toolName: "deleteStyleToken",
    title: "Remove a local design token",
    description:
      "Delete a local token and inline its current value at all references, preserving styles. Imported and registered tokens cannot be deleted.",
    inputSchema: z.object({ tokenUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createVariantGroup: {
    toolName: "createVariantGroup",
    title: "Create component variants",
    description:
      "Create a local component variant group. Standalone creates an implicit boolean variant; singleChoice and multiChoice accept createVariant options. Read the returned variant contract.",
    inputSchema: z
      .object({
        componentUuid: uuid,
        name: uuid,
        optionsType: z.enum(["standalone", "singleChoice", "multiChoice"]),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  createVariant: {
    toolName: "createVariant",
    title: "Add a component variant option",
    description:
      "Add an option to an existing single/multi-choice component variant group. Use changeElement variantUuids for its styling and props.",
    inputSchema: z
      .object({ componentUuid: uuid, groupUuid: uuid, name: uuid })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  createGlobalVariantGroup: {
    toolName: "createGlobalVariantGroup",
    title: "Create a project theme group",
    description:
      "Create a global variant group for project-wide themes. Returns its group UUID for createGlobalVariant.",
    inputSchema: z.object({ name: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createGlobalVariant: {
    toolName: "createGlobalVariant",
    title: "Create a project theme option",
    description:
      "Add a global variant to a local user theme group. Apply themed values with updateStyleToken and element overrides with changeElement.",
    inputSchema: z.object({ groupUuid: uuid, name: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  createBreakpoint: {
    toolName: "createBreakpoint",
    title: "Create a responsive breakpoint",
    description:
      "Create a named min/max-width screen variant and its Studio artboards. At least one bound is required. Read the returned screen variant UUID before editing responsive overrides.",
    inputSchema: z
      .object({
        name: uuid,
        minWidth: z.number().int().min(0).max(10000).optional(),
        maxWidth: z.number().int().min(1).max(10000).optional(),
      })
      .strict(),
    outputSchema: mutationReceiptSchema,
  },
  deleteComponent: {
    toolName: "deleteComponent",
    title: "Delete an unused local page/component",
    description:
      "Remove a local page/reusable component with Studio reference checks. Referenced components, sub-components and the default wrapper are protected. Deletion is undoable.",
    inputSchema: z.object({ componentUuid: uuid }).strict(),
    outputSchema: mutationReceiptSchema,
  },
  preview: {
    toolName: "preview",
    title: "Control native Preview",
    description:
      "Open the authenticated in-app Preview or return to the original editor canvas, artboard, zoom and pan without saving or changing the design. close is idempotent and waits for the restored editor canvas, without requiring a working Preview iframe. open optionally selects a local Page (Pages only, not ordinary components; use get_screenshot to inspect component rendering) and a Custom CSS viewport (width and height together); this does not add device columns. back/forward traverse only the Preview page history and do nothing at its boundaries; refresh remounts only the runtime iframe. Returns route/viewport state and canGoBack/canGoForward, not rendering or behavior approval. Desktop runtime interactions use the top-level preview tool. The reference browser cannot substitute for native Preview.",
    inputSchema: z.object({
      action: z.enum(["open", "close", "back", "forward", "refresh"]),
      componentUuid: uuid.optional().describe("Page component UUID to open in Preview (local Pages only)"),
      width: z.number().int().min(240).max(7680).optional(),
      height: z.number().int().min(240).max(7680).optional(),
    }).strict(),
    outputSchema: z.object({
      mode: z.enum(["edit", "preview"]),
      componentUuid: uuid.nullable(),
      path: z.string().nullable(),
      width: z.number().nullable(),
      height: z.number().nullable(),
      canGoBack: z.boolean(),
      canGoForward: z.boolean(),
    }),
  },
  getEditorContext: {
    toolName: "getEditorContext",
    title: "Read the current editing context",
    description:
      "Read the focused artboard, selected elements and editing path, including shared/repeated templates and selected slots. previewContext identifies the active preview page and viewport separately from the retained editing context. Does not change selection or the design.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      projectName: z.string(),
      publishedTemplateVersion: z.string().optional(),
      projectSummary: z.object({
        artboards: z.number().int().nonnegative(),
        canvases: z.number().int().nonnegative(),
        images: z.number().int().nonnegative(),
        libraries: z.number().int().nonnegative(),
        pages: z.number().int().nonnegative(),
        components: z.number().int().nonnegative(),
      }),
      saveStatus: z.enum(["saved", "pending", "saving", "error", "blocked", "unlogged"]),
      desktopDraftStatus: z.object({
        state: z.enum(["pending", "saving", "local", "synced", "error", "conflict"]),
        savedAt: z.number().optional(),
        error: z.string().optional(),
        pendingDrafts: z.number(),
      }).nullable().optional(),
      pageOverview: z.boolean(),
      canvasName: z.string().nullable(),
      projectId: uuid,
      branchId: uuid.nullable(),
      sessionId: uuid,
      revision: z.number().int().nonnegative().optional(),
      componentName: z.string().nullable().optional(),
      changeCounter: z.number().int().nonnegative(),
      browserImportCanvasName: z.string(),
      componentUuid: uuid.nullable(),
      frameUuid: uuid.nullable(),
      selectedElementUuids: z.array(uuid),
      instanceIndex: z.number().int().nullable(),
      mode: z.enum(["edit", "preview"]),
      canEdit: z.boolean(),
      previewKind: z.enum(["in-app", "external", "interactive"]).nullable(),
      editorView: z
        .object({
          arenaId: uuid,
          arenaType: z.enum(["custom", "page", "component"]),
          frameUuid: uuid.nullable(),
          scale: z.number().positive().finite(),
          scroll: z.object({ x: z.number().finite(), y: z.number().finite() }),
          canvasPadding: z.object({ x: z.number().finite(), y: z.number().finite() }),
        })
        .nullable(),
      selectedSlot: z
        .object({ elementUuid: uuid, slotName: z.string() })
        .nullable(),
      previewContext: z
        .object({
          componentUuid: uuid.nullable(),
          componentName: z.string().nullable(),
          path: z.string().nullable(),
          width: z.number(),
          height: z.number(),
          canGoBack: z.boolean().optional(),
          canGoForward: z.boolean().optional(),
        })
        .nullable(),
      path: z.array(
        z.object({
          elementUuid: uuid,
          label: z.string(),
          repeated: z.boolean(),
          slotName: z.string().nullable(),
          scope: z.enum([
            "element",
            "slot",
            "shared-template",
            "component-instance",
          ]),
        }),
      ),
    }),
  },
  restoreEditorView: {
    toolName: "restoreEditorView",
    title: "Restore a local editor view",
    description:
      "Restore the arena, focused artboard, zoom and pan from get_editor_view.view. Does not change project or business props. Missing arenas or frames are rejected.",
    inputSchema: z
      .object({
        arenaId: uuid,
        arenaType: z.enum(["custom", "page", "component"]),
        frameUuid: uuid.nullable(),
        scale: z.number().positive().finite(),
        scroll: z.object({ x: z.number().finite(), y: z.number().finite() }),
        canvasPadding: z.object({ x: z.number().finite(), y: z.number().finite() }),
      })
      .strict(),
    outputSchema: z.object({ restored: z.boolean() }),
  },
  selectElement: {
    toolName: "selectElement",
    title: "Select a rendered element",
    description:
      "Select an element in the current canvas and automatically reveal it by minimally scrolling nested content containers after rendering, without changing the design or Studio pan/zoom. Selection still succeeds if the target has no layout box or clipping prevents visibility. componentUuid must be the component defining elementUuid (nested elements belong to their defining component, not the host page). Prefer the Page's frameUuid in its target group from read collection:canvases. If the frame needs focus, use navigateCanvas with canvasName and frameUuid. instanceIndex selects a repeated instance. Requires edit mode.",
    inputSchema: z
      .object({
        ...element,
        frameUuid: uuid.optional(),
        instanceIndex: z.number().int().min(0).default(0),
      })
      .strict(),
    outputSchema: z.object({
      ...element,
      frameUuid: uuid,
      instanceIndex: z.number().int().min(0),
      visibility: canvasVisibility,
      guidance: z.string(),
    }),
  },
  openPageOverview: {
    toolName: "openPageOverview",
    title: "Open the project page overview",
    description: "Open the project directory's gallery of visible pages.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ view: z.literal("overview") }),
  },
  navigate: {
    toolName: "navigate",
    title: "Locate a Page or component on the canvas",
    description:
      'Use this to open or interact with a local Page on the canvas. Discover its UUID with read collection:components. A Page opens on an existing group artboard when available, otherwise on its dedicated canvas. Use the returned frameUuid for interactive snapshots and inputs after enabling setInteractiveMode. Pass view:"dedicated" only when the user explicitly asks for a standalone Page canvas. Local component definitions open their dedicated canvas. If multiple shared artboards are equally suitable, choose from the reported candidates with navigateCanvas. Model reads and writes target UUIDs directly.',
    inputSchema: z.object({ componentUuid: uuid, view: z.literal("dedicated").optional() }).strict(),
    outputSchema: z.object({ componentUuid: uuid, rootElementUuid: uuid, canvasName: uuid.optional(), frameUuid: uuid.optional() }),
  },
  beginCanvasInspection: {
    toolName: "beginCanvasInspection",
    title: "Prepare a background canvas read",
    description:
      "Pin a rendered component or exact frame for a desktop inspection without changing the visible arena, selection or viewport. forExport temporarily suppresses editing-only content reveals. Use the returned inspectionId to find the marked canvas DOM. Always call endCanvasInspection, including after failures; the lease expires after two minutes.",
    inputSchema: z
      .object({
        componentUuid: uuid.optional(),
        frameUuid: uuid.optional(),
        forExport: z.boolean().optional(),
      })
      .strict(),
    outputSchema: z.object({
      inspectionId: uuid,
      componentUuid: uuid,
      frameUuid: uuid,
    }),
  },
  endCanvasInspection: {
    toolName: "endCanvasInspection",
    title: "Release a background canvas read",
    description:
      "Release the background canvas pinned by beginCanvasInspection. Leaves the user's editor context unchanged.",
    inputSchema: z.object({ inspectionId: uuid }).strict(),
    outputSchema: z.object({ released: z.boolean() }),
  },
  scrollElementIntoView: {
    toolName: "scrollElementIntoView",
    title: "Scroll a rendered element into view",
    description:
      "Reveal an element in the current canvas by minimally scrolling its nested content containers. Prefer the Page's frameUuid in its target group from read collection:canvases. If the frame needs focus, use navigateCanvas with canvasName and frameUuid and wait for rendering. Scrolling preserves selection, editor mode, Studio pan/zoom and design properties. instanceIndex selects a repeated rendered instance (zero-based). The result includes visibilityBefore and visibility diagnoses, including partial clipping. scroll-clipped means use nested scrolling, not interaction; layout-clipped requires inspecting clipping/sizing; outside-viewport requires locating the artboard. hidden is observed CSS/hidden-attribute suppression, not proof of a business state: read its owner state/style before enabling setInteractiveMode and operating its real trigger. no-layout/not-rendered does not prove hidden state or absence from the model. Missing/unrendered instances fail with recovery guidance. Bounds are in artboard CSS pixels. Use a workspace screenshot to inspect the resulting editor position.",
    inputSchema: z
      .object({
        ...element,
        frameUuid: uuid.optional(),
        instanceIndex: z.number().int().min(0).default(0),
      })
      .strict(),
    outputSchema: z.object({
      ...element,
      frameUuid: uuid,
      instanceIndex: z.number().int().min(0),
      visible: z.boolean(),
      visibilityBefore: canvasVisibility,
      visibility: canvasVisibility,
      guidance: z.string(),
      bounds: z.object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      }),
    }),
  },
  setInteractiveMode: {
    toolName: "setInteractiveMode",
    title: "Enable or disable canvas interaction",
    description:
      "Set the current canvas's interactive mode explicitly; repeated calls are idempotent. Targeted local model reads/edits already temporarily reveal supported content and locate it within the current canvas without selecting nodes, navigating to a dedicated Page/component canvas or switching the property panel. Use interaction while continuing AI model edits or demonstrating real state transitions: locate its artboard/trigger, enable interaction, then use top-level preview snapshot/click on the focused artboard. Model reads, writes, selection, undo and save remain in interactive mode. Targeted operations keep automatic positioning and scrolling. Explicit selection can temporarily reveal supported Tabs and overlays without rewriting saved business props or firing business callbacks. This changes only the canvas session, not saved props, defaults, undo history or the editor viewport. It does not open native Preview. Registered canvas session state retains supported display values across mode changes without saving them. Native/external Preview must be closed first.",
    inputSchema: z.object({ enabled: z.boolean() }).strict(),
    outputSchema: z.object({ previous: z.boolean(), current: z.boolean() }),
  },
  setCanvasPageHeight: {
    toolName: "setCanvasPageHeight",
    title: "Show page artboards at viewport or full content height",
    description:
      "Canvas view only; never changes the design, saved props, Preview or exports. Use after get_screenshot and get_screenshot fullContent:true are still incomplete (for example virtualized or bounded tables): mode full lets page artboards grow to their content and lets components that support it (AppShell, Table) render content from internal vertical scroll viewports in the page flow. Then capture again and restore with the returned previous mode. The change is session-only and does not overwrite the user's saved view preference. Returns after page artboard heights settle; settled=false means a component kept resizing.",
    inputSchema: z.object({ mode: z.enum(["viewport", "full"]) }).strict(),
    outputSchema: z.object({
      previous: z.enum(["viewport", "full"]),
      current: z.enum(["viewport", "full"]),
      settled: z.boolean(),
      frames: z.array(z.object({ frameUuid: uuid, height: z.number() })),
    }),
  },
  validate: {
    toolName: "validate",
    title: "Validate prototype structure",
    description:
      "Check model invariants and return errors, structural warnings and checked component counts. Does not enforce a component-library preference or verify business behavior/visual quality; verify Preview at required devices and viewport sizes.",
    inputSchema: z
      .object({ componentUuids: z.array(uuid).optional() })
      .strict(),
    outputSchema: z.object({
      check: z.literal("model"),
      notChecked: z.array(z.string()),
      valid: z.boolean(),
      errors: z.array(z.string()),
      warnings: z.array(z.string()),
      pages: z.number(),
      components: z.number(),
    }),
  },
  save: {
    toolName: "save",
    title: "Save prototype",
    description:
      "Validate invariants, save the current project revision, and confirm no changes remain unsaved. Returns the persisted revision. Does not publish or deploy the prototype.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      projectId: uuid,
      revision: z.number(),
      saved: z.literal(true),
    }),
  },
  undo: {
    toolName: "undo",
    title: "Undo the last editor change",
    description:
      "Undo one editor transaction. Read the changed page and save afterwards if the result is desired.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ undone: z.boolean() }),
  },
};

export const prototypeMutationSchema = z.discriminatedUnion("name", [
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteCanvas"),
      input: EDIT_TOOL_META.deleteCanvas.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("renameComponent"),
      input: EDIT_TOOL_META.renameComponent.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("removeArtboard"),
      input: EDIT_TOOL_META.removeArtboard.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updatePageSettings"),
      input: EDIT_TOOL_META.updatePageSettings.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("duplicateComponent"),
      input: EDIT_TOOL_META.duplicateComponent.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("replacePageLinks"),
      input: EDIT_TOOL_META.replacePageLinks.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateCanvas"),
      input: EDIT_TOOL_META.updateCanvas.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("reorderArtboards"),
      input: EDIT_TOOL_META.reorderArtboards.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateArtboard"),
      input: EDIT_TOOL_META.updateArtboard.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("setPageViewport"),
      input: EDIT_TOOL_META.setPageViewport.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteBreakpoint"),
      input: EDIT_TOOL_META.deleteBreakpoint.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createCanvas"),
      input: EDIT_TOOL_META.createCanvas.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createArtboard"),
      input: EDIT_TOOL_META.createArtboard.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateVector"),
      input: EDIT_TOOL_META.updateVector.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createComponent"),
      input: EDIT_TOOL_META.createComponent.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("insertHtml"),
      input: EDIT_TOOL_META.insertHtml.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("changeElement"),
      input: EDIT_TOOL_META.changeElement.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteElement"),
      input: EDIT_TOOL_META.deleteElement.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createConnector"),
      input: z.object({
        canvasName: uuid,
        sourceFrameUuid: uuid,
        sourceElementUuid: uuid.optional(),
        targetFrameUuid: uuid,
        label: z.string().optional(),
      }).strict(),
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateConnector"),
      input: z.object({
        canvasName: uuid,
        connectorId: uuid,
        label: z.string().optional(),
        targetFrameUuid: uuid.optional(),
        sourceElementUuid: uuid.nullable().optional(),
      }).strict(),
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteConnector"),
      input: z.object({
        canvasName: uuid,
        connectorId: uuid,
      }).strict(),
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createState"),
      input: EDIT_TOOL_META.createState.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createInteraction"),
      input: EDIT_TOOL_META.createInteraction.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createStyleToken"),
      input: EDIT_TOOL_META.createStyleToken.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateInteraction"),
      input: EDIT_TOOL_META.updateInteraction.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteInteraction"),
      input: EDIT_TOOL_META.deleteInteraction.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("copyElement"),
      input: EDIT_TOOL_META.copyElement.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("moveElement"),
      input: EDIT_TOOL_META.moveElement.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateState"),
      input: EDIT_TOOL_META.updateState.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteState"),
      input: EDIT_TOOL_META.deleteState.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("updateStyleToken"),
      input: EDIT_TOOL_META.updateStyleToken.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteStyleToken"),
      input: EDIT_TOOL_META.deleteStyleToken.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createVariantGroup"),
      input: EDIT_TOOL_META.createVariantGroup.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createVariant"),
      input: EDIT_TOOL_META.createVariant.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createGlobalVariantGroup"),
      input: EDIT_TOOL_META.createGlobalVariantGroup.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createGlobalVariant"),
      input: EDIT_TOOL_META.createGlobalVariant.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("createBreakpoint"),
      input: EDIT_TOOL_META.createBreakpoint.inputSchema,
    })
    .strict(),
  z
    .object({
      as: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
      name: z.literal("deleteComponent"),
      input: EDIT_TOOL_META.deleteComponent.inputSchema,
    })
    .strict(),
]);
export type PrototypeMutation = z.infer<typeof prototypeMutationSchema>;
function reviewed<T extends { inputSchema: z.AnyZodObject; outputSchema: z.AnyZodObject; description: string }>(tool: T) {
  const { inputSchema, outputSchema, ...metadata } = tool;
  return { ...metadata, description: tool.description + " Supply reviewContext with one purpose for this call and customOnly:true only when the user explicitly requires implementing this functionality without existing registered components; otherwise pass false. The editor derives affected regions; candidates are advisory and custom UI remains allowed.",
    inputSchema: inputSchema.extend({ reviewContext: componentReviewContextSchema }) as z.ZodObject<T["inputSchema"]["shape"] & { reviewContext: typeof componentReviewContextSchema }>,
    outputSchema: outputSchema.extend({ componentReview: componentReviewResultSchema.optional() }) as z.ZodObject<T["outputSchema"]["shape"] & { componentReview: z.ZodOptional<typeof componentReviewResultSchema> }> };
}

export const PROTOTYPE_TOOL_META = {
  ...EDIT_TOOL_META,
  ...COMMENT_TOOL_META,
  reviewComponentReuse: {
    toolName: "reviewComponentReuse",
    title: "Review component reuse",
    description: "Review existing regions against current component contracts without changing or saving the design. Use the retry call from an indexing or failed componentReview result after its delay. Retries runtime initialization and pending indexing; completed advisories remain deduplicated. Never replay a successful design mutation to obtain recommendations.",
    inputSchema: z.object({ targets: z.array(z.object(element).strict()).min(1).max(5), reviewContext: componentReviewContextSchema }).strict(),
    outputSchema: componentReviewResultSchema,
  },
  deleteCanvas: reviewed(EDIT_TOOL_META.deleteCanvas),
  renameComponent: reviewed(EDIT_TOOL_META.renameComponent),
  removeArtboard: reviewed(EDIT_TOOL_META.removeArtboard),
  updatePageSettings: reviewed(EDIT_TOOL_META.updatePageSettings),
  duplicateComponent: reviewed(EDIT_TOOL_META.duplicateComponent),
  replacePageLinks: reviewed(EDIT_TOOL_META.replacePageLinks),
  updateCanvas: reviewed(EDIT_TOOL_META.updateCanvas),
  reorderArtboards: reviewed(EDIT_TOOL_META.reorderArtboards),
  updateArtboard: reviewed(EDIT_TOOL_META.updateArtboard),
  setPageViewport: reviewed(EDIT_TOOL_META.setPageViewport),
  deleteBreakpoint: reviewed(EDIT_TOOL_META.deleteBreakpoint),
  createCanvas: reviewed(EDIT_TOOL_META.createCanvas),
  createArtboard: reviewed(EDIT_TOOL_META.createArtboard),
  updateVector: reviewed(EDIT_TOOL_META.updateVector),
  createComponent: reviewed(EDIT_TOOL_META.createComponent),
  insertHtml: reviewed(EDIT_TOOL_META.insertHtml),
  changeElement: reviewed(EDIT_TOOL_META.changeElement),
  deleteElement: reviewed(EDIT_TOOL_META.deleteElement),
  createState: reviewed(EDIT_TOOL_META.createState),
  createInteraction: reviewed(EDIT_TOOL_META.createInteraction),
  createStyleToken: reviewed(EDIT_TOOL_META.createStyleToken),
  updateInteraction: reviewed(EDIT_TOOL_META.updateInteraction),
  deleteInteraction: reviewed(EDIT_TOOL_META.deleteInteraction),
  copyElement: reviewed(EDIT_TOOL_META.copyElement),
  moveElement: reviewed(EDIT_TOOL_META.moveElement),
  updateState: reviewed(EDIT_TOOL_META.updateState),
  deleteState: reviewed(EDIT_TOOL_META.deleteState),
  updateStyleToken: reviewed(EDIT_TOOL_META.updateStyleToken),
  deleteStyleToken: reviewed(EDIT_TOOL_META.deleteStyleToken),
  createVariantGroup: reviewed(EDIT_TOOL_META.createVariantGroup),
  createVariant: reviewed(EDIT_TOOL_META.createVariant),
  createGlobalVariantGroup: reviewed(EDIT_TOOL_META.createGlobalVariantGroup),
  createGlobalVariant: reviewed(EDIT_TOOL_META.createGlobalVariant),
  createBreakpoint: reviewed(EDIT_TOOL_META.createBreakpoint),
  deleteComponent: reviewed(EDIT_TOOL_META.deleteComponent),
  installLibrary: reviewed(EDIT_TOOL_META.installLibrary),
  upgradeLibrary: reviewed(EDIT_TOOL_META.upgradeLibrary),
  importWebPage: reviewed(EDIT_TOOL_META.importWebPage),

  executeLocalEdit: {
    toolName: "executeLocalEdit",
    title: "Execute a canvas AI operation",
    description:
      "Execute an existing Studio tool in the bound page or mixed canvas. Selection is context; reject edits outside that page/canvas, stale designs and imported component mutations. New-page generation targets the created page.",
    inputSchema: z
      .object({
        binding: localEditBindingSchema,
        execution: z
          .object({
            operationId: z.string().min(1),
            fence: z.number().int().positive(),
          })
          .strict()
          .optional(),
        name: z.enum([
          ...localEditToolNames,
          "createComponent",
          "validate",
          "save",
          "undo",
        ]),
        input: z.record(z.unknown()),
      })
      .strict(),
    outputSchema: z.object({
      result: z.string(),
      binding: localEditBindingSchema,
      changed: z.boolean(),
      before: z.string().optional(),
      after: z.string().optional(),
    }),
  },
  executeBatch: {
    toolName: "executeBatch",
    title: "Apply one atomic edit transaction",
    description:
      "Apply 1–30 native mutations as one undoable transaction. Any failure rolls back every edit. Supply one outer reviewContext with a purpose describing the entire batch and customOnly:true only when the user explicitly requires implementing all affected functionality without existing registered components; otherwise pass false. The editor derives affected regions from actual operations and receipts. Do not repeat reviewContext inside operation inputs. Name an operation with as; later UUID fields can use $name (first created ID), $name.root (component root), or $name.1 (second created ID). References are call-local and backward-only. Returns compact identities and advisory diagnostics, never implicit full models. Custom UI remains allowed. Read explicitly for verification. Save separately. The visible editor requests background presentation of one target from the final operation after the atomic batch. It never waits for rendering or visibility; presentation with reason:pending and visible:null is advisory and must not block subsequent calls or cause mutation replay.",
    inputSchema: z
      .object({ operations: z.array(prototypeMutationSchema).min(1).max(30), reviewContext: componentReviewContextSchema })
      .strict(),
    outputSchema: z.object({ operations: z.array(mutationReceiptSchema), presentation: toolPresentationSchema.optional(), componentReview: componentReviewResultSchema.optional() }),
  },
};
