---
name: plasmic
compatibility: Requires Node.js >=22.12, Python >=3.9 available as python3, tar for CLI upgrades, and signed-in Plasmic Desktop MCP for design inspection or editing.
description: Create, revise and review editable UI prototypes in Plasmic (原型设计/修改/验收), work with Studio design comments (设计注释/评审反馈), and generate, repair or verify application code from the design (代码生成/修复/还原验收). Use for prototype design when no other tool is specified, explicit Plasmic work, and follow-ups in established Plasmic design/code context. Excludes unrelated application coding and Plasmic platform development.
---

# Plasmic

This is the entrypoint for resolving current resources and selecting a workflow. Component rules, design conventions and acceptance procedures are maintained in the resolved references; read the relevant documents before acting.

## Resolve the workflow

For an explicit official `@plasmicapp/cli` sync/watch/export/codegen or metadata request, resolve the codegen resources below, then read `references/guide.md` and `references/official-cli.md` instead of the native codegen `mustRead` set. Execute that official-CLI branch without Desktop/model-reading or native implementation steps unless the task also requests them.

For other tasks, choose by artifact and intent:

- `inspect`: explain or review the design/model itself without changing it.
- `prototype`: create, revise or repair an editable design and verify the resulting prototype.
- `codegen`: generate, update, repair or review application code against a Plasmic design, including read-only implementation acceptance.

For Studio comments alone, use `inspect` to read and `prototype` for requested comment writes. When delivering an interactive prototype, use Studio notes to explain verified, hard-to-discover demo paths as directed by the prototype workflow. Codegen reads those notes as scenario evidence. See the Comments section of the resolved `references/desktop-mcp.md` for the calls.

For an editable prototype request with no chosen tool or existing design source, use Plasmic; honor another explicitly selected tool or established source. Follow-up work keeps its design/code context without repeating the skill name. Switch workflows when the target changes; read-only code review still uses codegen. Review does not authorize repairs. If the intended artifact is unclear, clarify it rather than choosing an editor or codebase by keyword alone.

### Classify and confirm target device branch

Before searching templates, creating Pages or choosing libraries for prototype/inspect/codegen work, identify the target device form factor (`desktop`, `phone`, `tablet`, or `responsive`) and product scope (`admin` vs `non-admin`) from the request, design sources (e.g. `.pen`/Figma/screenshot frame width `<= 500px` indicates `phone`) and opened project frames/imports.

- **Strict PC vs mobile library isolation (mandatory)**: Inside every `375px` mobile frame (or any mobile container with `width <= 500px`), **mobile and PC component libraries must be strictly isolated**:
  - **Mobile frame (`width <= 500px`, e.g. `375px`)**: allow **only** mobile component libraries, custom project components, icon packs, or native Flex/HTML/SVG elements; **never** use PC component libraries (`Overseas` `plasmic-overseas-*`, `Antd6` `plasmic-antd6-*`, `Antd5` `plasmic-antd5-*`, `React UI` `plasmic-react-ui-*`).
  - **PC Page / desktop frame**: allow **only** PC/cross-device component libraries and custom components; **never** use mobile-only component libraries (`antd-mobile`, `vant`, `nutui`, `taro`, `plasmic-mobile-*`) outside an explicitly scoped mobile frame.
