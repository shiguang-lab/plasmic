# Plasmic

Electron desktop app with bundled Studio, Host/canvas shared runtimes, fonts, CSS
and Monaco workers. The NAS serves APIs, project data, versioned component-library
registrations, user-uploaded assets and WebSocket updates. Editor static files
come from the installation; a missing bundled file returns 404.

## Versioned component libraries

Managed library code follows the project dependency package ID and exact version,
including in local builds. Registration/wrapper updates are published with
[`publish-library.ts`](../platform/preview/README.md#component-library-publication),
without rebuilding Desktop. Local component source edits must be published to the
backend used for acceptance; building the App does not replace server releases.
Changing the bundled React/Antd runtime or editor registration protocol still
requires an App update.

The shared `@plasmic-shared/resource-cache` package owns resource matching, integrity
checks, request deduplication and authentication fencing for both Web and App.
Desktop supplies its native file store; Web supplies CacheStorage. The Studio
resource loader delegates App requests to the native protocol, so the App never
creates a second browser cache for these resources.

Desktop stores immutable code and dependency-model contents in `library-cache/`
under user data, isolated by Studio origin, account and actual renderer hash.
Cache entries contain a small integrity-checked metadata header and raw binary
body. Existing JSON/base64 entries migrate on read without a network request;
failed migration retains the original entry for offline use.
Code hits read disk directly, without HEAD, ETag or expiry requests. The project
and package APIs still authorize each load and select current revisions, migrations
and automatic upgrades. Initial opening uses one project GET with `includeStartup=true`
and the requested branch name. It returns startup context, project data and model
resource IDs together; ordinary refreshes omit startup context. The dedicated
bootstrap endpoint is removed. Project/package responses contain no dependency
model bodies. SharedApi loads each exact
`GET /api/v1/dependency-models/:resourceId` in parallel and reconstructs the
complete model envelope for existing editor consumers.

LibraryCache matches only versioned library code and exact model resource GET/HEAD
addresses. Model hits read disk with zero server validation. Missing resources
are fetched whole, authenticated and checksum-verified. Project, package, history,
opening and write requests pass through unchanged. No cache inventory, digest
list, POST negotiation, response cropping or empty-cache special branch exists.
The cache is shared across projects within the same origin/account/renderer scope.
Only immutable resource bodies are persisted; business project data and permission
responses are never persisted here.

Cache writes are atomic and checksummed, concurrent code misses within the same
verified authentication generation share a download,
and failed/mismatched releases remain retryable. Corrupt or evicted resource files trigger
a fresh GET of that exact resource. The global disk budget is 256 MiB, with unused
entries evicted first; active reads/downloads are protected. Sign-out clears this resource cache across
account/build namespaces, including prior-process entries. Previously downloaded private resources cannot be
remotely recalled; opening a project continues to require server authorization.

The matching backend routes must be deployed with this loader. Run
`pnpm --dir desktop run test:library-cache` for isolated Chromium protocol and
compressed-response verification, and `pnpm --dir desktop run test:resource-cache-web`
for ordinary browser HTTP with real CacheStorage, persistent hits, cross-tab account
revocation and logout cleanup. See [the shared cache contract](../docs/performance/2026-10-31/unified-resource-cache.md).

## Local drafts

Desktop backs up unsynced project models in the application user-data directory's
`drafts/` folder. Files are isolated by Studio origin, account, project, branch,
and editor session. Each draft retains its current and previous checkpoint;
storage is limited to 256 MiB per origin/account. Unsynced drafts are never
automatically evicted. A failed write is shown as unprotected editing, while
remote saving remains available.

Opening a project restores a single compatible draft only when its base revision
matches the server. Matching remote content clears an already committed draft;
divergent or incompatible drafts remain available for export, opening as a new
project, or explicit deletion. Desktop starts the fresh project GET as soon as
editor navigation is approved. Published templates use the published Studio
snapshot endpoint. The editor can claim the in-flight response once within
30 seconds. The handoff is scoped to the current account, project, branch and
publication mode, and is discarded on navigation or account changes.
If a live save encounters a newer server revision, Desktop keeps the current
edits and pauses saving until the user resolves the draft; it does not replay
potentially committed edits. Choosing the remote version keeps the local draft
available for export or opening as a copy.
Opening a draft as a copy creates a new business project and reuses published
platform component libraries. Enabled libraries resolve to their current release
with component and property references upgraded together; they are not imported
as private library copies. Loading also reconnects imported library copies to
platform releases before rendering. Missing libraries or failed upgrades display
an error with a retry action instead of leaving the startup mask active.

The project list, editor save indicator, and Dynamic Island show local draft
status with hover explanations. Web retains its existing remote-save behavior.

## Build and run

Requires Node >=22.12, npm, Go (the version in `mcp/go.mod`), curl, and Docker for extracting the released web build.
Run in `desktop`:

```sh
npm ci
npm run assets
npm start
npm run package:mac
# Or: npm run package:win / npm run package:linux
```

`desktop.config.json` pins the web release and Studio/Canvas origins. Keep this
web release aligned with the NAS server release. `assets` extracts `/opt/plasmic-web`
from the pinned image, sets its deployment origin, excludes source maps, and
writes `renderer/desktop-assets.json`. The Desktop asset handler resolves Studio's
Canvas package URLs through the bundled `aliases.json`. Scripts and license texts
are stored by SHA-256 of the final bytes. License banners reference the bundled
license and trailing directives for omitted source maps are stripped. The fixed Studio Google Fonts stylesheet,
font binaries and OFL license files are bundled at build time too. Project requests
for those same bundled font families reuse local font faces; other Google font
families still require the network. Docker and curl
are build dependencies only. Custom project fonts and external project hosts
remain project-managed resources.

If the pinned image is already present on a Docker daemon, `npm run assets --
--cached-image` extracts that image without contacting the registry. The image
must match `webImage`; a missing image fails instead of falling back. A remote
NAS daemon can be used through `DOCKER_HOST=ssh://<configured-nas-host>`.

To build the local SDK, business components, canvas bundles and Studio, then
prepare assets and package the app in one command:

```sh
npm run package:local
```

On macOS, build and install the current local App and the DS Plasmic skill without publishing:

```sh
pnpm --dir desktop run package:local --install
```

This saves the open design, quits Plasmic, backs up the installed App under
`~/Library/Caches/Plasmic-local-backups`, installs the signed local build into
`/Applications/Plasmic.app`, reopens it and verifies the running renderer/Desktop
hashes. DS uses `~/.agents/skills/plasmic` (or `DSH_AGENTS_HOME/skills/plasmic`),
with the canonical Skill entry and a snapshot of this checkout's references and scripts.
Its `local-source.json` selects `scripts/plasmic-local-context.mjs`, which reads
the current local resources and recomputes their content hash for each task;
it does not resolve the NAS feed. The next task resolution picks up local reference edits;
an active task retains its resource snapshot. Rerun the Skill installer to update
the direct reference/script links used before task resolution.
The resolver exposes a runtime-only content-addressed snapshot of references/scripts, excluding
repository evals and tests. MCP `read_skill` honors the configured local source
in `DSH_AGENTS_HOME` (default `~/.agents`); a broken explicit local source is an
error rather than a fallback to NAS. App changes still require a local rebuild and install; managed component
changes require a platform library release; Skill edits require no publication.
App code changes require rerunning the local build/install command.

For an isolated DS skills directory, install the same local source explicitly:

```sh
node scripts/install-local-plasmic-skill.mjs --target /absolute/agent-home/skills/plasmic
```

Both workspaces must already have their dependencies installed. This command
links these local packages into the consumers' `node_modules` before building;
reinstalling workspace dependencies restores normal dependency resolution.
Quit and reopen the packaged app after a successful build. About Plasmic and
`get_build_info().build` show the source commit, local/release kind, dirty status,
build time and renderer hash. Packaging verifies both renderer and desktop
source hashes and rejects assets changed since preparation.
Local Studio builds write `studio-build.json` with the source revision, source
hash and compiled asset hash. Asset preparation and packaging validate this
provenance; they preserve the compile-time revision and dirty status.

To bundle an already completed production frontend instead:

```sh
# Recompile Studio and record its provenance after building the local canvas packages:
node ../scripts/build-studio.mjs --desktop
npm run assets -- --from ../platform/wab/build
```

Use this command for local Studio changes. Running `npm run assets` without
`--from` replaces the renderer with the pinned web release. After packaging,
quit and reopen the app to load the updated frontend and desktop login code.

That directory must be a complete self-hosted WAB production build, including
canvas packages, generated CSS and valid `studio-build.json` provenance.
`--desktop` queries the installed Electron binary in Node mode and checks its
version against `desktop/package.json`. The WAB Studio compilation receives that binary's Chromium target; Web builds, SDKs, Sub and
live-frame retain their existing targets. The actual Electron and Chromium
versions are recorded as `browserTarget` in Studio and Desktop build metadata.
Packaging checks the pinned Electron version for a Desktop-targeted renderer.
The default build without `--desktop` and pinned Docker/Web assets remain valid.

Packaging creates applications, installers and update manifests in
`dist/<version>/<platform>-<arch>/`, with renderer files inside `resources/app.asar`.
macOS uses separate `darwin-arm64` and `darwin-x64` DMG/ZIP pairs for Apple Silicon
and Intel. `package:mac` and macOS defaults build for the current CPU architecture.
Packaging verifies the executable architecture and signed bundle runtime
dependencies. Windows and Linux retain their architecture-specific packages.
macOS local builds use an existing **Apple Development** identity in the build
Mac's keychain. Create it through Xcode's account settings or import the intended
certificate and private key before packaging. Packaging selects the single valid
Apple Development identity and fails if it is missing or ambiguous; it never
falls back to ad-hoc signing locally. GitHub Actions (`GITHUB_ACTIONS=true`) uses
ad-hoc signing without looking up or importing a certificate. Explicit local acceptance
can select the same certificate-free signing mode with a separate output directory:

```sh
npm run package -- darwin arm64 --local-adhoc --output /absolute/task/artifacts
```

This option keeps production fuses, ASAR and provenance/signature-integrity checks;
it does not publish or use the local Apple Development identity. Copy the resulting
App into a task-owned installation directory, then launch it with an independent
`PLASMIC_DESKTOP_PROFILE`. A custom profile does not register itself as the system's
login URL handler. `install-local.mjs` targets the user's normal installation and
is not the isolated acceptance installer. Do not commit or bundle private keys.
For local builds, `CSC_NAME`, when set, selects the exact certificate SHA-1 fingerprint; a different
certificate is rejected even if it is a valid Apple Development identity.

All macOS packages must pass strict signature-integrity and bundle-identifier
verification. Local builds additionally verify the selected certificate and
Apple development certificate chain. Retain the same developer team for local updates.
Application sign-in stores its credential in a local JSON file and does not use
the signing keychain. Cookie encryption is explicitly disabled in packaged apps.

Apple Development signing is for development/local testing. Public downloads
with Developer ID trust and Apple notarization require a Developer ID identity
and Apple Developer Program credentials. Windows produces a per-user NSIS
installer, and Linux produces an AppImage. No backend or database is included.

## Canvas reads and verification

MCP screenshots and image reads use WebP previews at quality 85, preserving
transparency and aspect ratio, with a maximum long edge of 2,048 pixels and no
upscaling. `fullResolution: true` on image captures (`get_screenshot`,
`capture_browser`, `reference_browser`, `design_reference`, `preview`) requests
original-size lossless WebP (maximum 16,383 pixels per side).
This changes returned pixels, never the live viewport or saved asset. Image
metadata reports `width`/`height`, `sourceImageSize` and `encoding`. Base64 appears
only in the image block. Generated files remain PNG; exports and imported assets
retain their explicit formats.

JSON tool results appear once in `content.text`, capped at 64 KiB including MCP
content-envelope escaping (images are separate). Oversized values return a
`ResultReference`; `read_result` reads that snapshot by key/index `path`, with
`offset`/`limit` pagination. Entries carry `value` or a nested `reference`;
append the entry key to the path to descend. Strings return `text` chunks and
UTF-16 `nextOffset` values. Follow continuation offsets without cutting surrogate
pairs. Up to 16 snapshots / 64 MiB are retained per MCP connection; references expire
on STDIO disconnection, eviction or ten minutes without a read. Reading does not re-execute edits. SVG and captured
HTML use references even when small. Authenticated local RPC remains complete
for the verifier's evidence files.

`read` without targets returns project counts. Use `collection` for a paginated
inventory, or explicit `view: "full"` for complete evidence. `snapshot_layout`
defaults to dimensions/counts and paginated problems; use `view: "elements"` or
`"images"` with fields/target filters for detail, or `view: "full"` for acceptance.

`get_screenshot`, `snapshot_layout` and exports with `componentUuid` pin a
background canvas until the read completes. They keep the active arena,
selection and viewport. Workspace screenshots capture the current editor view
and reject `componentUuid`; use artboard mode for another component. Editor
mutations serialize, while state queries and independent media jobs proceed
without waiting for the editor queue. State reports queued/running operations.

`validate` checks the authored model. `snapshot_layout` checks horizontal
overflow and unloaded images in rendered DOM. Full reads include all visible
elements; summary and detail views declare pagination. Neither checks interactions, content overlap or
responsive breakpoints. Artboard exports are static; `sourceViewport` and
`resized` distinguish the source canvas from a resized rendering. Verify
interactions and responsive behavior in Preview at the actual viewport size.
Current canvas reads support project hosts as well as the bundled host. Overflow
checks account for ancestor clipping and internal scroll containers. Static
exports preserve current form values and nested scroll positions; authored
scripts are removed and only the generated scroll restorer is permitted to run.

For content review, use `get_screenshot` with `fullContent: true` (artboard mode).
It expands nested horizontal and vertical scroll regions and their clipping
ancestors in the isolated static copy, then captures beyond the original viewport.
It leaves the live DOM, scroll offsets and saved design unchanged. `elementUuid`
crops the expanded node; workspace mode rejects `fullContent`. Long captures
default to original-size lossless WebP so text stays readable; explicitly set
`fullResolution: false` for a compressed preview. The response's `fullContent`
metadata records the expanded regions, full dimensions, `coverage: "rendered-dom"`
and limitations. Virtualized items absent from the DOM and content not yet loaded
are not included. Use Preview scrolling for those runtime checks. Captures are
limited to 16383 pixels per side and 20 megapixels; crop a smaller element on
larger pages. This expanded layout supplements a normal viewport screenshot for
layout acceptance. Run `pnpm exec electron tests/canvas-full-content.cjs` from
`desktop/` for native geometry, pixel, crop and source-preservation checks.

Projected code-component parts can mark DOM roots with
`data-plasmic-canvas-part="part-name"` inside a
`data-plasmic-canvas-part-scope` ancestor. Studio unifies the bounds of matching
parts belonging to the same authored node and owner within that scope. Table
uses this contract for column cells; hierarchy selection stays component-neutral.

Canvas modifier-click uses Cmd on macOS and Ctrl on Windows/Linux, shared with
direct node selection. It lets native component UI handle the click while the
editor suppresses browser navigation and form submission. Ordinary clicks stay
selection-only; authored business event handlers run in Interactive mode or
Preview. Components keep editing interactions, such as temporary expanded Table
rows, separate from saved defaults and runtime state.

The app resumes the last Dashboard or editor route on startup. Recent projects
remain a separate File-menu history. Login and external URLs do not replace the
saved route. Project access is checked before opening a saved editor; deleted or
inaccessible projects open Dashboard after login is confirmed. Saved editor viewports are supplied to Studio during initialization. The canvas
remains covered until its saved zoom and pan are applied after artboards and the
inspector mount. Default initial fitting is skipped for a valid saved viewport;
missing arenas or artboards fall back to the normal initial overview.

Visible Dashboard cards fetch the last successful WebP cover from the Studio API. Studio checks project access on every request. The NAS renders saved canvases and retains the previous cover during refresh or failure. See [NAS project covers](../deploy/canvas-snapshot/README.md).

## Import from the web

Open the docked browser inside the editor with the Studio sidebar globe button, **View → Import
from the web**, or **Cmd/Ctrl+Shift+U**. Enter an HTTP(S) or localhost URL and
browse normally. The element picker highlights a region; use its breadcrumb to
select a parent. **Import** brings the full page or selected element into a
new independent editable artboard. **Enter** imports a
selected region; **Cmd/Ctrl+Enter** imports its screenshot. With no selection,
the camera menu offers full-page and visible-area capture. The viewport button
cycles Desktop → Phone (390×844) → Tablet (1180×820). Desktop pages reflow to
the panel width; zoom changes page magnification. **Coding Mode**, navigation and recent URLs
stay in the right-side panel. It reserves space beside the editor and keeps an
8 px gap to the window's top, bottom and right edges. Drag its left edge to resize.
Application header rows are 42 px high with 28 px primary controls across the
dashboard, CMS, editor, preview and sign-in screens. macOS window buttons use
the same position on every page and retain it through activation, resize,
minimize/restore and fullscreen transitions.
Coding Mode fills the workspace with the same 8 px margins. Its single header
keeps the native window controls, app menu and project workspace entry beside
the browser controls. The underlying editor is hidden and inert until exit. Hiding it restores the
editor's full width and preserves the current reference page and session.
Selection breadcrumbs navigate to ancestors. The property strip copies computed
styles, classes, dimensions, position, padding, margin and typography. Drag the
bottom grip to limit import height; the unused area shows a hatch pattern.
Double-click the grip to restore full-page import. The limit applies to full-page
editable imports and screenshots, starting at the top of the page; selected elements
keep their own bounds. The grip also supports arrow keys, Home (minimum) and End
or Enter (full page). The privacy note scrolls with the start page. Escape
clears the selection; the picker remains active after a click until stopped.
Menus, tooltips, import details and copy feedback follow Desktop's resolved theme.
Button and icon transitions respect the system reduced-motion preference. The
property strip scrolls horizontally; recent pages and long menus use the shared
Scrollbar component with bounded vertical scrolling.

Imports reuse Studio's HTML importer and create one undo step, including the
new artboard. The receipt locates the imported layers, reports conversion details and
can undo the import while it remains the latest edit. Source interactions are
removed, and source text is treated literally. Grid, generated pseudo-elements,
embedded frames, video and canvas may need adjustment or a screenshot instead.
The reference page has its own browser session and no Desktop preload or Studio
cookies.

Successful browser `capture` reads show a two-second border and a single downward
scan over the selected element, or the current viewport for whole-page reads.
DOM/CSS/accessibility CDP reads, `Page.captureScreenshot`, and `Runtime.evaluate`
with `throwOnSideEffect: true` use the same feedback. CDP reads use the viewport
unless a selector or selection target is specified. Feedback starts after a
successful read without delaying its result; imports keep their separate loading
state. Scans follow the element's bounds and are removed on completion, browser
close, navigation or the next capture. Captures exclude both the picker and read
feedback. Reduced motion replaces the scan with a static border.

MCP reference reads use `reference_browser` with this same visible browser and selection:

```json
{"action":"load_page","url":"http://localhost:3000"}
{"action":"select_element","selector":"main"}
```

An explicit `import_reference` call with
`{"action":"editable","target":"selection","name":"ImportedSection"}` imports
the selection. Whole-page and selection imports both create an
independent editable artboard in the current mixed canvas. From page/component
detail, imports use an associated canvas, or create and reuse Free canvas with
a reference to the original page/component. The result includes `canvasName`
and `frameUuid`. Artboard content can be dragged into a page, or the artboard
can be converted to a page or reusable component through its existing menu.
`get_state` reads the live selection and import height. `set_import_height` accepts
`height` in panel CSS pixels (minimum 240); omit it to reset to the full page. `import_reference` with action `screenshot` accepts `full_page`,
`selection` or `visible_area` and imports an image with
the same destination contract; `close` hides the browser. `capture_browser`
remains a separate, temporary reference capture without canvas writes.

Use `preview` for the existing authenticated native Preview: paged snapshots,
click/hover/fill/select/press/scroll, DOM assertions and viewport screenshots.
The Preview toolbar offers Back, Forward, Refresh and Exit preview. Back/Forward
traverse only the current Preview session’s business page history; device changes
and refresh do not create history entries. Refresh remounts only the runtime iframe.
MCP `preview` supports `back`, `forward`, `refresh` and `close`; query `state` for
`canGoBack`/`canGoForward` before navigating. Navigation actions return the updated
flags, and boundary actions are safe no-ops. Closing clears that session’s history.
Preview results include `runtime.status` (`loading`, `ready`, `degraded`, `failed`)
and bounded, render-scoped `runtime.errors` with original messages/stacks and
available node or interaction identities. Render, evaluation, interaction and
unhandled asynchronous errors share this diagnostic stream. Known runtime errors
return `PREVIEW_RUNTIME_ERROR` immediately on open or after input; input completion
is reported separately by `operationExecuted`. DOM assertions cannot pass while
runtime errors remain. `state`, `snapshot`, `screenshot` and `close` remain available
after a page failure. Readiness requires the requested committed DOM and a ready
runtime; preparing a different page never relabels old content as ready.
Build and package/bootstrap failures use the same error path, including a DOM
fallback with original diagnostics when the runtime bundle is unavailable.
A fresh render/refresh clears previous diagnostics.
Preview isolates component calls under native elements, including prop evaluation,
without changing component-slot child types. Parent input changes retry a failed
region once per parent render; successful commits, conditional hiding and unmounts
clear that region's diagnostics without clearing unrelated failures. Persistent
errors never schedule their own retries. Other render failures use a page
fallback while the Preview toolbar remains available.
The reference browser rejects Studio Preview URLs and exposes read-only CDP.
It cannot verify authenticated business behavior. Imports are separate operations.

`design_reference` reads supplied `.pen` files through the installed Pen MCP with
fixed read-only snippets, bounded layout reads and frame screenshots. macOS
discovers Pen.app; other installs configure an absolute command and args in
user-data/design-reference.json. It never parses raw Pen documents.

Generation plans, progress and acceptance records belong to the agent's local
working directory. Desktop MCP checks each operation's target, permissions and
current editor context. Model, layout and reference verifiers inspect explicit
inputs and write local reports without locking project navigation.

Optional `PLASMIC_MCP_METRICS=/absolute/private/metrics.jsonl` in the MCP process
records tool/operation, input/wire/text/image bytes and elapsed time without
payload text. RPC counts include verifier traffic; provider/cache token
usage must be read from the actual model client, not inferred from byte counts.

Run `npm test` for Desktop checks and `npx electron tests/reference-browser-native.cjs`
for actual Chromium selection, navigation, isolation and import integration.
`npm run test:background` verifies real Electron graphics workers, the Go STDIO
roundtrip, sandboxed draft API, checkpoint recovery, account fencing and ASAR
worker loading with production graph dependencies.
`npm run test:background-packaged` verifies a signed ASAR fixture with production
fuses, disabled Node environment injection, and child cleanup after normal exit
and owner crash on macOS.

Tracing and vector Boolean operations run in one serial Electron utility process
per Desktop controller. Draft parsing and durable storage use a separate utility
process per store; only summary metadata and UTF-8 bytes cross the main thread.
The page's public draft API still reads objects and writes JSON strings. These
processes start on demand and terminate after 15 seconds idle; at most two are
active in the normal App, independently of MCP connection count. Their separate
address spaces let idle exit reclaim heavy runtime/native allocations. Draft summary metadata stays
with the main owner and is validated against file identity after restart. Graph
cancellation terminates the active worker; draft shutdown drains accepted writes
before releasing its worker. Replacement work waits for the previous process to
exit. No TCP listener or client-side release is required.

## Presentation addresses

Present opens the saved draft at the Studio origin under `/d/<code>#/<page-path>`.
The stable project code is allocated on first use and retains project read permissions;
it does not publish the draft. In-app Preview uses `/projects/<id>/preview#/<page-path>`.
Both use design page paths and the shared business route resolver. Branch, variant,
viewport and non-page component selections belong to the container query before `#`;
business queries and anchors stay inside the fragment. Published websites use the
public preview origin at `/s/<code>#/<page-path>` and read only the selected published bundle.

## Desktop updates and releases

Updates use `desktop.config.json`'s HTTPS `updateUrl`. Feeds are partitioned by
platform and architecture. macOS selects `darwin/arm64/` or `darwin/x64/`; an Intel
process running under Rosetta selects the native arm64 feed. Clients contact only
the configured Studio origin; Seoul Caddy fetches GitHub Release assets and follows
their signed redirects on the server.
The application checks immediately at startup and every minute, then downloads
new versions automatically in the background. Update controls mount only in explicit
page slots: beside the brand on the dashboard and CMS, after the editor's top-left brand capsule,
and in the preview toolbar. The download button stays visible while downloading.
Hover or keyboard focus shows the download percentage and version in a tooltip.
Clicking opens Software Update, which shows live download progress and offers
**Restart and Install** and **Later** when the verified download is ready. Choosing Later leaves the ready icon visible.
Plasmic installs the downloaded update on a normal quit and uses it the next time
the application opens. Switching to Dynamic Island keeps the application running.
Clicking the update control reopens the dialog; it does not restart the app directly. Update failures are logged locally and treated as no update; no error indicator or exception is displayed. Automatic checks continue every minute. The dialog uses bundled local frontend
resources, a light appearance and isolated styles in the main document; it creates no
additional Electron window and works on the login page without a server request.
Closing the dialog leaves background downloads running. Installation remains in the
main process behind the validated main-frame IPC and saves the current design first.
On macOS, **Check for Updates…**
is in the Plasmic menu immediately below **About Plasmic**. Other platforms use
the **Updates** menu. These menus also work on the login page.
Development launches disable installation.

For account-based beta updates, use the [Desktop beta release workflow](../deploy/README.md#desktop-beta-updates).

Public Desktop is selected by the shared numeric release tag, such as `0.4.3`.
Set `package.json` and `package-lock.json` to that version, pin the compatible
Studio `webImage` in `desktop.config.json`, and add `release-notes/<version>.md`
with English notes and `release-notes/<version>.json` with Markdown strings for
`en`, `zh-CN`, `zh-TW`, `ja` and `ko`. Distribution validation requires all five
languages. Each platform feed carries these strings in `localizedReleaseNotes`;
the desktop selects the active UI language and refreshes open release notes when
that language changes.

Release notes contain the update body only. The dialog supplies the "What's new"
heading; do not repeat it in the Markdown file. Use `##` headings for subsections.

A patch selects changed products. Frontend changes build Studio and Desktop. Shared language-pack changes that only
affect captions used by Desktop reuse the existing Studio image; shared or unknown
caption ownership keeps the full frontend build. Compose and environment-example
changes are applied as deployment configuration without rebuilding images. A
backend-only patch builds Studio; a Desktop-only patch reuses an existing Studio
image. Major/minor releases and manual `force-all` dispatches build every product.
When Studio is selected alongside Desktop, pin the new Studio image in the same
commit. Push one numeric tag for any of these cases:

```sh
git tag 0.4.3
git push origin master 0.4.3
```

The release plan compares production inputs and skips unchanged patch products. `.github/workflows/publish-desktop.yml` extracts the pinned Studio image once, then
builds macOS arm64 on Apple Silicon, macOS x64 on Intel, Windows x64 on Windows,
and Linux x64 on Linux. macOS installers and updates use only
`darwin/arm64/` and `darwin/x64/`; Rosetta launches select arm64.
The Go bridge and Node test suites run on Linux and Windows alongside the Studio image build.
The Intel Mac installer job runs both suites before native acceptance and packaging.
ARM installers run sequentially (`max-parallel: 1`) across the standard `macos-15`
and `macos-26` runners in `.github/workflows/build-desktop-arm.yml`, and the ARM
coordinator waits for the `installers` matrix (including `macos-15-intel`) to finish
so a release requests at most one GitHub-hosted macOS runner at a time. Each candidate
builds its own native runtime and uses the same verified application commit and parent
renderer artifact. Runtime caches remain separated by runner image. If the first ARM
environment fails to produce a verified installer, the second candidate runs as a
fallback. All installers share `.github/workflows/build-desktop-installer.yml`; both ARM
candidates retain the native startup and session-lifecycle checks, signature checks,
architecture validation and installer validation before uploading a candidate.
The parent selects the first available verified candidate, copies it to its own
`darwin-arm64` artifact, then cancels the child run so the fallback candidate is not
started. The child run may show as cancelled after successful selection; the parent run
records its URL and selected artifact in the job summary. Cleanup also cancels the child
on parent failure or cancellation. If neither candidate produces a verified installer,
publication fails. No paid runner is used.
A linked release reuses successful tests only when their commit matches the
packaged source revision. The final publication requires all Desktop tests and
one verified installer for each of the four platform/architecture targets.
The ARM coordinator needs `actions: write` to dispatch and cancel its child run;
build jobs need only read access. Workflow orchestration uses the parent workflow
revision, including when dispatching publication for an older application tag.
Node-only jobs skip the Electron binary download; the publication job installs only
runtime dependencies. npm download caches support reuse within the release and
reruns; cross-tag image caching is handled separately by the Studio registry cache.
Compressed renderer and installer artifacts are uploaded without recompression,
and the final job downloads all four installer artifacts together into separate
platform directories. The final job verifies
all installer sizes and SHA-512 hashes, copies installers and Electron update YAML
into `desktop/public/desktop-updates/`, and generates `latest.json` for the website.
The JSON contains the version, platform, architecture, size, SHA-512 and public HTTPS
download URL. Installers and manifests are published as GitHub Release assets.
The GitHub Release uses the numeric tag and also contains the selected installers,
ZIPs and blockmaps directly. Release asset names `latest-mac-arm64.yml` and
`latest-mac-x64.yml` distinguish the Mac feeds; `desktop-latest.json` is the website
installer index. Public download URLs retain their current formats.

The two macOS jobs use ad-hoc signatures and require no certificate secrets,
private keys, fixed certificate fingerprint, or signing keychain. The shared release workflow calls the reusable Desktop workflow with the verified source commit. Packaging
still verifies the application signature, bundle identifier, CPU architecture,
and packaged runtime dependencies. The updater retains its signature, identity,
architecture, version, size and SHA-512 checks. The file-based sign-in lifecycle
acceptance runs on both macOS architectures before installers are packaged.
CI packages are for internal distribution; Developer ID signing and notarization
remain separate from this workflow. Local Apple Development signing is unchanged.

Published versioned assets cannot be overwritten; publish a new version for changes.

After Actions succeeds, the fixed Seoul Caddy rules follow GitHub latest
automatically. Install the rules once as described in
[Release download routing](../deploy/README.md#release-download-routing).
Each numeric Release includes all six feeds, reusing unchanged products' files
byte-for-byte. Installer filenames determine their numeric Release tag; content
hashes determine immutable CLI/Skill asset names in `plasmic-resources`.
Releases need no proxy edits, reloads or large installer image pull on NAS.
Missing GitHub assets return 404; downloads do not fall back to NAS.
Downloads and `latest.json` retain
`https://plasmic-studio.shiguanglab.com/desktop-updates/`. JSON and YAML have
`no-store` caching; versioned files are immutable and support HTTP ranges. CORS
allows the website to fetch metadata and HEAD installer sizes without credentials.
Website builds do not embed release versions. Clients receive no GitHub redirect.

Verify the live JSON, all four installers, both Mac ZIP feeds, blockmaps and byte
ranges after switching. App releases do not rebuild the website or Studio backend. Local packaging remains
available for development; production installers come from Actions.
`npm run package:mac` builds for the current Mac architecture; `package:mac:arm64`
and `package:mac:x64` select an explicit architecture. Both independent builds
include a DMG for installation and a ZIP for automatic updates. Website release
JSON lists `mac-arm64`, `mac-x64`, `windows` and `linux` separately.

While an update is ready to install, Desktop continues checking every minute
and when the update panel opens. The ready installer remains available if
checking or downloading its replacement fails.

Clicking **Restart and Install** saves an open design before quitting; a failed save blocks
installation. An ordinary quit follows the usual draft protection flow. macOS verifies
SHA-512, bundle identity, version, CPU architecture and code signature, stages the
new bundle alongside the installed app, then uses a helper to replace it. On an
ordinary quit, the helper swaps the bundle before the process exits. The next
launch confirms startup and releases the previous bundle. If startup fails after
the new app starts, the helper restores and reopens the old bundle. Install from the DMG into a writable
Applications directory before updating; running from the mounted DMG cannot update.
Windows and Linux use `electron-updater` with NSIS/AppImage installation. On an
ordinary quit, Linux replaces the AppImage at its existing path.

macOS ZIP, Windows NSIS EXE and Linux AppImage downloads share the same `.blockmap`
and HTTP Range downloader. It reuses unchanged bytes from a verified cached
artifact, preferring the newest usable download even before installation. It
fetches up to four changed ranges concurrently, writes them in order and
verifies the reconstructed installer with SHA-512, including for skipped versions. NSIS publisher checks and native installation, AppImage
executable permissions and installation, and macOS bundle verification and
rollback remain in their platform updaters. First downloads, unavailable bases
or blockmaps, and unsupported Range responses use a full download. Invalid
differential results are discarded before retrying the full artifact.

The macOS packager signs with 4 KiB pages on both ARM runners so the same
Electron framework has a consistent signature layout. When building the macOS
update ZIP, the packager resets the DEFLATE dictionary
at each packed ASAR file boundary and every 256 KiB within a file. It copies the
other compressed ZIP entries and generates the blockmap and feed digest from the
final ZIP. The signed application is byte-identical after extraction.

The installer workflow runs `scripts/verify-update-delta.mjs` against the deployed
release for its platform and architecture. It reports requested archive bytes and
range count, reconstructs the target and checks its SHA-512. On macOS it also
compares a recompressed previous ZIP when its original layout differs, verifies
the reconstructed app signature and launches it with a temporary profile.

Network interruptions preserve a target-bound partial file and resume on the
next automatic check, including after restarting the app. Native pending-directory
cleanup cannot remove this resume cache. A server ignoring Range restarts the
full download. Cache cleanup preserves the running version and the ready installer while a
replacement downloads. macOS removes older versions after successful installation. When the feed
still describes the installed version, existing verified ZIPs, NSIS cached
installers and installed AppImages can seed the differential base without
downloading the installer again. Missing bases require one complete download.

Complete installers and existing feed fields remain available to existing
clients. Linux retains its embedded blockmap for existing AppImage updaters and
adds a sidecar for the shared downloader. Release validation requires sidecars
for both macOS ZIPs, the Windows EXE and Linux AppImage; deployment checks each
public byte-range response. Run `npm run test:updates-native` for actual Electron
transport through all three download handlers, update UI and physical ASAR cleanup
acceptance. It exercises download handlers without launching platform installers.

The first update-capable release must be installed manually on clients that
predate this updater. Subsequent versions use the in-app flow. Login cookies,
projects and MCP settings stay in the existing user-data directory. macOS install
diagnostics are under `Plasmic Desktop/updates/install.log`. For isolated acceptance
runs, `PLASMIC_DESKTOP_PROFILE` selects a separate application-data directory.

The application is named **Plasmic**. Its local data remains in
`Plasmic Desktop` under the OS application-data directory, including login
cookies, image-service settings and MCP preferences.

Application icons live in `assets/`: `icon.png` is the 1024px master and Linux
window icon, `icon.icns` is the macOS bundle icon, and `icon.ico` is the Windows
executable/window icon. All macOS launches explicitly set the Dock icon.
Packaging embeds the platform icon; see `assets/README.md` for the design source.

## Runtime

Each stdio MCP client starts the native Go bridge in `mcp/`, without a Node runtime
or GUI subprocess. `npm run build:mcp` embeds tool contracts and descriptions from
`src/mcp-contract.cjs`, bootstrap instructions, styles and package configuration;
those registrations remain the source of truth. The build emits a standalone
executable and `LICENSES.mcp.txt` under `mcp-bin/<platform>-<arch>/` for packaging.
Installed clients do not need Go or Node. MCP initialization and tool discovery
work while Desktop is closed. The first tool requiring Desktop opens an authenticated
local socket and registers that client's identity. Desktop shutdown or crash closes
the internal session; the bridge keeps STDIO open and reconnects on the next tool
call, without polling or restarting the client. Calls while Desktop is unavailable
return `DESKTOP_UNAVAILABLE` with `operationExecuted:false`. A transport failure
after sending a command returns `DESKTOP_CONNECTION_LOST` with
`operationExecuted:null`: the operation may have run and is never automatically
replayed. The bridge does not launch Desktop. Closing a window into Dynamic Island
keeps Desktop and MCP available; closing the client's STDIO releases its session
and exits the bridge.

An explicit quit received during a window close runs after that close completes,
including a transition to Dynamic Island. It still protects local drafts, and
cancelling draft protection cancels the exit. Quit preserves the last display mode.

The macOS bundle's native executable dispatches `--mcp` directly to the Go bridge
before loading Electron or registering with LaunchServices. GUI launches call
ElectronMain from the bundled framework at the same executable path. Packaging
compiles this entry for the target architecture and Electron's minimum macOS
version before applying production fuses and signing the application.

Tool argument validators compile on first use. Large result snapshots remain
connection-local and readable across Desktop restarts, with a limit of 16 retained
results and a 64 MiB budget (a single oversized result is retained). Each snapshot
expires after ten minutes without a `read_result` access; reading renews its lease.
Expiry releases the cached data even when no new requests arrive, and closing the
MCP connection clears all snapshots. Expired results require a fresh source read;
never repeat a successful mutation to recover a receipt.

Startup checks the saved project's access before restoring its route and viewport.
Unavailable projects are removed from the saved history and open the dashboard.
Expired login sessions keep their saved route for sign-in continuation; network
or server failures open the dashboard without deleting history.

The application's persistent Electron session handles the two existing HTTPS
origins. Studio routes resolve to local `index.html`; static URLs, canvas scripts
and workers resolve inside the packaged renderer. API requests are forwarded
with Chromium's network stack and the same session cookies, method, headers and
body. Real-time WebSockets retain their NAS URL. This preserves origin checks
and the cross-origin Studio/Canvas split without disabling web security.

The renderer has no Node access; sandbox and context isolation remain enabled.
External navigation opens the system browser. Internal preview popups share the
same asset handler and authenticated session. Remote custom project hosts are
still remote, because their code is not part of this application bundle.

Sign-in uses the Shiguang account system. An unauthenticated window first displays
a sign-in page. Only clicking **Sign in with Shiguang** starts authorization and
opens `https://shiguanglab.com/oauth/authorize` in the system browser for
`plasmicapp`. S256 PKCE and random state bind authorization to the running app.
The client requests `web:session offline_access`. Its registered device session
policy expires after 30 days without use. The main process writes the rotating
refresh credential directly to `device-session.json` in its user-data directory
(`~/Library/Application Support/Plasmic Desktop/` on macOS). The file is plaintext,
uses mode `0600` on POSIX, and is replaced atomically when the credential rotates.
It is independent of the application version and signing certificate, so updates
reuse it. Desktop does not use the OS keychain or a system keyring for sign-in.
Access tokens remain in memory. The old encrypted `device-credentials` file is
not read or decrypted; existing Cookie sessions remain available, but a user
with only an expired session and an old encrypted credential must sign in once
to establish the JSON credential. Explicit sign-out or server-side authorization
expiry still ends the session. Opening or interacting with the App restores its short-lived
IAM cookie when needed. Background work can restore short cookies without
extending device authorization,
and no keep-alive timer runs while the App is closed or idle.
Native account and management requests, including Dynamic Island account polling,
use the same session-restoring protocol handler as renderer API requests.
Polling does not count as user activity or extend the device inactivity deadline.
`npm run test:auth-session` verifies this path in an isolated Electron session,
including repeated cookie expiry, concurrent requests, credential rotation and
revoked device authorization.
`npm run test:session-lifecycle` on macOS builds two isolated app versions with
different code hashes and Cookie encryption disabled. It exercises first launch,
PKCE login, restart with expired cookies, the real download/install/relaunch
updater, refresh-token rotation, and sign-out. IAM responses are supplied by a
local fixture; the test rejects any Electron secure-storage access. Reports are
written to `desktop-report/session-lifecycle/`, and macOS Actions runs the check
before packaging installers.
When a Studio API returns 401, Desktop checks IAM's `/api/auth/session`.
For an active user, a confirmed unauthenticated session first attempts silent
restoration and retries the failed request without navigating the editor. Only
when device authorization is absent or rejected does it open the sign-in page, preserving
the current route, query and hash for return after login. Concurrent failures share
one check. Resource permission errors and failed session checks retain their normal
error behavior. The sign-in page does not start browser authorization automatically.
Login navigation stops an unfinished page load before loading the sign-in page.
Startup waits for this replacement navigation, and workspace restoration cannot
replace it with the dashboard.
The registered HTTPS callback is `https://shiguanglab.com/auth/apps/plasmicapp/callback`.
Website displays the registered app's logo and automatically requests
`plasmic-desktop://oauth/callback`, with an **Open Plasmic Desktop** button as a fallback.
That link carries only the single-use code and state. The main process accepts a
callback only for its matching pending login, exchanges the code with its in-memory
PKCE verifier and consumes a one-use IAM web-session ticket. IAM sets its shared
HttpOnly cookie in Electron, then the app returns to the requested design.
The public page confirms browser authorization; the app reports whether session
establishment succeeded. Cancelling ends the pending request; retrying starts a new one.
The refresh credential stays in the main process and encrypted storage; it is
never exposed to the renderer. Account management opens the central `/account`
page. Sign-out revokes the device authorization, clears its cookie and removes
the saved refresh credential. The browser SSO session remains independent.

The NAS gateway and auth-service must use the corresponding unified-authentication
release. Register the Desktop OAuth client, `plasmic:access` entitlement and Studio
return origin as described in [deployment configuration](../deploy/README.md#shiguang-unified-authentication).

The desktop honors the OS proxy by default. When launched from a terminal,
`HTTPS_PROXY` / `HTTP_PROXY` and `NO_PROXY` can explicitly configure its proxy. The desktop exposes a native stdio MCP server backed by the active editor. No
Chrome DevTools connection is needed.

Local files remove frontend download latency, but project loading and saves
still depend on NAS response time and the editor still performs its normal
initialization work. This is not an offline editor.

## Desktop verification

```sh
npm test
# On the current computer; the private env file contains an IAM-issued SG_SESSION:
PLASMIC_ENV_FILE=/absolute/path/to/acceptance.env \
PLASMIC_REPORT_DIR=/tmp/plasmic-desktop-report \
npm run test:smoke
```

The smoke test reads existing acceptance-project data, verifies a real NAS
login, locally served Studio/canvas resources, validation and save/reload, and
an offline static asset. It never writes credentials or session cookies to its
report. The desktop application runs on the current computer; only its API
backend runs on the NAS. Test profiles are isolated from the normal app profile.

Packaged applications disable DevTools, Chromium remote debugging, Node inspector
arguments, `NODE_OPTIONS` injection and `ELECTRON_RUN_AS_NODE`. Development runs
retain debugging. AI clients use the registered MCP tools through `--mcp`.
On macOS, `npm run test:runtime-security` builds an isolated fixture to verify the
packaged restrictions and MCP startup. `npm run test:session-lifecycle` verifies
download, replacement, restart and cleanup without a remote debugging port.

## MCP

### Display modes

Closing the main window offers **Switch to Dynamic Island**, **Quit Plasmic** or **Cancel**, with **Remember this choice** checked by default. Startup, including restart after an update, restores the last display mode independently of the remembered closing action. On macOS, Dynamic Island hides the app's Dock icon; returning to the main window or fullscreen restores it. App activation and reopening the running app preserve the island. Change this preference under **View → When closing the main window**; choosing **Ask every time** restores the close dialog. Explicit Quit still exits the app.

The island hides the main window while its editor, native Preview and MCP remain running. Right-click the capsule or card for Show main window, Exit Dynamic Island mode and Quit application. Show main window switches to the standard window and hides the island, retaining the remembered closing preference. Closing the main window follows that preference. Exit Dynamic Island mode restores the standard window and clears a remembered island closing preference back to Ask every time. Quit application uses the normal shutdown flow. The floating surface has no window/mode icon. **View → Display mode** remains a secondary entry for Standard window, Full screen and Dynamic Island. The floating position is remembered locally. Update state is shared with the standard window. A download button appears at the capsule tail or in the card header, with the download percentage shown on hover. Clicking it, or Check for Updates… in the context menu, opens an update confirmation within the same 360 × 144 card. Background checks, downloads and completion never expand the island or reveal the main window. The pane stays open until dismissed; Later keeps the download ready. Switching modes reuses the same download. Installation drains running/queued MCP calls, rejects new calls until restart, exits Preview and saves first. A failed installation releases that call gate. The visible main window continues to use its full update dialog.

The island starts as a compact capsule. Every tool invocation through the Desktop dispatcher expands the card, including state queries. Queued and concurrent calls keep it open; after the last call finishes (success or failure), it automatically collapses after ten minutes without another call. Pointer hover also expands it and prevents expiry from collapsing it under the cursor. Leaving collapses it after a 350 ms grace period, even during a call or its idle lease; existing calls, their results and internal refreshes cannot reopen it. Hover can still temporarily open it, and the next new tool invocation restores automatic expansion. Hover does not renew the MCP idle timer. Internal metadata polling and captures do not count as calls. Page changes, loading and task-status metadata never independently choose the shape. Editing and native in-app Preview provide the current canvas; other Studio pages replace the canvas with account information and accessible-resource counts. Loading clears old pixels and shows a loading placeholder. Idle capsules show the current page/canvas name with save state or Preview, or the account name with accessible project count; loading, signed-out and statistics failures have explicit labels. The card identifies real read/write/Preview operations separately from idle Canvas/Preview/Account context. The capsule retains actual operation/task name, execution/result/error state, activity indicator and queued count; its tooltip includes the resource name, actual stage and error. Successful results briefly acknowledge completion; failures remain until a meaningful operation replaces them. The capsule handle opens the same context menu and also supports dragging. Read/write stages and actual errors come from the Desktop dispatcher; `report_task` adds the caller's actual task/stage and optional known plan. No tool-count progress is inferred.

Account cards show the authenticated account, current organization/workspace and organization, workspace and project totals. The existing self, app-context and all-project APIs supply the data; totals cover resources available to that account, independently of the current route. Internal reads are cached for 30 seconds and never enter MCP dispatch or renew the expansion lease. Navigation bypasses the summary interval and shares its pending task. Native account UI and drafts use one main-process identity verifier. A server-verified identity is held in memory for at most 30 seconds, after session preparation; new-document navigation expires completed verification, while in-document canvas routes reuse it. Cookie changes, login, logout and device revocation invalidate it and reject late results. Draft handles must reauthorize after those changes: the same account can continue editing, while a replacement account is rejected. Unchanged authorized draft sessions still read and write locally without network requests. Successful resource creation refreshes totals. Authentication-cookie changes clear the old identity and counts immediately; late requests cannot restore them. Signed-out, loading and failed reads hide counts rather than displaying zeros. The header combines organization and workspace names and shows the username on the right. Accessible organization/workspace/project totals occupy the left column; the selected workspace’s project and effective-user counts occupy the right column. Permission counts remain unavailable when the API omits inherited grants. Active tasks retain statistics and show their current operation in the footer. Signed-out cards provide one inline sign-in action.

The readonly mirror starts with a complete current-arena overview, including offscreen artboards, with a 16 CSS-pixel outer margin. A read, write or navigation operation with one unambiguous page/frame target fits that entire artboard into the image; element targets highlight the node without cropping the page. Explicit frame identity takes priority; component targets with multiple responsive artboards use the matching active frame, or fall back to overview when ambiguous. Whole-canvas and multi-page operations use the full overview. Concurrent calls targeting different pages also use overview; a remaining single-page call can regain focus. Completed calls retain the last scope for inspection. Metadata queries, saves and internal polling do not change it. Collapsing, reopening or releasing capture resources preserves the last display scope. Project/arena changes reset to overview; new targeted calls can select another page. Unresolved targets use overview. Neither mode clips artboards to the editor viewport. It preserves original artboard viewports, backgrounds, spacing and offsets independently of editor pan and zoom. Sanitized copies of the live artboard DOM render in one reusable hidden surface; editor panels, structure trees, selection handles and floating toolbars are excluded. Static copies retain input values, scroll positions and Canvas pixels, remove authored scripts and editor-only elements, and reuse the export renderer. During scroll-container content editing, the mirror retains the current expanded frame dimensions and its explicitly marked content-isolation stylesheet, while excluding other editor styles and controls. Entering, switching targets and exiting invalidate the image through live geometry/DOM changes without writing the model; normal exports continue to omit the temporary isolation stylesheet. While expanded, an ephemeral rendering target lets the required current-arena artboards render outside the editor viewport: all for overview, or the selected frame for page focus. The image waits for those artboards to be render-ready. Refreshes never invoke screenshot tools or modify selection, zoom, pan or model state. The last compressed image stays cached in memory when collapsed and is displayed immediately on reopening. Polls inspect scene geometry, the model change counter and document-local visual revisions; unchanged static views do not clone DOM or recreate the hidden renderer. DOM changes, input, scrolling, asset/font loading and Preview viewport changes invalidate the image; changes settle for 150 ms before refreshing the same scope. Editor-only overlays, pan/zoom, save metadata and operation feedback do not regenerate pixels. Canvas/video and running animations retain low-frequency refreshes. Feedback geometry updates independently over cached pixels. Collapsing or leaving island mode cancels pending captures and releases the hidden surface and rendering flag. Native Preview retains its current complete runtime viewport. Contain sizing preserves aspect ratio. Page/session changes clear the previous image; a failed capture of the same view labels its last image as Previous frame. The expanded card uses a fixed 360 × 144 layout across canvas, account and update states. The header combines project and page/canvas names and places the username on the right. The main area has a wider left column and a fixed 144 px right column. Canvas previews use a contained 144 × 81 image (16:9); page, component and artboard totals remain vertically centered on the left. Without a canvas, custom-canvas, image and library counts appear on the left, with page/component counts on the right. Preview shows its actual viewport dimensions. Counts exclude registered code components and internal frame components. Native model metadata supplies these values without extra read tools; loading clears previous values. Theme and language remain in the lower-left corner. The lower-right corner shows the actual operation/stage or save state, with an explicit known step count and no repeated queue count. Errors and blockers show a brief label with an accessible detail tooltip. The capsule tooltip retains queue, concurrency, target and error information. Writes report Changes applied; only explicit successful saves report Saved.

Interactive canvas supports model reads, writes, atomic batches, target selection, undo and save without switching back to design editing. Automatic target presentation is a best-effort background task; model execution and MCP responses do not wait for rendering or visibility. Its optional presentation receipt uses reason pending and visible null, which is advisory rather than a blocker or a request to retry. Failed or expired presentation does not fail or roll back successful model work; newer targets cancel previous requests. Targeted operations keep the shared temporary selection reveals for Tabs, overlays and hidden regions; they do not persist display overrides or invoke business callbacks. Real canvas inputs still invoke normal handlers. Effective edit permission, protected-branch and current-revision checks apply in both canvas modes. Native/external Preview remains read-only for model writes.

The island also mirrors interactive canvas artboards and shows their read/write feedback. It uses canvas frame/model identities and live runtime refs, independently of the native Preview container. Switching modes or closing interactive canvas or native Preview retires the previous feedback through the same lifecycle as operation completion: the current scan or pulse finishes, then its result fades. The original mirror pixels and geometry stay together until that exit completes; only then does the island apply the latest view, without carrying old feedback into it. Reduced motion clears retiring feedback immediately.

The island draws readable feedback over the contained image using real operation targets: model UUIDs, frame identities and native Preview refs. Reads scan the inspected view or node; writes and interactions highlight their targets in the fitted artboards. Untargeted reads scan the overview or Preview viewport. Missing targets, dependency reads, failed calls and stale images do not produce target highlights. Running feedback follows the actual call; successful calls briefly acknowledge completion and then stop. Task reports alone never start scans. Geometry reads do not mutate or save the design, and reduced-motion mode uses static outlines.

Run `npm run test:island` for isolated native window, hidden capture, stdio MCP activity, ten-minute expiry, native hover, canvas route gating and mode-transition acceptance. Its deterministic editor is a fixture; full Studio acceptance requires a signed-in backend session.
Run `npm run test:island-feedback` for real CSS animation timing across mode switches, interactive/Preview closure and write-feedback retirement.
Run `npm run test:close-mode` for real main-window close, remembered choices and cold/warm reopen acceptance across separate Electron processes.

Choose **AI → MCP** in the desktop menu to open the local Electron modal window.
Its header stays fixed while the settings body scrolls. Enable a client
to register Plasmic automatically; disable it to remove its Plasmic entry.
Selections are saved and reapplied at startup. Restart or refresh the client
after changing its configuration. Other servers are preserved, and conflicting
entries are reported without being overwritten. Claude Code, Codex, Gemini,
Antigravity 2.0, OpenCode, Kiro, DeepSeek Harness, Cursor, Windsurf, VS Code, Qoder, Qoder CN, Qwen Code CLI, WorkBuddy, Factory Droid CLI, GitHub Copilot CLI, Cline, Cline CLI, Zed, Goose CLI, and Claude Desktop are supported (Claude Desktop
on macOS and Windows). Detected clients (as well as configured or errored ones) appear first in the dialog. The dialog also provides a copyable JSON configuration
for other MCP clients. Start the desktop and sign in before using editor tools.
Registered clients launch the bundled `plasmic-mcp` executable directly; it runs
the stdio transport without Electron or a system Node installation. The GUI owns
the editor and authenticates the transport over local RPC. Selected managed
configurations are refreshed on application startup. The application `--mcp`
command also remains available; on Windows that command retains its Electron
process, so use the generated helper configuration for the smaller runtime.
The configuration uses an absolute executable path, so copy it again after
moving the application. Development `npm start` builds the helper automatically;
run `npm run build:mcp` before launching native MCP tests directly. Packaging
builds the target helper, verifies the pinned Node download checksum, and ships
its Node license. The helper ignores `NODE_OPTIONS` and does not expose Node
evaluation or inspector launch arguments.

Failed tool calls set `isError:true`; the JSON in `content[0].text` is
`{ "msg": "Tool call failed.", "detail": { "message": "Original exception" } }`.
Show the short `msg` in user-facing feedback. Inspect `detail` for the original
message, name, stack, cause, error code, execution status, context and recovery
steps when available. These diagnostic fields belong inside `detail`.
If `detail.__type` is `ResultReference`, retrieve it with
`read_result({resultId: detail.resultId})` and follow its pagination before
choosing recovery or retry. Retry a mutation only when
`detail.operationExecuted === false` or readback confirms its outcome.
The server also publishes these rules in MCP initialization `instructions`, so
AI clients receive the error contract when connecting. See the
[context and recovery contract](../ai/plasmic/references/desktop-context.md)
for a complete example.

The server provides these tools:

| Tool                                                      | Function                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `get_app_state` | Compact status/buildId; view:tools lists operations, toolNames selects contracts, schemaView:full adds public output schemas |
| `get_build_info` / `get_image_service_status` / `get_editor_view` | Explicit build provenance, image-service availability and editor viewport reads |
| `get_org` / `list_orgs`                                   | Read an organization by ID or list accessible organizations with an optional name query                   |
| `create_org` / `open_org`                                 | Create an organization or open its dashboard                                                              |
| `create_workspace` / `list_workspaces` / `open_workspace` | Create, list or open workspaces; lists can be scoped to an organization                                   |
| `get_workspace` / `get_project`                          | Read a resource by ID, returning only identity and parent information                                    |
| `create_project`                                          | Create an empty project in a workspace or the account's personal workspace                                |
| `rename_project` / `move_project` / `clone_project`       | Rename, move to a workspace, or copy a project using platform permissions                                 |
| `list_projects` / `open_design`                           | List accessible NAS projects, optionally in a workspace, and open a design                                |
| `read_skill` / `get_style`                                | Editing workflow and local palette/spacing presets                                                        |
| `execute` / `execute_batch`                               | Validated edits; a batch rolls back completely on failure and is one undo step                            |
| `read_result` | Read retained JSON/SVG/HTML results by path and pagination without rerunning operations |
| `snapshot_layout`                                         | Rendered desktop/mobile geometry and image load status                                                    |
| `get_screenshot`                                          | Clean static artboard WebP preview; `fullContent: true` captures expanded scroll content; `fullResolution` requests lossless pixels; `mode: "workspace"` captures the editor                                        |
| `import_image` / `read_image`                             | Import a local raster into NAS and read design image pixels                                               |
| `export_design` / `export_pages`                          | Static exports and ordered multi-page PDF                                                                 |
| `export_code`                                             | Editable React/TypeScript/CSS from NAS codegen                                                            |
| `capture_browser` / `reference_browser`                   | External reference WebP/DOM and read-only isolated browser CDP                                             |
| `import_reference`                                      | Explicit editable/raster import into an independent artboard                                                |
| `design_reference`                                      | Read-only Pen MCP frame layout, children and source screenshots                                              |
| `preview`                                               | Authenticated native Preview snapshots, user interactions and DOM assertions                                 |
| `search_stock_images`                                     | Commons images with license/source/attribution metadata                                                   |
| `vectorize_image`                                         | Local raster tracing to SVG paths                                                                         |
| `make_vector`                                             | SVG paths and union/intersection/subtraction/xor geometry                                                 |
| `generate_image`                                          | Configured Images generation/edit/background service                                                      |

Organization tools use `orgId`; the platform stores organizations as Teams and
returns team/teams identities only. Queries and creation whitelist identities,
hierarchy. No permissions, members, billing,
configuration, credentials or full-detail bypass is returned.
`list_orgs` accepts an optional `query` for
case-insensitive name matching. `create_org` requires `name`; the platform also
creates the organization's default workspace.

`create_workspace` requires `orgId` and `name`, with optional `description`.
`list_workspaces` accepts optional `orgId`; omitting it lists all accessible
workspaces. `open_workspace` requires `workspaceId`. Workspace creation reports
plan restrictions as errors even when the API returns HTTP 200.

Resolve the design target as Team → Workspace → Project. Look up requested names
or IDs in each selected parent's scope and reuse a unique match. If an item is
missing or ambiguous, show the scoped list for selection or authorized creation.
`list_projects({workspaceId})` lists only that Workspace's projects; omitting
the ID lists all accessible projects. Resolve the Project before `open_design`,
then verify its identity, readiness and edit permission before design writes.

`create_project` requires `name`, with optional `workspaceId`, and creates a
private project. Without a workspace ID, the platform uses the account's
personal workspace. It returns project identity; call `open_design` with
`project.id` to open the editor. Creation and query tools do not navigate or
save the active design. `get_project({projectId})` uses an ID-scoped project
query without loading design content; `get_workspace({workspaceId})` returns
the workspace identity and its parent team.

`rename_project({projectId, name})` changes the project name.
`move_project({projectId, workspaceId})` requires an explicit destination ID,
including when moving to the personal workspace. It reuses the platform's
transaction, source/destination permissions, transfer restrictions, plan checks
and application authentication migration. Plan restrictions are errors even
on HTTP 200. Both tools return the updated project identity.

`clone_project({projectId, name?, workspaceId?})` copies the saved main branch
and reads back the new project's identity and actual parent IDs. Omitting the
workspace uses the personal workspace; omitting the name uses the platform's
copy name. It never opens the copy. If the source is currently open and
editable, it saves that editor first; this includes the current branch, while
the copy is still made from the saved main branch.

All three project mutations save the target first when it is the current
editable project. Failed saves or unavailable editor models block the
mutation. Rename and move reload that same editor after success to refresh
its metadata and permissions; they preserve a dashboard or different project
the user navigated to during the operation. Mutating another project does not
save or navigate the active editor. Errors retain `operationExecuted`: false
before a mutation or after a plan rollback, true after a committed response,
and null when a transport failure leaves the outcome unknown. Use the returned
read-only recovery call to check the outcome before retrying. A failed copy
readback retains the new project ID in its recovery call.

`open_org` and `open_workspace` check access before
saving the active editable design and opening their dashboard; a failed save
prevents navigation. All management tools use the signed-in Desktop session
and the platform's existing permission checks.

`get_app_state` supplies readiness, target/session/model identity, selection,
active operations and a buildId. view:tools lists operations; toolNames selects
input contracts without unrelated status. executeBatch discovery points to the
existing execute_batch envelope; read constituent contracts. schemaView:full
retains complete operation inputs and public output schemas. get_build_info
provides full provenance, get_image_service_status configured/model, and
get_editor_view a view snapshot for restoreEditorView. Public getEditorContext
excludes import destinations and viewport persistence; native UI persistence
and browser import flows retain their internal context.

Native read/queryElements tree projections contain structural node identities,
children and named slot references, without property values/styles/text. Component
tree reads expose tree and rootElementUuid. `view:"properties"` reads the target
node's values (the root for a component target); propNames limits instance values,
fields selects styles/attributes/text. Registered contract.props remains separate.
Inherited nodes retain editable:false and source slot identity. Full reads keep
canonical markup, rich text, expressions and interactions. Project dependencies
remain identity/version references; read each via fromProject; the verifier requests only Project identity,
components, canvases, pageFrames and devicePresets, while preserving complete Pages
and layouts in evidence files.

`execute` supports `identify`, `read`, `listLibraries`, `getLibrary`,
`searchLibraryComponents`, `reviewComponentReuse`, `installLibrary`, `upgradeLibrary`, `createComponent`, `insertHtml`,
`changeElement`, `deleteElement`, `createState`, `createInteraction`,
`createStyleToken`, `copyElement`, `moveElement`, `queryElements`,
`updateState`, `deleteState`, `updateStyleToken`, `deleteStyleToken`,
`createVariantGroup`, `createVariant`, `createGlobalVariantGroup`,
`createGlobalVariant`, `createBreakpoint`, `deleteComponent`,
`readVector`, `updateVector`, `createCanvas`, `createArtboard`,
`findEmptySpace`, `navigateCanvas`,
`navigate`, `scrollElementIntoView`, `validate`, `save` and `undo`. Read the schemas in
`get_app_state` and component/slot contracts from `execute` → `read` before
editing. New pages and component definitions are created with `createComponent`;
new elements and registered Ant Design 6 instances are inserted with `insertHtml`.
Call `validate`, inspect a screenshot and then `save`. Changes persist through the
NAS API and remain editable in Studio.

For component libraries, `listLibraries` searches the visible store by name/code
name/category and lists installed versions. `searchLibraryComponents` searches
latest published components before installation and reports any libraries it
could not read. Both return exact project IDs for `installLibrary`; use
`getLibrary` for one publication's component inventory, dependencies and update
availability, and `upgradeLibrary` for installed projects. Queries use authenticated
reads in an isolated bundler, honor hidden catalog entries and do not install or
execute library code. Installation loads registrations; save explicitly and read
the installed `fromProject` component contracts before composition.

Component reuse advisories report `indexing` while vectors are being prepared;
their results are provisional. `issues` distinguishes runtime failure, missing
registrations, stale model reads and output/region limits. A returned `retry`
contains a read-only MCP call and delay: execute it instead of repeating the
successful design mutation. `reviewComponentReuse` reads up to five current
component/element targets, retries failed runtime preparation, and preserves
completed-advisory deduplication. Skipped checks report the last known index
coverage, or `null` when it has not been measured.

Candidates expose separate `similarity`, `keywordScore` and fused `rankScore`;
these are retrieval signals, not probabilities of behavioral equivalence.
Required parent candidates are retained within the three-candidate budget and
identified by `requiredBy`; an existing matching ancestor satisfies that dependency.
Contract summaries prioritize requested fields and registration order, report
`truncated`, and never replace reading the full live contract before composition.
The authenticated NAS project endpoint builds the visible catalogue index, runs
BM25 and embedding search, and ranks candidates. Desktop caches completed
candidate lists by account, project, catalogue version and purpose. Region
filtering and parent selection run on each edit, including cache hits.

Installation and upgrades wait for registrations to load. Failed downloads and
registration loads reject without blocking the next retry. A version change
replaces that library's registrations in each destination window while preserving
other libraries; failed registration restores the previous entries. Undo reloads
the selected previous version in Studio metadata, canvas and Preview.

DeepSeek Harness uses its Desktop profile at `$DSH_HOME/profiles/desktop/cordis.patch.yml` (default `~/.dsh`). The switch inserts/removes only the `plasmic-desktop` instance of `@deepseek-ai/dsh-mcp-client`, preserving other patches, comments and unevaluated `!!js` expressions. It does not configure CLI profiles such as headless/web. DSH profile hot reload loads the plugin; verify actual tools in the current session, or reopen the session if its tool inventory has not refreshed.

The stdio process forwards commands to a local Unix socket (Windows named pipe).
Configure the stdio server in each Agent client and restart its session; another client’s registration does not expose tools to that session. Native MCP supplies schemas through `tools/list`. Script RPC uses `{token,method,input}`: `method` is a top-level tool such as `list_orgs`, `create_project` or `open_design`. Only native editor operations such as `read` and `save` use `method:execute` with `input:{name,input}`. Misplaced tool names return `INVALID_TOOL_ROUTE` and an unexecuted corrected call before editor-context checks; no automatic rerouting occurs. See [Agent transports and routing](../ai/plasmic/references/desktop-transports.md).
A random token and owner-only files in the Electron user-data directory protect
that connection. Editing commands run serially through the sandboxed preload and the
existing `PLASMIC_AI_TOOLS` transaction API. Read-only canvas inspection uses
fixed DOM code; exports render sanitized snapshots in isolated windows. Clients cannot evaluate arbitrary JavaScript in the Studio renderer. The isolated reference browser exposes restricted CDP domains and shares no Studio session or preload. Runtime prototype
interaction code is supported only by the validated createInteraction contract. Do not share the user-data directory or `mcp-connection.json`.

For inspection timeout diagnosis, run `node desktop/scripts/diagnose-inspection.cjs --profile /absolute/path/to/user-data --project-id PROJECT_ID --output /absolute/path/to/new-report-directory --rounds 3` from the repository root with the intended project already open. It records stage durations for direct targeted snapshots and immediate snapshots after navigation, with and without component targeting. It temporarily navigates pages and restores the editor view; it never saves or switches projects. Use an idle editor and retain `report.json`, including any failing stage, before changing retry/readiness behavior. A successful probe does not establish that intermittent timeouts cannot occur.

For a development checkout, the copied configuration uses the local Electron
binary and the `desktop` directory as its first argument. Keep that GUI instance
running while calling tools. To run the end-to-end MCP acceptance test on the
current computer using an already authenticated, isolated acceptance profile:
Set `PLASMIC_TEST_PROJECT_ID` and `PLASMIC_TEST_COMPONENT_PROJECT_ID` to an editable
acceptance project and its imported Ant Design 6 catalog. The test creates a new page.

```sh
PLASMIC_DESKTOP_PROFILE=/absolute/path/to/acceptance-profile npm run test:mcp
```

This test connects through the actual stdio MCP transport, lists/opens a project,
creates an Ant Design 6 page, reads and modifies it, validates and saves it,
captures a WebP, reloads it from the NAS, and checks rejection of arbitrary code.
It adds a uniquely named page to the acceptance project. Reports and screenshots
are written to `PLASMIC_REPORT_DIR` (default `/tmp/plasmic-desktop-mcp-report`).

`pnpm run test:preview-navigation` runs an isolated Electron regression against a
local fixture server. It verifies recovery after navigation to a missing route
and a renderer Promise that never settles: Preview reaches its 30-second runtime
deadline, then queued close and read commands complete. It uses no NAS project or
credentials. Set `PLASMIC_REPORT_DIR` to retain its JSON result.

On macOS the GUI bundle starts with `LSUIElement:true`; only the GUI process
holding the single instance lock promotes itself to a regular app.
`pnpm run test:macos-activation` builds the MCP bridge and a signed, isolated
application with the production native entry and GUI lifecycle handlers. Three
MCP clients remain connected through window close, quit, and `app.relaunch()`.
The test opens and reopens via LaunchServices (the Finder/Dock path, without
`open -n`), verifies that transports never register as application instances,
and checks missing-helper failure and stdin EOF cleanup. It uses a unique bundle
identifier and private profile without touching the installed App.
`PLASMIC_REPORT_DIR` retains the trace.

`pnpm run test:mcp-lifecycle` starts an isolated GUI with three independent MCP
clients whose stdin remains open. It verifies offline MCP initialization, rejection
of Desktop-dependent tools while closed, survival of normal quit and GUI crash,
reconnection through the same bridge processes after restarting Desktop, and bridge
exit on stdin EOF. It uses local fixtures without NAS or design edits.

`npm run test:desktop-lifecycle` exercises fatal locale initialization, page load
and error dialog failures, lock release across restarts, ordinary quit, closing to Dynamic
Island and reopening in that same mode, explicit quit during a pending window
close, and cancellation of draft protection. `node --test tests/mcp-stdio.test.cjs`
checks that native helpers exit on stdin EOF or termination even with stdout
blocked. Go transport tests additionally cover a single blocked large response
and a failed output stream.

On macOS, after `npm run build:mcp`, run
`node tests/performance/mcp-bridge.cjs /absolute/path/to/baseline/plasmic-mcp /tmp/mcp-footprint.json`
from `desktop` to compare a saved helper with the current build. It samples ten
fresh processes per binary against an isolated local
RPC fixture, recording physical footprint, RSS, discovery time, first-call latency
and raw/gzip executable sizes. It also measures eleven simultaneous connections
for 30 seconds, with nine idle and two reading. This is a fixture workload, not
long-running live design usage. Keep builds and other performance tests stopped
during measurement. `node tests/mcp-parity.cjs /absolute/path/to/node-baseline/plasmic-mcp /tmp/mcp-parity.json`
compares tool contracts, handshake negotiation, paged outputs and errors against a
saved optimized Node executable. `npm test` rebuilds the Go helper and runs both
Go unit tests and the existing JavaScript client regressions against it.

Screenshots and exports clone the rendered canvas into an isolated window with
scripting disabled and empty slot placeholders removed. They wait for fonts and
images with bounded timeouts. Use an existing artboard width for responsive
validation: resizing a static snapshot does not re-evaluate Studio variants.
HTML exports retain asset links and do not include live interactions or React
source. Imports convert raster images to PNG and do not preserve animation.

Install the unified [Plasmic skill and CLI](../ai/plasmic/README.md) for product
prototyping and development code generation. Each task resolves current NAS resources;
`read_skill` supplies this bootstrap entry point. Repository numeric tags publish the CLI to npm; publish its matching resource bundle to GitHub Release.
The same numeric tag selects native installers and the static release image when Desktop needs publishing.

See [MCP guide](../ai/plasmic/references/desktop-mcp.md) for exact sequencing and current limitations, and
[MCP capability status](MCP-CAPABILITIES.md) for acceptance evidence and the Pen
comparison. Full Pen MCP parity is not implemented.

## Image service

Create `image-service.json` in the desktop user-data directory (`~/Library/Application Support/Plasmic Desktop` on macOS), with owner-only permissions:

```json
{
  "baseUrl": "https://api.openai.com/v1",
  "model": "YOUR_IMAGE_MODEL",
  "apiKey": "YOUR_KEY"
}
```

The chosen service must implement JSON `/images/generations`, multipart `/images/edits`, and `data[0].b64_json` PNG output. Background removal requires transparency support. `get_image_service_status` reports whether it is configured, without returning credentials. No image service is enabled by default.

Account identity uses a localized signed-in status dot beside the account name; the footer contains the email rather than a repeated sign-in label. Idle account cards also show the currently resolved theme and UI language as read-only metadata; these follow the shared appearance/localization snapshots and yield to account loading and MCP tasks/errors. Account loading uses two aligned rectangular content placeholders with a continuous shimmer, plus a short identity placeholder when needed. Loading is announced accessibly; reduced-motion preferences disable the shimmer. MCP activity retains its task and error display while statistics load.

The signed-out capsule shows Plasmic on the left and a localized Sign in link on the right, and stays compact on hover. Sign in opens the existing browser authorization flow directly. The OAuth callback preserves the current presentation mode; in island mode, the main window stays hidden while the shared session is established and verified account data replaces the link. The closing preference is retained.

### Error diagnostics

Studio shows short localized error categories without a technical details dialog.
Full request/status/stack diagnostics appear in the Web console. Desktop saves
these renderer records in `<profile>/logs/errors.log`, rotating at 5 MiB with one
backup (`errors.log.1`). The default macOS profile is
`~/Library/Application Support/Plasmic Desktop`; `PLASMIC_DESKTOP_PROFILE` overrides
it. Agent-triggered changes and saves return failures to the caller without
showing client error toasts. User-triggered operations retain normal feedback.

Project opening diagnostics are saved to `<profile>/logs/project-open.log`,
rotating at 2 MiB with one backup. A restored project records its access check
as `project-open.preflight`. Each editor navigation then has an `openId` and a
start record. After 10 seconds, the slow record includes completed and pending
requests and renderer stages observed so far. Studio startup errors capture a
snapshot while allowing an in-page retry to continue the same trace. The final
record reports readiness, navigation failure, renderer exit, replacement,
closure, or a two-minute timeout.

Request timings measure the Desktop renderer's view of the request, including
the local protocol handler. Records include HTTP status or Chromium's network
error, local-asset and browser-cache flags, and the gateway request ID when
present in the response. Known routes use templates. External frame requests
record timing and status without the URL. The log excludes URL queries,
fragments, cookies, and bodies. Stage `atMs` and request `startMs` use the
Desktop navigation clock. Stage `startMs` uses the renderer's own clock.

Desktop lifecycle events are saved to `<profile>/logs/lifecycle.log`; independent
MCP helpers write `<profile>/logs/mcp-lifecycle.log`. Each rotates at 2 MiB with one
`.1` backup. Records include UTC time, PID/parent PID, lifecycle event and relevant
mode, exit code or error. GUI events cover startup readiness/failure, single
instance locks and activation, window visibility, queued/cancelled quit, draft
protection and cleanup. MCP events cover startup, Desktop connection loss and
reconnection, stdin EOF, output failure, termination and exit. Logging is best
effort and contains no RPC payloads or command-line arguments. A force kill or
native crash can leave a start record without an exit record. MCP remains alive
while its client keeps stdin open across GUI restarts; once stdin ends, shutdown
cancels in-flight responses without waiting for the client to drain stdout.

Verify file logging with `node --test desktop/tests/error-log.test.cjs` and
`desktop/node_modules/.bin/electron desktop/tests/error-log-native.cjs` from the
repository root.
