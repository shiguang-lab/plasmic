# Desktop media and export

Read only for reference capture, asset creation/editing or file export. Discover exact live tool schemas and configured services; these capabilities do not replace editable model reading or native project coding.

## Raster assets

import_image uploads an explicit absolute local raster file to NAS storage and returns src/width/height. It converts to PNG and does not preserve animation. Use that source in a registered Image component via insertHtml or changeElement. read_image returns a WebP preview (quality 85, maximum long edge 2048, no upscaling; sourceImageSize preserves original dimensions) from an exact image src observed by snapshot_layout with view:"images". Sources not present in the design are rejected. Raster data URLs and authenticated NAS images are supported, up to 10 MiB; vector sources require a screenshot.

## Design export (single, batch, multi-page)

export_design is the single unified export tool for writing rendered artboards or element slices to an absolute outputPath (never overwrites unless overwrite is true). For previews returned directly in memory use get_screenshot; for unmodified library image/SVG files use export_assets.

- Formats: png, jpeg, webp, pdf, svg, and html (HTML is single-target rendered snapshot with scripting disabled, not editable React source).
- Layer options: scale (0.1–16) or scales (multi-scale raster batch), transparent, backgroundColor, quality (1–100), contentsOnly (ignore overlapping layers; default true, false for PDF), includeBoundingBox (include shadows/bleed), colorProfile (same/srgb/display-p3), imageResampling (detailed/basic), svgIdAttribute (default false; preserves referenced defs ids), and svgOutlineText (default true; false keeps editable <text>).
- Multi-target / multi-page export: pass items (1–30 ordered targets) with mergePdf:true (.pdf) to combine pages into one PDF, or zip:true (.zip) to bundle mixed outputs into a ZIP archive. Save editable project data with execute save.

## Capture and vector assets

For prototype work using external website sources, select `--require-capability reference_browser` in [prototype preflight](desktop-transports.md#prototype-preflight); an explicitly requested reference import selects `--require-capability import_reference`, which also checks the browser bridge. Native screenshots and vector authoring do not require these reference bridges. Read-only inspection retains its own workflow.

get_screenshot elementUuid crops visible nodes and returns a WebP preview (quality 85, long edge at most 2048). fullResolution:true returns original-size lossless WebP; sourceImageSize retains original dimensions. reference_browser maintains an isolated external reference page for load/capture/read-only CDP; only the reference page is accessible, never the Studio debugger. capture_browser captures an HTTP(S) reference page or selector as a WebP preview and a reference to sanitized styled HTML; fullResolution:true requests lossless original-size pixels. Read HTML through read_result if needed; import_reference with action editable passes it internally into a separate artboard without exposing it to the agent. make_vector authors SVG paths and boolean geometry, optionally importing an SVG asset; SVG source is returned by reference. SVG assets are replaced as source, not edited as native Studio path nodes.

## Code export

export_code saves its bundle and returns fileCount plus a files reference; read_result pages the complete manifest without exporting again. The skill's [code-generation workflow](workflows/codegen.md) reads models and generates native project code; it does not call export_code.

## Reference and vector result handling

reference_browser returns only its read result; import_reference returns the explicit import receipt; get_state omits history, UI appearance and prior imports. Selection retains its selector and target dimensions; capture/CDP can inspect styles when needed. Import receipts retain created identities and warnings. make_vector returns pathCount, total area and aggregate bounds; its SVG reference preserves all path source. Static geometry is not evidence of Preview behavior. Design presets supply palette/layout values; read existing tokens and registered theme contracts before applying them.

vectorize_image locally traces raster files to SVG assets (at most 1 megapixel, best for flat artwork). search_stock_images returns Commons raster assets with license/source/attribution; preserve those requirements when using an asset. readVector returns an SVG source reference and asset identity through MCP; read_result retrieves the source; updateVector edits sanitized geometry while preserving node/asset IDs (shared asset references update together).

## Generated images

get_image_service_status returns configured/model without credentials. generate_image supports generate/edit/remove_background/replace_background and requires image-service.json (baseUrl/model/apiKey) in user-data. Choose a service supporting the action. Returns a new original PNG plus WebP preview; import_image uploads it. No provider is configured by default.

## Freeform canvas targets

createCanvas/createArtboard create native freeform canvases at real viewport sizes; findEmptySpace finds non-overlapping positions in four directions. Use the resulting frameUuid for targeted snapshots. Use navigateCanvas when the visible editor needs to focus that canvas/frame. Native Studio normalizes canvas origin after placement, so read returned coordinates. Cross-component moves and editing descendants of opaque third-party React components remain governed by Studio component/slot contracts. Report verified behavior and limitations explicitly.