- **Confirm before writing when ambiguous or conflicting**: if the request does not indicate PC vs mobile and the existing project does not disambiguate it, or if a mobile request lands inside an existing PC/Overseas project without specifying whether to create a new project or add a mobile canvas group, or if no mobile-capable component library or custom component choice is settled for a mobile task, clarify with the user before creating Pages or selecting templates/libraries.
- **PC branch (`desktop`)**: use Studio's `Desktop` preset (`1440×1024`), `search_templates({ device: "desktop" })`, and `Overseas` + `Antd6` + `React UI` (`pDf4kvKBxRRLAHnjbGRwGu`) for supported admin tasks. Read `references/admin-design.md` and `references/libraries/antd_v6/selection.md` when in the supported admin scope.
- **Mobile branch (`phone`)**: read `references/mobile/index.md` immediately. Before composing any `375px` frame, check `importedProjects` and **install `Material UI` (`material-ui` via `listLibraries` + `installLibrary`) if missing** (never design mobile frames with no mobile-capable UI dependency installed). Use the **single unified mobile mode**: **custom auto-hug canvas Page(s) (`widthMode: "hug"`, `heightMode: "hug"`)** (split oversized modules by sub-flow within the same canvas group) containing side-by-side **`375px` drawn mobile frames** (with drawn `9:41` status bar + Home Indicator), flexible screen/variant annotations (below or beside frames, card or cardless plain text), frameless local-component/module specs, and **root-level SVG flow connectors + HTML action-label pills** (start anchor dot directly on top of the clickable trigger element inside the frame, no floating stub arrows). Do not split individual screens into separate artboards for `createConnector`. Map fitting controls (`Button`, `Chip`, `Alert`, `List`/`ListItemButton`, etc.) to registered Material UI components styled via `sx`, search templates with `search_templates({ device: "mobile" })`, use `pageType: "non-admin"`, and skip PC admin references (`pDf4kvKBxRRLAHnjbGRwGu`, `scale.md`, `AppShell`, `SearchForm`, `Table`).

If this skill contains `local-source.json`, read its absolute `resolver` path and run `node RESOLVER_PATH --mode MODE`. This selects current local development resources. A missing resolver/resource is an error; do not fall back to published or cached resources.

Otherwise read the `plasmickit-cli-version` marker at the end of this installed file. Resolve `.plasmickit/<that version>/src/index.mjs` relative to this SKILL.md. On first use in the conversation run the installed launcher using its absolute path and the selected mode:

```sh
node "LAUNCHER_PATH" context resolve --mode MODE
```

The published resolver uses a recently checked release for up to five minutes and downloads and verifies a newer CLI when advertised. It uses the selected CLI bundle to synchronize installed Skill entries. Local-source and symlinked entries are preserved. Report `skillUpdate` failures separately. Updated discovery instructions apply when the client reloads skills.

Before native inspect/prototype/codegen work, read every `mustRead` file for the selected mode, starting with `referencePath`, and follow relevant links from `resourceRoot`. Keep the published `releaseId`, paths and `mustReadByMode` in the conversation context. Use the same release for follow-ups and mode changes, reading any newly applicable files from the returned list. Resolve again when resource context is lost, local files are missing, or the user requests a refresh. Use `--refresh` for an explicit published update. For the local resolver, resolve a newly required mode locally. Reread affected design inputs when they change and retain pending checks. Resource readiness or document reading alone does not establish workflow completion.

Both resolvers verify that Python 3.9+ is available as `python3` for reference readers and gates. The published resolver verifies resource hashes. On resolution failure, report the failed stage and stop dependent work. Relay meaningful preparation progress from stderr. Stdout contains the result.

## Ensure Desktop MCP access

Before Desktop work, check the **current session's** actual tool inventory. When Plasmic Desktop MCP is present, use it directly; do not re-register it. An entry in another client or a skill installation is not a connection.

If tools are missing, read `references/desktop-transports.md` from the resolved `resourceRoot` and follow its automatic setup steps. Identify the current client, verify its active MCP configuration path/schema and installed Plasmic executable through public configuration/help, then add the missing `plasmic-desktop` stdio entry with arguments `["--mcp"]` within the user's authorized task and host permissions. Preserve unrelated settings, comments and existing server options. Do not register every installed Agent, guess a config path, overwrite a conflicting entry, add auto-approval rules or change credentials.

Use the client's documented MCP reload/reconnect if available; otherwise state which configuration was updated and that a new session is needed. Only a successful native `get_app_state` proves this session is connected. Never claim a config write loaded tools, or invent tool calls that the session cannot access. If setup cannot be verified, report the specific missing path/contract and continue independent work; authenticated script RPC follows the same routing document and must be described as script access, not native MCP.

## Prototype principles

Start with the workflow's **Before content writes** checkpoint and the resolved `references/planning.md`. For new Pages or structural changes, use the existing project/Page rules cards and selection preflight before composition. Local repairs read and check the affected rules without restarting unrelated Page planning. Tool availability, `validate` and `save` do not establish design-rule compliance.

