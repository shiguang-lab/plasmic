# Mobile UI design and strict library isolation

This guide governs all mobile (`phone`) design work. Mobile designs use **one unified authoring mode**: a **custom auto-hug canvas (`widthMode: "hug"`, `heightMode: "hug"`)** containing side-by-side **`375px` drawn mobile frames**, state/variant annotations, frameless local-component/module specs, and SVG flow connectors. Do **not** offer a choice between modes, and do **not** split screens across `MixedArena` artboards for `createConnector`.

## Required mobile library dependency (install Material UI first)

**Hard rule**: Before composing any mobile `375px` frame, check `importedProjects` for a mobile-capable library (`material-ui` or an installed mobile-only library). **Do not start designing without installing the dependency.**

- If `material-ui` (`Material UI`, e.g. catalog `projectId: 6s6zaCj9UsXky6jkxuNpst`) is **not** yet installed in the project, discover its current catalog entry via `listLibraries` / `getLibrary`, install it via `installLibrary`, and read live component contracts (`read` with `fromProject`, `view: "contract"`) **before** authoring `375px` frames.
- Map fitting semantic/interactive widgets inside `375px` frames to registered Material UI components styled via `sx` to match the design (for example `Button`, `Chip`, `Alert`, `List` / `ListItemButton`, `AppBar`, `BottomNavigation`, `Card`, `Dialog`), rather than redrawing available controls with raw HTML `<div>`/`<span>`.
- Reserve native Flex/HTML/SVG/assets for bespoke brand shapes, notched badges/coupons, translucent custom bars, peeking carousels, drawn `9:41` status bar / Home Indicator, and root-level SVG flow connectors + HTML action-label pills.

## Strict PC vs mobile component library isolation

**Hard rule**: Mobile and PC component libraries are strictly isolated. Never mix them.

- **Inside every `375px` mobile frame (or any mobile container with `width <= 500px`)**:
  - **Allowed**: Installed **Material UI** (`plasmic-material-ui-*`), mobile-only component libraries (when installed, e.g. `antd-mobile`, `vant`, `nutui`, `taro`), **custom project components**, icon packs, and native Flex/HTML/SVG/image assets for bespoke visuals.
  - **Strictly forbidden**: Any PC component library registration, including `Overseas` (`plasmic-overseas-*`), `Ant Design v6` (`plasmic-antd6-*`), `Ant Design v5` (`plasmic-antd5-*`), and `React UI` (`plasmic-react-ui-*`). Do not insert PC `Button`, `Input`, `Form`, `Table`, `Card`, `Modal`, `AppShell`, or `SearchForm` inside a `375px` mobile frame.
- **Inside a PC Page or desktop frame**:
  - **Strictly forbidden**: Mobile-only component libraries (`plasmic-antd-mobile-*`, `plasmic-vant-*`, `plasmic-nutui-*`, `plasmic-mobile-*`, `plasmic-taro-*`), except inside an explicitly scoped mobile preview frame (`width <= 500px`).
- **When a project already has PC libraries installed** (for example an `Overseas` / `Antd6` / `React UI` project with a `移动端` canvas group):
  - Still install **`Material UI` (`material-ui`)** before composing mobile frames — never fall back to PC components and never leave mobile frames without a registered UI library dependency.
  - Keep the mobile overview Page inside its dedicated business canvas group (e.g. `移动端`), separated from PC admin Pages (e.g. `PC 后台`).

## Unified mobile canvas structure (single mode)

Always author mobile flows, screens, variants, overlays, error states, and special modules on **custom auto-hug canvas Page(s)** (`pageType: "non-admin"`). Keep a cohesive module on one Page; **when a module has too many screens or sub-flows, split it cleanly into multiple auto-hug overview Pages inside the same business canvas group** (do not cram everything onto one giant canvas, and do not split individual screens into separate artboards just to call `createConnector`):

- **Outer canvas**:
  - Create one overview Page (or a few sub-flow overview Pages for large modules) and place its artboard on the mobile canvas group (e.g. `移动端`) with **`widthMode: "hug"` and `heightMode: "hug"`** (via `createArtboard` / `updateArtboard`, or toggling `自适应` on Width and Height in Studio). This lets the canvas expand freely without clipping at `1440×1024` or fixed caps.
  - Set the Page root (`MobileStaticCanvas`) to `display: flex; flex-direction: column; align-items: flex-start; position: relative; min-width: 100%; width: max-content;` with the canvas background color (e.g. `#EEF2F7`) on the root itself and generous outer canvas padding (e.g. `padding: 56px 96px 72px 84px`) so artboards and flow lines never touch canvas edges and wide canvases never clip their background at `1440px`.
