# Template Center reference workflow

Before drafting detailed component plans or writing to a design canvas, search published Template Center Pages and Sections through Desktop MCP `search_templates({ query, device, libraries, kind })` (or `list_templates` for the project-level catalog). `search_templates` runs server-side hybrid vector + keyword retrieval at the individual **Page and Section** level across desktop, mobile and responsive templates, returning `templateId`, `componentUuid`, `name`, `description`, `device`, `frameSize`, `usedComponents` and `libraries` without navigating or saving the active editor. Follow with `read_template({ templateId, componentUuids })` to read full template structures (`baseVariantTplTree`, `props`, `states`, `interactions`, `pageMeta`) directly from the server with **zero canvas switch and zero autosave**. Desktop MCP enforces checking templates (`search_templates`/`list_templates`), inspecting strong matches or mobile/responsive templates (`read_template`/`open_template`), and inspecting `pDf4kvKBxRRLAHnjbGRwGu` before `createComponent` or `insertHtml` (including inside `execute_batch`).

For Overseas/Antd6 **PC** admin Pages and regions, use the published Template Center canvas **海外 O 端** (`templateId`: `pDf4kvKBxRRLAHnjbGRwGu`). For mobile, responsive and other libraries/non-admin tasks, call `search_templates` with `device: "mobile"` (or `"desktop"` / `"responsive"`) and the task scenario `query` + `libraries`; **do not use `pDf4kvKBxRRLAHnjbGRwGu` as a design reference for mobile/Phone tasks**. Note that `"mobile"` is only the `search_templates` filter value — Studio's `devicePresets` has no `"mobile"` preset (Phone pages default to the first `Phone` entry in `devicePresets`, currently `iPhone 14 & 15 Pro Max`). Page types, ASCII skeletons (`references/design/page-types.md`) and library indexes are fallback structural guides only when `search_templates` + `read_template` confirm no matching template exists; they never replace checking Template Center.

## Read and compose without switching canvases

1. Discover Page/Section candidates first with `search_templates({ query, device, kind?, category?, libraries? })`. Always pass the target `device` (`"mobile"` for Phone/Tablet designs, `"desktop"` for PC) and a concise natural-language scenario `query` (e.g. `"借款申请进度 步骤条"`, `"订单条件筛选分页列表"`).
2. Inspect matched candidates directly via `read_template({ templateId, componentUuids })` (or omit `componentUuids` to list all Pages and Sections in a template first). This reads `baseVariantTplTree`, `pageMeta`, `frameSize`, `usedComponents`, `props`, `states` and `interactions` without leaving or saving the active business project.
3. Only when visual pixel comparison on the rendered template canvas is genuinely needed (or when collecting published canvas screenshots for `verify_templates.py`), call Desktop MCP `open_template({ "templateId": "..." })`. Note that `open_template` saves the current editable project before navigating; retain its `projectId`, branch, Page and view with `get_app_state` and `get_editor_view`, capture only the chosen or ambiguous artboards with `verify_templates.py`, then return via `open_design`.
4. If `search_templates` returns empty or weak matches for a narrow query, retry once with broader scenario wording or omit `query` with `device` to scan available Pages/Sections for that form factor before concluding no template fits.

## Select by scenario

Choose a whole Page or a relevant region. In a partial match, adapt the useful regions and design the rest with the destination library. Keep business data, state, events and routes grounded in the current requirement.

When maintaining a template, use its Page settings description as a short, self-contained entry. State what the operator is trying to accomplish, how the regions relate, and the interaction or scope that distinguishes it from its nearest alternatives. Mention concrete fields only when they explain the pattern. Describe the visible structure accurately and distinguish illustrative controls from working behavior. Keep these descriptions in the template publication so new Pages are discoverable without a skill update.

## Source evidence before composition

Collect the published template directory or selected Page/Section models without switching canvases using `--read-template` (uses server-side `read_template` with zero autosave or window navigation):

```sh
python3 RESOURCE_ROOT/scripts/verify_templates.py --profile DESKTOP_PROFILE \
  --source-project-id TEMPLATE_ID --read-template --output /absolute/task/page-descriptions.json
python3 RESOURCE_ROOT/scripts/verify_templates.py --profile DESKTOP_PROFILE \
  --source-project-id TEMPLATE_ID --read-template --names "Selected Page" --output /absolute/task/template-model.json
```

When visual pixel screenshots on the read-only published canvas are needed (after `open_template`), omit `--read-template` to collect metadata and/or capture rendered screenshots with `--names`:

```sh
python3 RESOURCE_ROOT/scripts/verify_templates.py --profile DESKTOP_PROFILE \
  --source-project-id TEMPLATE_ID --output /absolute/task/page-descriptions.json
```

For Overseas/Antd6 admin Pages and regions, `TEMPLATE_ID` is `pDf4kvKBxRRLAHnjbGRwGu`.

Only when a visual reference or comparison is needed, pass `--names` without `--read-template` and a new output path. Pass one selected Page name or just the names still in contention. Each specified Page is read in full, navigated to by its UUID and captured using its returned `frameUuid` with `liveCanvas:true`. Read the relevant nested definitions when needed. Reuse captures from the same publication within the task.

Record the selected Page name, `sourceProjectId`, `mode:"reference"`, adaptation, capture path and SHA-256 in `templates`. For an unmatched Overseas region, keep the closest reviewed names and their specific gaps as `[{componentName, missing}]` in `templatesNotApplicable`; for non-Overseas or non-admin Pages without a matching Template Center template, record either the reviewed candidate list `[{componentName, missing}]` or a nonempty mismatch reason string noting the `list_templates` check in `templatesNotApplicable` with `templates:[]`. A failed publication read leaves the decision unresolved.

## Acceptance

Check saved Page and Slot ownership, destination bindings, navigation and overlay defaults. Exercise required interactions in the consuming project's Preview and reread after saving. Source screenshots document a design choice; acceptance uses the resulting business Page.