Design the in-scope Pages' region relationships before detailed generation under `references/design/page-structure.md`; reconcile the current Page with live templates and component contracts, then generate and review against that structure. Requirements constrain business behavior and explicit presentation choices; use design reasoning for unspecified layout. Select components before composing markup. Discover existing business components and matching templates, prefer them and registered library components, and read their current Props, Slots and event contracts. Do not redraw available functional components with HTML/CSS. Follow `references/libraries/index.md` for selection and verified contract gaps.

Choose page purpose from the task: admin Pages use their matching page type; other experiences use `non-admin` with source-backed structure and focused verification. Component-library choice alone does not make a Page admin. For PC/desktop tasks, use Studio's built-in `Desktop` preset from `devicePresets` under `references/design/layout.md#viewport-and-scroll-ownership`; for mobile (`phone`), always use the custom auto-hug canvas with `375px` drawn mobile frames under `references/mobile/index.md`.

For prototype design and structural changes, follow `references/template-center.md` before detailed component planning or canvas writes: call `search_templates` first (hybrid semantic + keyword search across Pages and Sections for desktop, mobile and responsive templates, with zero navigation or save side effect) using the task's `query`, `device` (`desktop` / `mobile` / `responsive`) and target `libraries`, then inspect matched Pages/Sections with `read_template` (zero canvas switch). Use `open_template` only when visual pixel screenshots or live Studio preview on the published template are needed. For Overseas/Antd6 admin prototypes, inspecting the published 海外 O 端 canvas (`templateId`: `pDf4kvKBxRRLAHnjbGRwGu`) via `read_template` (or `open_template` for visual capture) is required: match the business task and region first, read the chosen artboard models, and for a clear mismatch record the closest descriptions and their gaps. Page-type ASCII skeletons are fallback structural guides only when `search_templates` + `read_template` confirm no template matches; they never replace checking Template Center for either PC or mobile tasks.

Keep plans and acceptance evidence outside the business UI on interactive business Pages (on the mobile custom auto-hug canvas under `references/mobile/index.md`, state headers, screen annotations (below or beside frames, card or plain text), frameless module specs and SVG flow arrows are intentionally placed on the canvas). Prototype mutations require edit permission. Native codegen follows the target application’s architecture.

For prototype work, follow the workflow's execution-stage table. Derive observable acceptance cases from the current requirements before generation, prepare the current Page's detailed inputs, and retain actual gate/runtime results at each stage. Use existing preparation and verification commands; declarations, tool success and screenshots alone do not establish business acceptance.

Apply the workflow's Design, Saved-Page and Integration review checkpoints through its single review-mode policy: prefer an independent subagent, otherwise perform the same scoped checks in the current conversation and disclose the fallback. Resolve required findings before dependent work; retain runtime/persistence checks as pending until executed. Scope local edits without adding unrelated reviews.

Before final prototype acceptance, follow `references/visual-scenarios.md` for variants, hidden states, conditional entries and panels. Reconcile source scenes with saved-model discovery, enter each required state, inspect its screenshot, retain issue and repair history, and capture the repaired scene again. Final rule review checks every scene against the current saved model and image evidence.

Before final native codegen acceptance, follow `references/codegen/visual-acceptance.md`. Compare paired design and implementation screenshots for every scoped variant, hidden state, conditional entry and panel; retain differences, repairs and fresh implementation captures. Run `verify_codegen_visual.py check` against the captured design and current application sources. Missing scenes, either screenshot, current versions or repair rechecks block visual acceptance; source reconciliation and actual image judgement remain required.

## Client implementation boundary

Use documented Desktop MCP tools and resolved skill resources. Do not unpack, decompile or inspect Plasmic App/Desktop/Studio internals, packaged dependencies, copied artifacts or equivalent client repository source, including through delegated agents or scripts. Codegen may inspect the target application's source within the user's scope.

When public contracts or references are insufficient, retain the exact call/error, stop dependent work and report the missing contract. Do not reverse-engineer private interfaces to continue.