- **Canvas sections (recommended vertical flow)**:
  1. **Canvas header**: Concise title + subtitle describing scope, `375px` frame spec (`9:41` status bar + Home Indicator), and auto-hug canvas.
  2. **Primary flow row(s)** (e.g. `01 首页与公告通知态`): Lay out default screen and in-place state variants (announcement states, carousel positions, floating hints/overlays) horizontally inside a Flex row (`column-gap: 84–100px+`).
  3. **Detail, branch & exception row(s)** (e.g. `02 公告详情 · FAQ 入口与异常状态`): Place secondary screens, category entries, and error/toast states in a row below with generous vertical clearance (`padding-top: 120px+`, forming a `140–168px+` horizontal flow corridor below the tallest card above).
  4. **Frameless local-component / module spec row** (e.g. `03 局部组件与特殊状态示意`): Showcase reusable or special-behavior modules **without** a phone outer frame — for example stacked announcement states, floating hint/toast specs, and **continuous unrolled horizontal carousel tracks** (actual card width + real gap + inner track width, not isolated screenshots). Align this section's width flush with the widest screen row above.
- **Screen / state column (`Flex` vertical, `row-gap: 12px`)**:
  1. **Screen header**: Flow index + screen title + concise state badge (e.g. `P-01 首页 · 默认态`, `默认态` / `分支` / `异常态`).
  2. **`375px` drawn mobile frame (`PhoneOuterFrame`)**:
     - `display: flex; flex-direction: column; position: relative; width: 375px; overflow: hidden;` (keep outer corners sharp or rounded strictly per user/design requirement).
     - Draw the mobile chrome directly inside the frame: `9:41` status bar (`height: 44px`, signal/Wi-Fi/battery SVG) at top, app header/body/tab bar in middle, and bottom safe-area Home Indicator (`height: 26px`, centered `134×5px` pill) at bottom.
     - **Rendering hygiene**: Paint one continuous vertical `linear-gradient` on `PhoneOuterFrame` across the header/status area (keeping child status bar/nav backgrounds transparent) to eliminate subpixel hairline seams when zoomed out. Use `border: none` plus `box-shadow: 0 0 0 1px rgba(15,23,42,0.09), ...` instead of a translucent CSS `border` so top gradient colors never bleed into the bottom `1px` edge.
     - For carousels inside `375px` frames, clip the track at `375px` and position cards accurately so neighboring slides peek left/right according to the active slide state.
  3. **Screen annotations (flexible placement & style)**: Summarize entry trigger, visual/interaction rules, edge cases, and return anchors. Annotations do **not** have to sit below every frame or use a card wrapper: place them **below the frame** or **to the right of the frame** (or share one concise note beside a group of related states), and choose **either a bordered card** or **cardless plain text** (e.g. lightweight caption lines, bullet list, or left-accented note without card chrome) to fit the layout density. Explanatory text on this canvas is intentionally visible and **exempt** from the "no explanatory text in business UI" rule.

## Flow connectors inside the canvas (SVG + HTML pills)

All flow arrows live **inside the single wide canvas Page** — do **not** split an overview Page into separate artboards to call `createConnector` (native `createConnector` only connects separate `MixedArena` artboards and cannot anchor between internal elements inside one Page DOM).

1. **Reserve spacing first**:
   - Horizontal column gutters: **`84–100px+`** (room for parallel vertical lanes spaced **`20–24px`** apart without touching frame edges).
   - Vertical corridor between stacked rows: **`120–168px+`** (and leverage wide empty space below shorter columns for cross-column horizontal lanes).
2. **Measure real pixel coordinates after spacing**:
   - Apply spacing changes first, capture `get_screenshot({ fullContent: true })`, and measure the **exact rendered bounding box of each clickable trigger control** (button, row, icon, card, or link text) plus target frame edges from the rendered canvas before writing path coordinates — never guess Y/X offsets or merely project onto the outer phone border.
