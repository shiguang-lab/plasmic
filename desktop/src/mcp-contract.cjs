const { prototypeTools } = require("./prototype-mcp.cjs");

const COMMENT_METHODS = ["readComments", "addComment", "replyToComment", "editComment", "deleteComment", "deleteCommentThread", "setCommentThreadResolved"];
const EDITOR_METHODS = [
  ...COMMENT_METHODS,
  "identify",
  "read",
  "listLibraries",
  "getLibrary",
  "searchLibraryComponents",
  "reviewComponentReuse",
  "upgradeLibrary",
  "installLibrary",
  "queryElements",
  "readVector",
  "createCanvas",
  "deleteCanvas",
  "updateCanvas",
  "renameComponent",
  "removeArtboard",
  "updatePageSettings",
  "duplicateComponent",
  "replacePageLinks",
  "readPageReferences",
  "readCanvasFlow",
  "reorderArtboards",
  "createConnector",
  "updateConnector",
  "deleteConnector",
  "updateArtboard",
  "setPageViewport",
  "deleteBreakpoint",
  "createArtboard",
  "findEmptySpace",
  "navigateCanvas",
  "updateVector",
  "createComponent",
  "insertHtml",
  "importWebPage",
  "changeElement",
  "deleteElement",
  "createState",
  "createInteraction",
  "updateInteraction",
  "deleteInteraction",
  "createStyleToken",
  "copyElement",
  "moveElement",
  "updateState",
  "deleteState",
  "updateStyleToken",
  "deleteStyleToken",
  "createVariantGroup",
  "createVariant",
  "createGlobalVariantGroup",
  "createGlobalVariant",
  "createBreakpoint",
  "deleteComponent",
  "executeBatch",
  "getEditorContext",
  "preview",
  "restoreEditorView",
  "selectElement",
  "openPageOverview",
  "navigate",
  "beginCanvasInspection",
  "endCanvasInspection",
  "scrollElementIntoView",
  "setCanvasPageHeight",
  "setInteractiveMode",
  "validate",
  "save",
  "undo",
];
const object = (properties) => ({
  type: "object",
  properties,
  additionalProperties: false,
});
const resourceId = { type: "string", pattern: "^[A-Za-z0-9_-]+$" };
const resourceName = { type: "string", pattern: "\\S" };
const tools = [
  {
    name: "report_task",
    description: "Report the actual current task and execution stage to Desktop Dynamic Island. Requires the current ready project. Start with running and a stable taskId, then monotonically increase sequence for stage/result updates. Status blocked requires a real blocker; completed/failed ends the task. Supply stageIndex and stageCount together only for an explicit, known plan, never inferred from tool calls. This is ephemeral UI metadata: it neither edits nor saves designs. Native MCP read/write/Preview activity is displayed automatically even without task reports.",
    inputSchema: { ...object({
      taskId: { type: "string", minLength: 1, maxLength: 240 },
      projectId: resourceId,
      sequence: { type: "integer", minimum: 0 },
      title: { type: "string", minLength: 1, maxLength: 240 },
      stage: { type: "string", maxLength: 240 },
      status: { enum: ["running", "blocked", "completed", "failed"] },
      stageIndex: { type: "integer", minimum: 1 },
      stageCount: { type: "integer", minimum: 1 },
      error: { type: "string", maxLength: 1600 },
    }), required: ["taskId", "projectId", "sequence", "title", "status"],
      dependencies: { stageIndex: ["stageCount"], stageCount: ["stageIndex"] } },
  },
  {
    name: "read_result",
    description: "Read a retained MCP result without rerunning its operation. Use resultId from ResultReference; path is an array of object keys/array indices. Returns entries with value or reference; append the entry key to path to inspect a reference. Follow nextOffset for every page. Strings use UTF-16 offsets and text chunks (limit up to 16000); collections return at most 50 entries. Retains up to 16 snapshots / 64 MiB in this connection. Omitted data is not empty; never repeat a successful mutation to obtain its result.",
    inputSchema: { ...object({
      resultId: { type: "string", minLength: 1 },
      path: { type: "array", items: { anyOf: [{ type: "string", maxLength: 1024 }, { type: "integer", minimum: 0 }] } },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 16000 },
    }), required: ["resultId"] },
  },
  {
    name: "cancel_operation",
    description: "Request cancellation of a queued or running screenshot, layout inspection, or design export from this MCP connection. Use the id in get_app_state.operations; the original call reports its outcome.",
    inputSchema: { ...object({ operationId: { type: "string", minLength: 1 } }), required: ["operationId"] },
  },
  {
    name: "get_app_state",
    description:
      "Read readiness, current project/session/model identity, selection and active operations. context reports surface, mode, previewKind, project/session, canvas identity and effective canEdit; ready is editor-model availability, not iframe rendering approval. view:tools lists callable native editor operations; toolNames selects only those contracts for execute (for example readComments and addComment for Studio comment workflows). Top-level MCP tools (including this tool, get_screenshot, snapshot_layout and execute_batch) already have contracts in tools/list; never request them in toolNames. executeBatch points to execute_batch; read constituent contracts. schemaView:full adds complete output schemas and native batch inputs. Context mismatches include required/actual and explicit recovery calls. Model reads and writes preserve canvas interaction; targeted operations locate and scroll rendered content in both canvas modes without selecting nodes or switching the property panel. Interactive canvas canEdit reflects effective model edit permission. Native/external Preview requires explicit closure; tools never switch projects implicitly. Reuse contracts only within the same buildId/session. Build provenance, image-service status and editor viewport have separate read tools.",
    inputSchema: object({
      view: { type: "string", enum: ["status", "tools"] },
      toolNames: {
        type: "array",
        description: "Native editor operation names from availableEditorTools, not top-level MCP tool names. Omit for readiness; use view:tools for discovery.",
        items: { type: "string", enum: EDITOR_METHODS },
        uniqueItems: true,
      },
      schemaView: { type: "string", enum: ["input", "full"], default: "input" },
    }),
  },
  {
    name: "get_build_info",
    description: "Read the Desktop version, buildId and complete build provenance for diagnostics and verification evidence. Does not open or save a design. Ordinary status/contracts use only buildId.",
    inputSchema: object({}),
  },
  {
    name: "get_image_service_status",
    description: "Read whether the image generation/edit service is configured and its model name. Does not return credentials or generate images.",
    inputSchema: object({}),
  },
  {
    name: "get_editor_view",
    description: "Read project/branch/session identity and the current editor viewport snapshot in view (arena, frame, zoom and pan). Pass view to execute restoreEditorView after checking the project. view is null without an active arena. Does not change design or UI state.",
    inputSchema: object({}),
  },
  {
    name: "get_org",
    description:
      "Resolve an accessible organization by orgId. Returns team id/name only for project selection. Requires login; does not navigate or save.",
    inputSchema: { ...object({ orgId: resourceId }), required: ["orgId"] },
  },
  {
    name: "list_orgs",
    description:
      "List accessible organization identities (teams: id/name). Optional query filters names by case-insensitive substring. Does not navigate or save.",
    inputSchema: object({ query: resourceName }),
  },
  {
    name: "create_org",
    description:
      "Create a NAS organization with the signed-in desktop account. Returns team from the platform Team model. The platform also creates its default workspace. Does not navigate; use open_org to open it.",
    inputSchema: { ...object({ name: resourceName }), required: ["name"] },
  },
  {
    name: "open_org",
    description:
      "Open the organization dashboard at /orgs/:orgId after checking access. Saves the current editable design before leaving it. Requires desktop login; returns opened, orgId and url.",
    inputSchema: { ...object({ orgId: resourceId }), required: ["orgId"] },
  },
  {
    name: "create_workspace",
    description:
      "Create a NAS workspace in orgId with a name and optional description. Requires desktop login and organization permission. Returns workspace; plan restrictions are errors. Does not navigate; use open_workspace to open it.",
    inputSchema: {
      ...object({
        orgId: resourceId,
        name: resourceName,
        description: { type: "string" },
      }),
      required: ["orgId", "name"],
    },
  },
  {
    name: "list_workspaces",
    description:
      "List accessible workspace id/name and parent team id/name, optionally within orgId. Does not return permissions, members or billing/configuration. Does not navigate or save.",
    inputSchema: object({ orgId: resourceId }),
  },
  {
    name: "get_workspace",
    description:
      "Resolve an accessible workspace by workspaceId. Returns workspace id/name and parent team id/name only. Requires login; does not navigate or save.",
    inputSchema: { ...object({ workspaceId: resourceId }), required: ["workspaceId"] },
  },
  {
    name: "open_workspace",
    description:
      "Open the workspace dashboard at /workspaces/:workspaceId after checking access. Saves the current editable design before leaving it. Requires desktop login; returns opened, workspaceId and url.",
    inputSchema: {
      ...object({ workspaceId: resourceId }),
      required: ["workspaceId"],
    },
  },
  {
    name: "create_project",
    description:
      "Create an empty private project with a name and optional workspaceId (omitting it uses the personal workspace). Returns project identity and parent IDs. Requires login and platform edit access. Does not navigate or save the active design; use open_design with project.id.",
    inputSchema: {
      ...object({ name: resourceName, workspaceId: resourceId }),
      required: ["name"],
    },
  },
  {
    name: "list_projects",
    description:
      "List accessible project identities and parent workspace/team IDs and names, optionally within workspaceId. Does not return permissions, credentials or platform configuration. Does not navigate or save.",
    inputSchema: object({ workspaceId: resourceId }),
  },
  {
    name: "get_project",
    description:
      "Resolve an accessible project by projectId. Returns project identity and parent workspace/team IDs and names only. Does not read design content, navigate or save.",
    inputSchema: { ...object({ projectId: resourceId }), required: ["projectId"] },
  },
  {
    name: "rename_project",
    description:
      "Rename a project using the platform's existing permissions. Returns updated project identity. If this project is open, saves it before renaming and reloads the editor after success; a failed save blocks the rename. Other projects do not navigate or save the active design.",
    inputSchema: { ...object({ projectId: resourceId, name: resourceName }), required: ["projectId", "name"] },
  },
  {
    name: "move_project",
    description:
      "Move a project to an explicit destination workspaceId, including the personal workspace's actual ID. The platform checks source/destination permissions, transfer restrictions and plan limits. Returns updated project identity; plan restrictions are errors. If this project is open, saves it before moving and reloads the editor after success; a failed save blocks the move. Other projects do not navigate or save the active design.",
    inputSchema: { ...object({ projectId: resourceId, workspaceId: resourceId }), required: ["projectId", "workspaceId"] },
  },
  {
    name: "clone_project",
    description:
      "Copy a project's saved main branch into a new project, with optional name and destination workspaceId (omitting it uses the personal workspace). Returns the new project identity. Saves the source first if it is open and editable; a failed save blocks copying. Does not open the copy or change the active editor. Requires platform read access to the source and create access at the destination.",
    inputSchema: { ...object({ projectId: resourceId, name: resourceName, workspaceId: resourceId }), required: ["projectId"] },
  },
  {
    name: "list_templates",
    description:
      "List published Template Center templates with their templateId, name, description, kind, device, category, published version and libraries. Filter optionally by query, kind, device or category. Prefer search_templates for Page/Section-level semantic search and read_template for zero-switch inspection. Does not open, navigate or save.",
    inputSchema: object({
      query: { ...resourceName, maxLength: 200 },
      kind: { type: "string", enum: ["page", "section"] },
      device: { type: "string", enum: ["mobile", "desktop", "responsive"] },
      category: { ...resourceName, maxLength: 80 },
    }),
  },
  {
    name: "search_templates",
    description:
      "Search published Template Center Pages and Sections by semantic intent and keywords (hybrid vector + lexical search) across desktop, mobile and responsive templates. Filter by device, kind, category or libraries. Returns ranked Page/Section matches with templateId, componentUuid, frameSize, usedComponents and descriptions without opening, navigating or saving. Follow with read_template to inspect matched Pages/Sections before composing.",
    inputSchema: object({
      query: { ...resourceName, maxLength: 200 },
      kind: { type: "string", enum: ["page", "section"] },
      device: { type: "string", enum: ["mobile", "desktop", "responsive"] },
      category: { ...resourceName, maxLength: 80 },
      libraries: { type: "array", items: { ...resourceName, maxLength: 120 }, maxItems: 20 },
      limit: { type: "integer", minimum: 1, maximum: 30 },
    }),
  },
  {
    name: "read_template",
    description:
      "Read a published Template Center template's Page/Section directory or full models (baseVariantTplTree, pageMeta, frameSize, usedComponents, props, states, interactions, libraries) directly from the server without opening, navigating or saving the active Studio project. Omit componentUuids and names to list all Pages and Sections inside the template; pass componentUuids or names to read full composition models.",
    inputSchema: {
      ...object({
        templateId: resourceId,
        componentUuids: { type: "array", items: { ...resourceName, maxLength: 120 }, minItems: 1, maxItems: 10 },
        names: { type: "array", items: { ...resourceName, maxLength: 120 }, minItems: 1, maxItems: 10 },
      }),
      required: ["templateId"],
    },
  },
  {
    name: "open_template",
    description: "Open the latest published version of a Template Center template in its read-only Studio canvas when visual pixel screenshots or Studio preview inspection are needed. Prefer read_template for model inspection without switching canvases. Saves the current editable project before navigation. Returns the loaded template ID, name and version.",
    inputSchema: { ...object({ templateId: resourceId }), required: ["templateId"] },
  },
  {
    name: "open_design",
    description:
      "Open a NAS project. Supply componentUuid only when explicitly opening that Page/component's dedicated canvas. Saves the current editable design before switching projects. Requires desktop login.",
    inputSchema: {
      ...object({
        projectId: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
        componentUuid: { type: "string", minLength: 1, description: "Open the dedicated canvas of this Page/component after opening the project." },
        reopen: { type: "boolean", description: "Save and reopen this project in a new editor session, including when it is already active." },
      }),
      required: ["projectId"],
    },
  },
  {
    name: "execute",
    description:
      "Call only a native editor operation from availableEditorTools; never put top-level list_orgs, list_projects, create_project, open_design or preview here. Use an envelope {name, input}, where input holds that operation's own parameters. Studio comments: discover the needed operation contracts with get_app_state.toolNames. Use readComments for design review or codegen handoff in the active project/branch, then use the returned IDs for requested replies, edits, deletions or status changes. Comment writes use native permissions, await server persistence, and are outside design undo and execute_batch; no reviewContext or separate save. addComment may save all pending design edits first if the anchor or variant is unsaved. Component libraries: listLibraries lists/searches the catalog and installed versions; getLibrary reads latest publication/components and update availability; searchLibraryComponents finds providers before installation; installLibrary/upgradeLibrary use the returned projectId. Supports read, createComponent (page/component), insertHtml, changeElement (props/layout), deleteElement, state/interactions/tokens, navigate, scrollElementIntoView (reveal rendered content without changing the design), setCanvasPageHeight (session-only full page height view when screenshots stay incomplete; restore the returned previous mode), setInteractiveMode (enable canvas inputs while continuing AI model editing; model reads, writes and target selection remain interactive), validate, save and undo. Parameterless operations (save, undo, validate) take no parameters, so input may be omitted. Reading specific element properties with propNames requires view: 'properties'. Targeting elementUuid in changeElement/selectElement requires its defining componentUuid, not the host page. deleteCanvas and deleteElement return standard mutation receipts with created: [] and messages confirming deletion. Obtain exact input schemas from get_app_state. Read component props/slot contracts before editing. Native schemas describe complete values; MCP may return ResultReference for large results or SVG source, retrievable through read_result. Save explicitly after design changes. Read and edit the model directly by componentUuid and elementUuid as required, regardless of the active canvas. To open or interact with a named Page, find its UUID with read collection:components, then call navigate with componentUuid. It opens the Page in a shared canvas and returns frameUuid. Pass view:\"dedicated\" only when the user explicitly requests a standalone Page canvas. Use navigateCanvas for an exact canvasName and frameUuid. Targeted local model reads/edits temporarily reveal supported content and request background positioning/scrolling within the current canvas without selecting nodes or switching the property panel. Automatic presentation never navigates to a dedicated Page/component canvas; unavailable targets leave the canvas unchanged. MCP never waits for automatic presentation; presentation with reason:pending and visible:null is advisory, not a visibility verdict or a requirement to wait, recover or retry. Canvas interaction remains enabled during automatic presentation. Presentation failure or timeout cannot fail or roll back a successful model operation; do not replay a successful write merely to show it.",
    inputSchema: {
      ...object({
        name: { type: "string", enum: EDITOR_METHODS.filter((name) => !["preview", "executeBatch"].includes(name)) },
        input: { type: "object" },
      }),
      required: ["name"],
    },
  },
  {
    name: "get_screenshot",
    description:
      "Return a clean rendered artboard as a WebP preview (quality 85, long edge at most 2048; fullResolution requests original-size lossless WebP) without editor chrome or slot placeholders. For content review use fullContent:true to expand nested scroll regions in the isolated copy and capture a long image, defaulting to original-size lossless pixels. This covers rendered DOM only; unmounted virtualized items and unloaded content require Preview scrolling. If the image is still incomplete, call execute setCanvasPageHeight {mode:'full'}, capture again, then restore the returned previous mode. Keep a normal viewport capture for layout acceptance. For a Page, use a group frameUuid from read collection:canvases or its dedicated frameUuid from read collection:pageFrames. Use componentUuid for an unqualified component capture. Targeted captures render one artboard in the background, including during in-app Preview, and preserve the active canvas and selection. When both IDs are supplied, the frame must belong to the component. If background rendering times out in the editor, focus the target artboard with execute navigate or navigateCanvas, then retry with frameUuid and liveCanvas:true. This waits for that exact frame and preserves artboard options including fullContent and elementUuid. Use execute navigate only when the dedicated Page/component canvas is explicitly needed. artboardElementUuid selects the whole artboard containing that visible element; elementUuid crops a visible node (including repeated instances). Without a component/frame target captures the focused rendered artboard; ambiguous canvases require an explicit target. width resizes the selected static rendering. Use mode workspace for the current editor view; rect applies only to workspace and componentUuid/frameUuid are not accepted. Not an interactive preview.",
    inputSchema: object({
      fullContent: { type: "boolean", description: "Artboard only: expand nested horizontal/vertical scroll regions in an isolated static copy and capture the full rendered DOM as a long image. Does not change the live canvas or saved design. Defaults to original-size lossless pixels unless fullResolution:false. Reports scroll regions and rendered-dom coverage; unmounted virtualized items and unloaded content are not included. Maximum 16383 pixels per side and 20 megapixels; use elementUuid for a smaller region." },
      fullResolution: { type: "boolean", description: "Return original-size lossless WebP instead of the default compressed preview (long edge at most 2048)." },
      componentUuid: { type: "string", minLength: 1 },
      elementUuid: { type: "string", minLength: 1 },
      artboardElementUuid: { type: "string", minLength: 1 },
      frameUuid: { type: "string", minLength: 1 },
      liveCanvas: { type: "boolean", description: "Wait for the exact frameUuid in the live editor canvas and capture it in artboard mode. Omit componentUuid. Available in editing and interactive canvas modes." },
      mode: { type: "string", enum: ["artboard", "workspace"] },
      width: { type: "integer", minimum: 320, maximum: 4096 },
      height: { type: "integer", minimum: 1, maximum: 16383 },
      rect: {
        ...object(
          Object.fromEntries(
            ["x", "y", "width", "height"].map((key) => [
              key,
              { type: "integer", minimum: key === "x" || key === "y" ? 0 : 1 },
            ]),
          ),
        ),
        required: ["x", "y", "width", "height"],
      },
    }),
  },
];
tools.push(...prototypeTools);
tools.push(
  {
    name: "search_stock_images",
    description:
      "Search Wikimedia Commons raster reference assets with source, license and attribution metadata. Use returned image URLs as design sources; preserve required attribution. Results are not guaranteed to be attribution-free.",
    inputSchema: {
      ...object({
        query: { type: "string", minLength: 1, maxLength: 300 },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      }),
      required: ["query"],
    },
  },
  {
    name: "vectorize_image",
    description:
      "Trace a local raster image to SVG paths with local color quantization; suitable for icons and flat artwork, not lossless photo reconstruction. At most 1 megapixel. Optional new SVG output and insertion as a Studio SVG asset; source is returned as a read_result reference.",
    inputSchema: {
      ...object({
        path: { type: "string", minLength: 1 },
        outputPath: { type: "string", minLength: 1 },
        colors: { type: "integer", minimum: 2, maximum: 32 },
        componentUuid: { type: "string", minLength: 1 },
        elementUuid: { type: "string", minLength: 1 },
        location: {
          type: "string",
          enum: ["before", "after", "prepend", "append", "replace"],
        },
      }),
      required: ["path"],
    },
  },
  {
    name: "generate_image",
    description:
      "Generate, edit, remove or replace an image background using the configured Images service. Writes a new PNG and returns a lossy WebP preview (quality 85, maximum long edge 2048); path and fileMimeType describe the original file; import_image places it in the design. Requires image-service.json in desktop user data.",
    inputSchema: {
      ...object({
        action: {
          type: "string",
          enum: ["generate", "edit", "remove_background", "replace_background"],
        },
        prompt: { type: "string", minLength: 1, maxLength: 10000 },
        path: { type: "string", minLength: 1 },
        outputPath: { type: "string", minLength: 1 },
        size: {
          type: "string",
          enum: ["auto", "1024x1024", "1536x1024", "1024x1536"],
        },
      }),
      required: ["action", "outputPath"],
    },
  },
  {
    name: "make_vector",
    description:
      "Author SVG paths or apply union/intersection/subtraction/xor to closed geometry. Returns pathCount, total area, aggregate bounds and an SVG reference; read_result provides complete path source. Optionally insert through validated insertHtml. The asset remains editable by replacing SVG source.",
    inputSchema: {
      ...object({
        width: { type: "integer", minimum: 1, maximum: 4096 },
        height: { type: "integer", minimum: 1, maximum: 4096 },
        paths: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: { type: "string", minLength: 1, maxLength: 20000 },
        },
        operation: {
          type: "string",
          enum: ["unite", "intersect", "subtract", "exclude"],
        },
        fill: { type: "string", minLength: 1, maxLength: 30 },
        componentUuid: { type: "string", minLength: 1 },
        elementUuid: { type: "string", minLength: 1 },
        location: {
          type: "string",
          enum: ["before", "after", "prepend", "append", "replace"],
        },
      }),
      required: ["width", "height", "paths"],
    },
  },
  {
    name: "capture_browser",
    description:
      "Capture an external HTTP(S) reference page or CSS-selected node while a ready, editable Studio project is open in edit mode. Returns a compressed WebP image (fullResolution for original-size lossless pixels) and a read_result reference to sanitized markup with computed styles for insertHtml. Native runtime acceptance belongs to preview; a failed preview leaves that acceptance incomplete. Does not share Studio cookies, modify the design or execute client-provided JavaScript. Cross-site scripts run only as part of normal browser page loading.",
    inputSchema: {
      ...object({
      fullResolution: { type: "boolean", description: "Return original-size lossless WebP instead of the default compressed preview (long edge at most 2048)." },
        url: { type: "string", minLength: 1 },
        selector: { type: "string", minLength: 1 },
        width: { type: "integer", minimum: 320, maximum: 4096 },
        height: { type: "integer", minimum: 200, maximum: 4096 },
      }),
      required: ["url"],
    },
  },
  {
    name: "get_style",
    description:
      "List local design presets or read one palette, typography and spacing guide. Does not mutate the project or assume a component theme contract.",
    inputSchema: object({
      id: { type: "string", enum: ["enterprise", "editorial", "dark"] },
    }),
  },
  {
    name: "import_image",
    description:
      "Import an explicit local raster image file into NAS storage using the signed-in desktop session. Returns its src and dimensions for a registered Image component. Converts to PNG (animation is not retained), up to 10 MiB. Does not insert a node; use execute insertHtml/changeElement with the returned src.",
    inputSchema: {
      ...object({ path: { type: "string", minLength: 1 } }),
      required: ["path"],
    },
  },
  {
    name: "read_skill",
    description:
      "Before design inspection, creation, revision, Studio comment work or codegen, read these workflow bootstrap instructions unless resources and required references are already resolved and read for the current task and mode. Pass the current client's Plasmic skillPath when known, including non-shared installations; otherwise checks the shared agents skill directory. Honors that skill's local source, or resolves published resources if none is configured. Follow the returned resolver and mustRead files before design work; tool availability alone does not load the design rules.",
    inputSchema: object({ skillPath: { type: "string", minLength: 1, description: "Absolute path of the current client's installed Plasmic SKILL.md; use the loaded skill path, do not guess another client's directory." } }),
  },
  {
    name: "execute_batch",
    description:
      "Run 1–30 validated editor operations in order. The whole batch is one atomic, undoable Studio transaction: any failure rolls back every edit. Only supported design mutations are allowed; call Studio comment operations individually through execute. Bind a creation with as; later UUID fields accept $name (first created ID), $name.root (component root), or $name.1 (second created ID). Returns ordered compact creation identities and per-operation messages; read models explicitly. Save separately.",
    inputSchema: {
      ...object({
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: {
            ...object({
              as: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]*$" },
              name: {
                type: "string",
                enum: EDITOR_METHODS.filter(
                  (name) =>
                    !COMMENT_METHODS.includes(name) && ![
                      "identify",
                      "read",
                      "listLibraries",
                      "getLibrary",
                      "searchLibraryComponents",
                      "upgradeLibrary",
                      "installLibrary",
                      "queryElements",
                      "readPageReferences",
                      "readCanvasFlow",
                      "readVector",
                      "findEmptySpace",
                      "navigateCanvas",
                      "openPageOverview",
                      "navigate",
                      "getEditorContext",
                      "restoreEditorView",
                      "selectElement",
                      "beginCanvasInspection",
                      "endCanvasInspection",
                      "scrollElementIntoView",
                      "setCanvasPageHeight",
                      "setInteractiveMode",
                      "validate",
                      "save",
                      "undo",
                      "executeBatch",
                      "preview",
                      "importWebPage",
                    ].includes(name),
                ),
              },
              input: { type: "object" },
            }),
            required: ["name", "input"],
          },
        },
      }),
      required: ["operations"],
    },
  },
  {
    name: "read_image",
    description:
      "Read a raster image already used in the active design and return a lossy WebP preview (quality 85, maximum long edge 2048, no upscaling); sourceImageSize reports original pixel dimensions. Accepts src (from snapshot_layout view images, including <img>, background-image, and mask-image), assetUuid, or cssVar (--image-...). Use export_assets to save lossless original files to disk. Supports authenticated NAS uploads; arbitrary URLs are rejected.",
    inputSchema: object({
      src: { type: "string", minLength: 1 },
      assetUuid: { type: "string", minLength: 1 },
      cssVar: { type: "string", minLength: 1 },
    }),
  },
  {
    name: "export_assets",
    description:
      "Export original image or SVG assets from the active project directly to disk. Preserves exact original bytes, transparency, animation, and SVG XML when format is 'original' (default). Optional transcoding (png/jpeg/webp), maxEdge downscaling, and SVG-to-raster scale factors (1x-4x) are supported via sharp; raster assets are never upscaled unless allowUpscale is true. Select assets by assetUuids, cssVars (--image-...), componentUuid (all assets referenced by that page/component), or all:true. Discover asset IDs and references with execute read {collection:'imageAssets'}. Does not overwrite existing files unless overwrite is true.",
    inputSchema: object({
      assetUuids: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 },
      cssVars: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 },
      componentUuid: { type: "string", minLength: 1 },
      type: { type: "string", enum: ["picture", "icon"] },
      all: { type: "boolean" },
      outputDir: { type: "string", minLength: 1 },
      outputPath: { type: "string", minLength: 1 },
      format: { type: "string", enum: ["original", "png", "jpeg", "webp", "svg"] },
      scale: { type: "number", minimum: 0.5, maximum: 4 },
      scales: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        uniqueItems: true,
        items: { type: "number", minimum: 0.5, maximum: 4 },
      },
      maxEdge: { type: "integer", minimum: 1, maximum: 16383 },
      allowUpscale: { type: "boolean" },
      quality: { type: "integer", minimum: 1, maximum: 100 },
      naming: { type: "string", enum: ["semantic", "uuid", "hash"] },
      overwrite: { type: "boolean" },
    }),
  },
  {
    name: "snapshot_layout",
    description:
      "Read rendered layout. Default summary returns frame dimensions/counts and paginated problems. elements defaults to identity/geometry; request text/classes through fields. images/problems are paginated; full retains complete acceptance evidence. read.fields declares projections; omissions are not empty. For a Page, use a group frameUuid from read collection:canvases or its dedicated frameUuid from read collection:pageFrames. Use componentUuid for an unqualified component capture. Targeted reads render one artboard in the background, including during in-app Preview, and preserve the active canvas and selection. When both IDs are supplied, the frame must belong to the component. If background rendering times out in the editor, focus the target artboard with execute navigate or navigateCanvas, then retry with frameUuid and liveCanvas:true. The read waits for that exact frame. Use execute navigate only when the dedicated Page/component canvas is explicitly needed. elementUuid filters that rendering; follow nextOffset per frame. Checks horizontal overflow, sticky Table-cell control containment (including native padding) and image loading. cellContent.tableIndex identifies the owning table by its snapshot element index; columnIndex is the logical grid column after colSpan/rowSpan placement, and columnSpan is its covered column count. Group measured widths only within the same Table and column range. Overlapping malformed cells omit logical ownership; these capture-local identities never come from matching screen coordinates. Interactions, breakpoints and other overlap require Preview. Get editable IDs through execute read.",
    inputSchema: object({
      componentUuid: { type: "string", minLength: 1 },
      frameUuid: { type: "string", minLength: 1 },
      liveCanvas: { type: "boolean", description: "Wait for the exact frameUuid in the live editor canvas. Omit componentUuid. Available in editing and interactive canvas modes." },
      elementUuid: { type: "string", minLength: 1 },
      view: { type: "string", enum: ["summary", "elements", "images", "problems", "full"] },
      fields: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: ["index", "elementUuid", "tag", "text", "classes", "x", "y", "width", "height", "horizontalOverflow", "src", "alt", "loaded", "sourceKind", "cssVar", "assetUuid", "type", "bounds", "viewportWidth", "cellContent"] } },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
    }),
  },
  {
    name: "export_design",
    description:
      "Export one or more artboards or element slices to an absolute local outputPath as PNG, JPEG, WebP, PDF, SVG, or HTML (HTML is single-target rendered snapshot only). Does not overwrite files unless overwrite is true. Supports scale (0.1-16), multi-scale batch exports via scales (e.g. [1,2,3]), Figma-aligned layer options (contentsOnly, includeBoundingBox, colorProfile, imageResampling, svgIdAttribute, svgOutlineText, backgroundColor, transparent, quality), and multi-target items (1-30 targets) merged into one PDF (mergePdf) or bundled into one ZIP (zip). For previews returned directly in memory use get_screenshot; for unmodified library asset files use export_assets.",
    inputSchema: {
      ...object({
        componentUuid: { type: "string", minLength: 1 },
        frameUuid: { type: "string", minLength: 1 },
        artboardElementUuid: { type: "string", minLength: 1 },
        elementUuid: { type: "string", minLength: 1 },
        format: {
          type: "string",
          enum: ["png", "jpeg", "webp", "pdf", "svg", "html"],
        },
        outputPath: { type: "string", minLength: 1 },
        width: { type: "integer", minimum: 320, maximum: 4096 },
        height: { type: "integer", minimum: 1, maximum: 16384 },
        scale: { type: "number", minimum: 0.1, maximum: 16 },
        scales: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          uniqueItems: true,
          items: { type: "number", minimum: 0.1, maximum: 16 },
        },
        transparent: { type: "boolean" },
        backgroundColor: { type: "string", minLength: 1, maxLength: 64 },
        quality: { type: "integer", minimum: 1, maximum: 100 },
        contentsOnly: { type: "boolean", description: "Ignore overlapping/sibling layers when exporting a nested elementUuid. Default true (false for PDF)." },
        includeBoundingBox: { type: "boolean", description: "Include outer shadows/glows/bleed in export bounds. Default false." },
        colorProfile: { type: "string", enum: ["same", "srgb", "display-p3"] },
        imageResampling: { type: "string", enum: ["detailed", "basic"] },
        svgIdAttribute: { type: "boolean", description: "Include SVG id attributes. When false (default), strips unreferenced ids while preserving url(#...) references." },
        svgOutlineText: { type: "boolean", description: "Outline text as SVG paths (default true) or keep editable <text> elements (false)." },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          description: "Export 1-30 ordered pages, artboards, or element slices into a merged PDF (mergePdf / .pdf) or ZIP archive (zip / .zip).",
          items: object({
            componentUuid: { type: "string", minLength: 1 },
            frameUuid: { type: "string", minLength: 1 },
            artboardElementUuid: { type: "string", minLength: 1 },
            elementUuid: { type: "string", minLength: 1 },
            name: { type: "string", minLength: 1, maxLength: 160 },
            width: { type: "integer", minimum: 320, maximum: 4096 },
            height: { type: "integer", minimum: 1, maximum: 16384 },
            format: { type: "string", enum: ["png", "jpeg", "webp", "pdf", "svg"] },
            scale: { type: "number", minimum: 0.1, maximum: 16 },
            transparent: { type: "boolean" },
            backgroundColor: { type: "string", minLength: 1, maxLength: 64 },
            quality: { type: "integer", minimum: 1, maximum: 100 },
            contentsOnly: { type: "boolean" },
            includeBoundingBox: { type: "boolean" },
            colorProfile: { type: "string", enum: ["same", "srgb", "display-p3"] },
            imageResampling: { type: "string", enum: ["detailed", "basic"] },
            svgIdAttribute: { type: "boolean" },
            svgOutlineText: { type: "boolean" },
          }),
        },
        mergePdf: { type: "boolean" },
        zip: { type: "boolean" },
        overwrite: { type: "boolean" },
      }),
      required: ["outputPath"],
    },
  },
);
const reviewContextSchema = require("./component-review-contract.json");
const batchTool = tools.find(tool => tool.name === "execute_batch");
const reviewedMutations = [...batchTool.inputSchema.properties.operations.items.properties.name.enum, "installLibrary", "upgradeLibrary", "importWebPage"];
batchTool.inputSchema.properties.reviewContext = reviewContextSchema;
batchTool.inputSchema.required.push("reviewContext");
batchTool.description += " Supply one reviewContext with purpose describing the whole batch and customOnly:true ONLY when the user explicitly requires implementing all affected functionality without existing registered components; otherwise always pass false. The editor derives affected regions; do not repeat reviewContext inside operations. Component suggestions are advisory; custom UI remains allowed. Batches containing createComponent or insertHtml require checking Template Center (search_templates/list_templates and read_template/open_template for matched or mobile/Overseas templates) first in this session.";
const executeTool = tools.find(tool => tool.name === "execute");
executeTool.inputSchema.properties.input = { type: "object", properties: { reviewContext: reviewContextSchema }, additionalProperties: true };
executeTool.inputSchema.allOf = [{ if: { properties: { name: { enum: reviewedMutations } }, required: ["name"] }, then: { required: ["input"], properties: { input: { required: ["reviewContext"] } } } }];
executeTool.description += " Design mutations require input.reviewContext:{purpose:<functional description>}, with customOnly:true ONLY when the user explicitly requires implementing the affected functionality without existing registered components; otherwise always pass false. Describe behavior and explicit constraints naturally. Read the native input contract; ordinary feature requests are not exemptions. Styles/text and existing registered components are programmatically checked before model retrieval. createComponent and insertHtml require checking Template Center (search_templates/list_templates and read_template/open_template for matched or mobile/Overseas templates) first in this session.";
const toolNames = new Set(tools.map((tool) => tool.name));
function assertToolRouting(method, input = {}) {
  let message, recovery;
  if (method === "execute" && toolNames.has(input.name)) {
    message = `Call top-level ${input.name} directly, not as an execute editor operation. Use the parameters from execute.input; management tools do not require editor context.`;
    recovery = [{ tool: input.name, arguments: input.input || {} }];
  } else if (!toolNames.has(method) && EDITOR_METHODS.includes(method)) {
    const tool = method === "executeBatch" ? "execute_batch" : "execute";
    message = `${method} is a native editor operation. Call ${tool} instead.`;
    recovery = [{ tool, arguments: tool === "execute" ? { name: method, input } : input }];
  } else if (method === "get_app_state" && Array.isArray(input.toolNames)) {
    const misplaced = input.toolNames.filter((name) => toolNames.has(name));
    if (misplaced.length) {
      message = `${misplaced.join(", ")} are top-level Desktop tools. Their schemas come from MCP tools/list; get_app_state.toolNames accepts only native editor operations from availableEditorTools.`;
      recovery = misplaced.map((name) => ({ tool: name, requiresInput: tools.find((tool) => tool.name === name).inputSchema.required || [] }));
    }
  }
  if (message) throw Object.assign(new Error(message), { context: {
    code: "INVALID_TOOL_ROUTE", operationExecuted: false, recovery,
  } });
}

module.exports = { tools, EDITOR_METHODS, assertToolRouting };
