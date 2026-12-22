# Mobile UI design and strict library isolation

This guide governs all mobile (`phone` and `tablet`) experiences, whether authored as a standalone mobile Page or as a mobile-sized frame (such as a `375px` frame) inside a Page.

## Strict PC vs mobile component library isolation

**Hard rule**: Mobile and PC component libraries are strictly isolated. Never mix them.

- **Inside a mobile Page or mobile frame (`width <= 500px`, e.g. `375px` frame)**:
  - **Allowed**: Mobile-only component libraries (when installed, e.g. `antd-mobile`, `vant`, `nutui`, `taro`), cross-device libraries explicitly suited for mobile (such as `Material UI` `BottomNavigation`, `AppBar`, `MobileStepper`, `Drawer`, `Tabs`, `Card`), **custom project components**, icon packs, and native Flex/HTML semantic elements.
  - **Strictly forbidden**: Any PC component library registration, including `Overseas` (`plasmic-overseas-*`), `Ant Design v6` (`plasmic-antd6-*`), `Ant Design v5` (`plasmic-antd5-*`), and `React UI` (`plasmic-react-ui-*`). Do not insert PC `Button`, `Input`, `Form`, `Table`, `Card`, `Modal`, `AppShell`, or `SearchForm` into a mobile Page or a `375px` mobile frame.
- **Inside a PC Page or desktop frame**:
  - **Strictly forbidden**: Mobile-only component libraries (`plasmic-antd-mobile-*`, `plasmic-vant-*`, `plasmic-nutui-*`, `plasmic-mobile-*`, `plasmic-taro-*`), except inside an explicitly scoped mobile preview frame (`width <= 500px`).
- **Custom components**: Project-local custom components are allowed in whichever device scope they are designed for; verify their width, touch targets, and layout fit the target frame.

If a mobile task lands in a project that only has PC libraries (`Overseas` / `Antd6` / `Antd5` / `React UI`) installed and no mobile library or custom mobile components exist yet, confirm with the user whether to install a mobile library or compose with custom components and native Flex/HTML—never fall back to PC components.

## Mobile design patterns (let the user choose)

When starting a mobile design without an explicit mode choice from the user, present both options below (marking the recommended option) and let the user choose before creating Pages or frames:

1. **Multi-state visual canvas (`375px` frames + annotations) — Recommended**:
   - **What it is**: Lay out multiple `375px` (or `390px`) wide mobile frames side-by-side on a custom canvas alongside all state variants (empty, loading, error, modal/sheet open) and explanatory text annotations/cards, matching Figma / Pencil workflows.
   - **Best for**: UI/product design, full-flow overview, and multi-state visual review.
   - **Rules**: Follow the [Figma-style multi-state canvas recipe](#figma-style-multi-state-canvas-recipe) below, declare each `375px` frame as mobile in the plan (`width: 375`), and enforce strict mobile-only component isolation for every descendant inside each frame.
2. **Standalone Mobile Page (`Phone` / `Tablet` preset)**:
   - **What it is**: Create each screen as a separate Studio Page with a built-in `Phone` or `Tablet` preset, native `DeviceFrame` chrome, safe areas, and routes.
   - **Best for**: Interactive Preview demos requiring native device framing and page-to-page navigation.
   - **Rules**: Query `devicePresets` (`read` `collection:"devicePresets"`) and pass an explicit `Phone` or `Tablet` preset `name` to `createComponent`, `setPageViewport`, `createArtboard`, and `updateArtboard` (defaulting Phone to the first `Phone` entry, currently `iPhone 14 & 15 Pro Max`). Never omit `preset` and never pass `"mobile"`.

## Figma-style multi-state canvas recipe

Use this layout structure when the user selects **Multi-state visual canvas (`375px` frames + annotations)**:

- **Outer canvas**: Use a `Custom` artboard with **`widthMode: "hug"` and `heightMode: "hug"`** (via `createArtboard` / `updateArtboard`, or toggling `自适应` on Width and Height in the artboard config popover) and a horizontal Flex root (`display: flex; flex-direction: row; align-items: flex-start; gap: 48px; padding: 48px; background: #F5F5F7`). The artboard automatically grows and shrinks to hug all `375px` frames and annotation cards without hardcoding canvas dimensions or clipping at a `1440×1024` box (or `4096px` fixed-width cap). Note: hug mode disables device-frame chrome and automatic screen-variant switching on that outer canvas artboard. Alternatively, place each `375px` screen as an independent artboard on a `MixedArena` freeform canvas (the outer arena expands automatically to fit all artboards) when you need native Studio connectors (`createConnector`) between screens.
- **Screen / state column (`Flex` vertical, `gap: 16px`)**:
  1. **Screen header**: Flow index + screen title + state badge (e.g. `01 首页 · 默认态`, `01 首页 · 空态`).
  2. **`375px` mobile frame**: `width: 375px; min-height: 812px; background: #FFFFFF; border-radius: 24px; overflow: hidden;` (with an explicit `height` or `min-height` and inner bounded scroll container when needed). Every descendant inside this frame must strictly obey mobile library isolation.
  3. **Annotation / text card**: Placed beside or below the `375px` frame (`width: 280px–375px`, card surface with subtle border/background) documenting interaction triggers, field rules, edge cases, and state transitions. Explanatory text on this canvas is intentionally visible and **exempt** from the "no explanatory text in business UI" rule.
- **Flow connectors (native Studio connectors + structured patterns)**:
  - **Between artboards in a custom canvas group (`MixedArena`)**: Use the native editor connector operations (`createConnector`, `updateConnector`, `deleteConnector`, inspected via `readCanvasFlow`) to connect source and target artboards (`sourceFrameUuid` → `targetFrameUuid`, optional `sourceElementUuid`) with concise action/condition labels (e.g. `点击「去结算」`, `校验失败`, `确认提交`). Native connectors automatically re-route when artboards are dragged or resized.
  - **1-to-N branching & return flows**:
    - For branching outcomes (e.g., submit → success / error / modal), create one native connector per branch with distinct condition labels, or stack branch state frames vertically/horizontally.
    - For long-distance return jumps (e.g., returning to Home from a deep step), prefer a concise return-anchor badge (e.g. `↩ 返回 [01 首页]`) instead of crossing lines across unrelated frames.
  - **Inside a single wide canvas Page**: When multiple `375px` frames live inside one Page DOM rather than separate artboards, draw horizontal/branching `<svg>` arrow connectors between screen columns with action-label pills.

## Safe area and native device chrome

- **No duplicate OS chrome**: Studio's `Phone` and `Tablet` presets automatically render `DeviceFrame` (`9:41` status bar, Dynamic Island/notch, Home Indicator, rounded corners). Do not draw a duplicate OS status bar (`9:41`, battery/signal icons, notch) inside the Page DOM.
- **Top safe area (`statusBarHeight`)**: Reserve `59px` on Dynamic Island / modern Android portrait phones, `47px` on notch phones (`iPhone 13 & 14`), `20px` on home-button phones (`iPhone SE` / `iPhone 8`), and `24px` on tablets. Place app `NavBar`, titles, and back actions below `statusBarHeight`.
- **Bottom & corner safe area**: Reserve `20–34px` bottom padding on fixed bottom bars (`TabBar` / `BottomNavigation`), sticky CTAs, and scrollable containers for the Home Indicator, and keep interactive controls at least `16px` clear horizontally.

## Mobile structure and interaction patterns

- **Page type**: Always use `pageType: "non-admin"` for mobile Pages.
- **Template discovery**: Call `search_templates({ query, device: "mobile" })` and inspect matches with `read_template` before composing. Skip PC admin template `pDf4kvKBxRRLAHnjbGRwGu`.
- **Layout & density**:
  - Single-column vertical flow; avoid multi-column desktop grids and horizontal data tables.
  - Use mobile navigation (`NavBar` top bar, `TabBar` / `BottomNavigation` bottom tabs, `Drawer` / `ActionSheet` / `Popup` overlays).
  - Minimum touch target size `44×44px` for interactive controls; `12–16px` horizontal page padding; full-width or balanced bottom-pinned primary CTAs.
  - Scrolling belongs to a bounded content container via the shared `Scrollbar` contract rather than stretching artboard height.

## Mobile verification scope

- **Multi-state visual canvas (`375px` frames + annotations)**:
  - **Run**: `verify_selection.py` (enforces strict mobile library isolation inside `375px` frames), `verify_structure.py` (enforces saved-model `check_device_library_isolation` and PascalCase naming), and full-canvas screenshot visual inspection.
  - **Skip**: `runtimeCases`, Preview interaction state-machine rounds (since all states are statically laid out as separate `375px` frames), `scale.md`, `verify_forms.py`, `verify_descriptions.py`, `verify_overlays.py`, `verify_shell_height.py`, and `pDf4kvKBxRRLAHnjbGRwGu`.
- **Standalone Mobile Page (`Phone` / `Tablet` preset)**:
  - **Run**: `verify_selection.py` (enforces `device`, `devicePreset`, `non-admin`, and strict mobile library isolation), `verify_structure.py`, `collect-only`, `verify_review.py`, target-viewport Preview inspection, and save/reopen `compare_models.py`.
  - **Skip**: PC-admin-only `scale.md`, `verify_forms.py`, `verify_descriptions.py`, `verify_overlays.py`, `verify_shell_height.py`, and `pDf4kvKBxRRLAHnjbGRwGu`. Report coverage limits explicitly.