3. **Render foreground connectors (`z-index: 900–902`)**:
   - Place connectors **above** content sections (`position: absolute; z-index: 900;` for base lines, `901` for crossing lines with background-colored halos, `902` for pill labels) so lines, arrowheads, and anchor dots are never clipped or hidden behind phone frames, floating hints, sticky bars, shadows, or overflowing elements — while staying below modals/popovers/Studio overlays (`1000+`). Do **not** bury connectors at `z-index: 0` behind `z-index: 1` sections — that hides start anchors and makes lines/pills unclickable under transparent section wrappers.
   - Studio hit-testing skips transparent areas of `position: absolute` overlay containers and transparent pixels of `position: absolute` SVG `<img>` overlays (or static SVG `<img>`s inside a transparent `position: absolute` wrapper) when `longSide >= 64 && shortSide >= 16`, so frame elements underneath remain directly clickable/double-clickable while clicking directly on any connector stroke, arrowhead, anchor dot, or pill selects it.
   - **Hard rule — start anchor directly on the trigger element; route around obstacles dynamically, no floating stub arrows or wrong-source routing**: Never insert unanchored short stub arrows (e.g. `48px` inline arrows centered between columns). Place each connector's **start anchor dot (`<circle>` white ring + colored inner dot) directly on top of the actual clickable trigger element inside the frame** — **not** detached out on the phone outer frame border. Choose anchor placement, exit side, and orthogonal bypass direction (**up, down, left, or right**) based on **what actually sits along the path to the target**, rather than fixing one pattern per control type:
     - Keep the anchor clear of label text where space permits, and route around adjacent sibling links, text, cards, or controls via whichever open direction is shortest and cleanest (for example, if another link or copy blocks the direct path to the right, exiting downward or upward into open space before turning avoids crossing it; if below is blocked or the target sits in another direction, bypass that way instead).
     - Once clear of the obstacle, run **straight into the target frame edge** — avoid unnecessary extra S-curves or detours when a direct line or single L-bend already reaches the target cleanly.
     - Always start from the **true source screen** (never from an adjacent error, cooldown, or modal variant screen) and terminate the arrowhead at the **target frame's edge**. When a line bypasses intermediate screens, reserve a clear horizontal corridor via `padding-top` on the next row or `padding-bottom` on the canvas root.
   - **Prefer one `<svg>` per connector placed directly under the canvas root** (sized tightly to that connector's bounds plus anchor/arrow padding, positioned with `position: absolute; left; top; width; height; z-index: 900;` or `901` for crossing lines):
     - Putting each connector SVG directly under the canvas root lets a **single click** select **that exact connector** immediately (do **not** wrap connectors inside a `0×0` container such as `FlowConnectorsOverlay`, which intercepts the first click and requires double-click or Cmd/Ctrl+click to drill into the line).
     - Studio converts each imported inline `<svg>` into an `<img>` asset and strips host-layout styles (`position`, `left`, `top`, `right`, `bottom`, `inset*`, `z-index`, `margin*`, `flex*`, `grid-*`, `transform*`, etc.) from the exported `.svg` root while applying them directly to the generated `<img>` node — so you can write `<svg xmlns="http://www.w3.org/2000/svg" width="<w>" height="<h>" viewBox="0 0 <w> <h>" style="position:absolute;left:<x>px;top:<y>px;width:<w>px;height:<h>px;z-index:900;">` in a single `insertHtml` call without jumping through normal flow first. (When targeting older Studio builds prior to this fix, insert the plain `<svg>` and apply positioning via `changeElement` inside the same `execute_batch`.) Rename each node semantically (e.g. `WarningNoticeLine`, `FaqCardLine`) instead of leaving `image N`.
     - If you reparent an existing `position: absolute` connector or label with `moveElement`, read back and restore `left`/`top` because Studio may reset them to `0px`.
     - Use rounded orthogonal paths (`Q` corner bends), distinct stroke colors per branch, dashed stroke for error/fallback paths (e.g. `stroke-dasharray="7 5"`), background-colored halo stroke (`6–7px` matching canvas background) beneath crossing horizontal lines, explicit `<polygon>` arrowheads (avoid `<marker>` ID scoping issues in Plasmic), and start anchor dots (`<circle>` white ring + colored inner dot) placed directly on top of the clickable source control inside the frame.
   - **Absolute-positioned HTML pill badges** (`white-space: nowrap`, rounded border, soft tint fill, subtle shadow) centered inside open gutter/corridor stretches via tight wrappers (`position: absolute; left: <centerX>px; top: <top>px; width: auto; transform: translateX(-50%); display: flex; align-items: center; justify-content: center; z-index: 902;`). Rename each wrapper in English PascalCase (e.g. `WarningNoticeLabel`, `FaqCardLabel`). Prefer HTML pills over SVG `<text>` for sharp CJK/Latin typography and direct editability.
4. **Return flows**: For long-distance return jumps back to Home or an earlier screen, place a concise return-anchor note (`↩ 返回 [01 首页]`) inside the screen's annotation rather than drawing crossing lines back across unrelated frames.

## Mobile structure and template discovery

- **Page type**: Always use `pageType: "non-admin"` for mobile Pages.
- **Template discovery**: Call `search_templates({ query, device: "mobile" })` and inspect matches with `read_template` before composing. Skip PC admin template `pDf4kvKBxRRLAHnjbGRwGu`.
- **Mobile design cues**:
  - Single-column vertical flow inside each `375px` frame; avoid desktop multi-column grids and horizontal data tables.
  - Minimum `44×44px` touch targets for primary interactive controls; `12–20px` horizontal page padding; consistent bottom tab bar / CTA spacing.
  - Match assets, icons, typography, and micro-details 1:1 with any provided visual source or prototype.

## Mobile verification scope

- **Run**:
  - Dependency check confirming `material-ui` (or another installed mobile UI library) is present in `importedProjects` and fitting widgets use registered components
  - `verify_selection.py` (enforces `non-admin` and strict PC vs mobile library isolation inside `375px` frames)
  - `verify_structure.py` (enforces saved-model `check_device_library_isolation` — rejecting any PC library component inside `375px` frames — and PascalCase internal node naming)
  - `validate` + `save`
  - Full-canvas `get_screenshot({ fullContent: true })` visual inspection confirming: hug canvas sizing, full-width canvas background (no `1440px` clipping), outer padding, zero clipping/overlap, crisp SVG connector anchor alignment (correct source controls, no floating stub arrows, clean bypass corridors) and readable pill labels, frameless local-component specs, and visual parity.
- **Skip**: `runtimeCases`, Preview state-machine rounds, `scale.md`, `verify_forms.py`, `verify_descriptions.py`, `verify_overlays.py`, `verify_shell_height.py`, and `pDf4kvKBxRRLAHnjbGRwGu`. Report these scope exclusions explicitly.
