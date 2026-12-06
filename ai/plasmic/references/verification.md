# Unified prototype verification

Use [verify_all.py](../scripts/verify_all.py) from resolved `resourceRoot` for full-project standalone fixed-viewport admin Overseas/Antd-v6 Pages. It checks native models, rendered layout, structure/devices/regions and supplied-reference coverage; it does not derive expectations, save, publish, switch projects or exercise Preview. During generation run `--page /exact-route` before advancing; omit it for final full-project acceptance. Non-admin Pages, local edits and mixed libraries use focused gates. For `pageType: "non-admin"`, retain selection/read coverage, content/structure, actual component contracts, accessibility and source/visual/runtime/persistence review; skip inapplicable admin page/shell-layout recipes and state the coverage limits.

For non-admin saved-model checks, use the existing `verify_selection.py PLAN PAGES --page ROUTE --reads LEDGER` for contracts, content and reference coverage, plus `verify_structure.py PLAN OVERVIEW PAGES --page ROUTE --report REPORT` for source-backed routes, nodes and model structure. Non-admin Pages without AppShell do not require an admin navigation inventory; custom website navigation remains a source/Preview review obligation. An actual or declared AppShell still requires its navigation contract. Run applicable component gates and the standalone [rule review](review-mode.md#rule-review) with the final capture; these checks do not claim the admin-only suite ran.

## Single-Page execution

For one Page, inventories cover that Page and its overlays. Use the unified [review checkpoints](review-mode.md#review-checkpoints); the main agent generates and repairs. Finish selection preflight before markup, then use `--page /exact-route` below. Component rules, hidden Tabs/overlays and negative cases remain required. Report excluded cross-page transitions as unexecuted; do not generate destinations for tests. Fix collected issues together, rerun affected saved-model checks, then exercise fixes in Preview.

Review [copy economy](design/content-review.md#copy-economy). The structural gate checks role budgets and source-backed wording exceptions; repeated wording is reviewed by meaning, business owner and visible state, not by whole-Page text equality.

Review protected configuration deviations against their documented source/measurement evidence. Semantic explanations (`nonStatusReason`, `bindingsNotApplicable`) use the existing nonempty-string contracts and require source/scope judgement, not a reason object. A passing format check does not establish either claim; follow [diagnostics and repair](planning.md#diagnostics-and-repair).

## Reviewed suite configuration

Derive the suite and every region inventory from the reviewed Page plan instead of writing them again:

```sh
python3 RESOURCE_ROOT/scripts/prepare_plan.py inventories /task/structure-expectation.json --reads /task/compose-reads.jsonl --output-dir /task/inventories
```

It writes `forms-inventory.json`, `description-inventory.json`, `overlay-inventory.json`, one Slot intent per Page under `intents/`, and `suite.json`, all from the plan's components, owner Slots, nodes and copy. Values the plan cannot decide stay `"__DECIDE__"`: each horizontal Page Form's rendered `labelWidth.measuredPx` with its `measuredFrom` layout capture (the planning `estimatedPx` is derived), a reason for each control outside a Form/SearchForm, and each footer action's `effect`. Decide them from the source and measurements; for any other difference, correct the plan and derive into a new directory. Paths in `suite.json` resolve relative to it. Verifiers only read evidence and write reports; they never change Desktop state or navigation.

```json
{
  "structure": {"inventory":"../structure-expectation.json","reads":"compose-reads.jsonl"},
  "page_layout": {},
  "forms": {"inventory":"forms-inventory.json"},
  "descriptions": {"inventory":"description-inventory.json"},
  "overlays": {"inventory":"overlay-inventory.json"},
  "slots": {"pages":[{"path":"/records","intent":"intents/records.html"}]},
  "shell_height": {},
  "references": {"inventory":"reference-inventory.json","evidence":"reference-evidence.json"},
  "review": {"ledger":"accept-reads.jsonl","results":"rule-review.json"}
}
```

Add `references` only for supplied Pen sources (see [Pen evidence](design-references.md)).

| Gate | Required scope and what it checks |
| --- | --- |
| `structure` | Current compose-stage reference coverage from `reads` (the ledger used by selection preflight), plus exact routes, reviewed directory names, navigation, bindings, required native identities, source roles/props/Slots and declared UI-copy decisions. Requires each Page's `name`, `pageType`, `pageHeader`, `pageStructure`, `wireframe`, `components`, `nodes`, `copy` and `bindings` (or empty bindings plus a reviewed `bindingsNotApplicable`). See [source inventory](requirement-alignment.md#structural-gate). |
| `page_layout` | Verifies native device columns for every Page. Defaults to `["Desktop"]`. For mobile or tablet designs, set `devicePreset` on each Page plan (derived into `suite.json` `page_layout.presets` — or `page_layout.pagePresets` by route/UUID for mixed PC + mobile projects — via `prepare_plan.py inventories`, or configure directly) using built-in `devicePresets` names (defaulting Phone to the first `Phone` preset in `devicePresets`, currently `iPhone 14 & 15 Pro Max`, or e.g. `iPhone 13 & 14` / `iPad Pro 11"` — never `"mobile"`) so `Custom` dimensions and unintended `Desktop` columns fail. If a single business group must contain all Pages, supply `overviewName` to check that group’s membership, sizes and overlap. |
| `forms` | Every Page's native Form/field ownership, rules and Row/Col layout, including explicit `forms:[]` when there are none. See [Form inventory](libraries/antd_v6/components/form.md#project-inventory-and-acceptance). |
| `descriptions` / `overlays` | Every Page's required information groups and overlays, including explicit empty lists; identities, content/ownership and supported footer rules. See [Descriptions](libraries/antd_v6/components/descriptions.md) and [overlays](libraries/antd_v6/compositions/modal-drawer.md). |
| `slots` | Named component intent and every supplied direct Slot; see [granularity](#slot-intent-granularity). Inapplicable only without component instances. |
| `model` | Automatic: fresh native validate must return literal valid:true, no errors and exact scoped Page IDs. Retain warnings for review. |
| `rendering` | Automatic: each Page has a ready, complete full snapshot. Overflow, sticky-cell control overflow/excess width and unloaded images fail; supported horizontal Table scrolling itself is valid. See [rendered inspection](desktop-inspection.md#geometry-and-static-screenshots). |
| `references` | Required for supplied Pen references: actual MCP layout/image evidence and native-node mappings under [Pen evidence](design-references.md). |
| `review` | Final full runs integrate this gate; final single-Page acceptance uses separate `verify_review.py --page --capture --pages --overview` after runtime/persistence checks: project and Page accept-card reads, one verdict per rule and per hard constraint, the actual `reviewMode`, current plan/rule digests, and `checkedState` equal to this run's captured projectId/branchId/sessionId/revision/changeCounter; a `fail` or missing verdict fails. The report's `acceptance.ruleReview` states whether the review was independent. See [rule review](review-mode.md#rule-review). |
| `shell_height` | Every routed supported shell Page's shell/Layout viewport width and shell/Layout/sidebar viewport height. AppShell owns sizing. See [geometry acceptance](design/layout.md#viewport-shell-height-acceptance). |

Full suites cover every route in the Form, Descriptions and overlay inventories, including empty lists; project-wide `notApplicable` cannot replace them. Model, rendering, structure, page_layout and review cannot be exempted. `shell_height` permits `{"notApplicable":"Reviewed reason and scope"}` only without supported shells. Unsupported libraries/layouts use focused checks and report coverage limits. Page selectors are an exact `path`, unique `name` or `componentUuid`; supplied selectors must agree, with no fuzzy matching or silent fallback.

Read each gate's `scope` and `notChecked` alongside `passed`. Descriptions inventory consistency does not certify the container-specific column choice or semantic heading ownership; resolve these obligations in Saved-Page rule review and required Preview checks. Do not report a partial static pass as design acceptance or infer that unmeasured hidden groups passed geometry checks.

Structure also runs [purpose-first selection](libraries/antd_v6/selection.md) on the same plan: every functional instance needs a reviewed role/rule and compatible native identity. It rejects Tables without native Columns or a data value/binding, Columns without dataIndex/render, Cards wrapping only SearchForm/Steps and undeclared raw interactive widgets, and checks [authored names/copy](design/content-review.md) in both directions. Required prop/event presence and `$state` references do not prove business effects; an explicit empty dataset is valid but its empty state needs Preview.

Retain two content reviews under [content before presentation](requirement-alignment.md#content-before-presentation): source versus the plan, then the plan versus the saved model. Declare each query field's native name/label and owner so missing targets and changed keys fail; a correct colSpan, item count or collapsed screenshot does not prove field completeness. Without the source review, coverage stays unverified and functional Preview does not start.

The same checks verify per-Page [template-source evidence](template-center.md#source-evidence-before-composition) (published Template Center canvas and version, selected Pages, rendered screenshots, adaptation and capture path/hash; unmatched Overseas regions list each reviewed candidate and its gap) and [protected component defaults and source exceptions](design/component-policy.md): SearchForm four-column (6) or three-column (8), row/collapse defaults, Item spans, ActionGroup limits, Dropdown triggers, App context (`appSources:[]` cannot hide required context) and a native size changer for multiple page sizes. Hash every cited source file as a checked input.

Review [business outcomes](design/component-policy.md#business-outcome-cases) and [permissions](design/permissions.md) separately: case shape cannot prove a role matrix, identity setup or submission guards, and a Message alone cannot prove a data effect. Plan [runtime cases](design/component-policy.md#case-planning-order) for what the prototype implements, prepare the [runtime manifest](design/component-policy.md#native-runtime-evidence) with `prepare_plan.py runtime-manifest`, fill actual assertion trace lines after Preview, then run `verify_runtime.py`; it separates passes, failures, unexecuted cases and invalid evidence.

The structure gate requires the actual compose reading ledger even when an accept ledger exists. Missing, empty or stale required reads fail, and the ledger bytes are pinned in `checkedInputs`. A ledger records emitted reference content; it does not prove understanding or establish when editing began. Follow the pre-write execution stage before mutations.

Static passes report `acceptance.status:"unverified"`; failures report `"failed"`. Do not wait for a static "passed" status. Retain separate source, Preview and save/reopen outcomes.

For role/state navigation, declare `navigation.roleQuery` (reviewed `state`, `query` and `default`) beside the literal `items`; the structure gate proves only that recognized transform against the inventory, with literal hrefs that have no query or fragment. Other dynamic menus stay statically unverified: report the expression and verify rendered menus and links in Preview.

## Evidence integrity

The final review checks [visual scenarios](visual-scenarios.md) against the captured full Page models and the plan. Each discovered or declared scene requires its own screenshot analysis and completed issue/repair/retest history. Supply `--pages RUN/pages.json --overview RUN/overview.json` with `--capture` to the review CLI and skeleton generator. The capture binds the exact Page bytes used for scene discovery.

These rules apply to every gate, preflight and review.

- Expectations come from source evidence or an explicit user decision. Never edit, regenerate, weaken or relabel expectations, roles, source quotes or overrides to match output or clear a failing check. Derived inventories follow the plan; change the plan and derive again.
- Only the bundled preparation and verification scripts produce gate results. Task-local scripts may prepare inputs; they never replace a gate, grade their own output or report a pass. Extending a checker is authorized platform work.
- A failed, missing, unconfigured or unexecuted check stays failed/unverified; never omit it to save context or time.
- Static passes, screenshots, tool receipts, read ledgers and declared cases prove neither behavior, visual quality nor persistence. Report source, static, visual, runtime and persistence results separately.

## Slot intent granularity

Intent records the components and **direct Slots you supply**, plus ownership; the derived intent lists every planned component, native node and text in its owner Slot, and the explicit empty `title`/`extra` of a headerless Card. It need not repeat CSS, IDs, data, expressions or every native text element. A nonempty actual Slot missing from the intent is an unprovided default (for example a sample Column title); add the node to the plan. Explicit empty Slots must stay empty in readback, including when their content is hidden by CSS. For example, the row-action owner is described like this; data, items and bindings are reviewed separately:

```html
<plasmic-component data-plasmic-name="RecordsTable" data-plasmic-component="plasmic-antd6-table">
  <slot name="children">
    <plasmic-component data-plasmic-name="NameColumn" data-plasmic-component="plasmic-antd6-table-column"></plasmic-component>
    <plasmic-component data-plasmic-name="ActionColumn" data-plasmic-component="plasmic-antd6-table-column">
      <slot name="render">
        <plasmic-component data-plasmic-name="RowActions" data-plasmic-component="plasmic-react-ui-action-group"></plasmic-component>
      </slot>
    </plasmic-component>
  </slot>
</plasmic-component>
```

A name-only AppShell/Card/Table outline omits supplied Slot content and cannot establish acceptance. Native Form, Descriptions and overlay inventories independently verify fields and content; passing Slot ownership does not replace them.

## Collect and verify

For scopes outside the admin suite, reuse its collector without running its gates:

```sh
python3 RESOURCE_ROOT/scripts/verify_all.py --project-id PROJECT_ID --page ROUTE --collect-only --output /absolute/path/to/new-capture
```

Omit `--page` for the full planned scope. This uses the same public MCP collection, identity/build checks, file hashes and `capture.json` format as the suite; it reports `status: collected`, never an acceptance pass. Run the applicable focused gates against the collected files and pass that capture to the existing review skeleton and standalone `verify_review.py`. After save/reopen, collect fresh evidence and use the same persistence comparison below.

For the supported admin suite, collect and run its gates together:

Open the intended project in the signed-in Desktop, save in edit mode, then collect. Live collection uses the same profile as Desktop MCP: `PLASMIC_DESKTOP_PROFILE` when set, otherwise the standard platform location. For a custom instance, pass `--profile` with its **user-data directory** containing `mcp-connection.json`. Collection uses authenticated local RPC on macOS/Linux and never copies its token into evidence.

```sh
python3 RESOURCE_ROOT/scripts/verify_all.py \
  --project-id PROJECT_ID \
  --expectations /absolute/path/to/suite.json \
  --output /absolute/path/to/new-verification-run
```

With `--page /exact-route`, collection reads only that Page and its layout and region/Slot checks select it, while global routes/device/overview checks still run. A scoped capture cannot pass final full-project acceptance or be reused across scopes. Run `--help` for invocation; do not read checker implementation to discover ordinary usage. Do not edit during collection; an unchanged revision alone does not prove saving.

Before Preview, read actual `report.json`: every applicable automatic check must pass, with reviewed not_applicable reasons, correct `projectId`/`pagePath`, current `capture.after` identity and unchanged `checkedInputs`. A full run may fail only the incomplete final review gate while runtime/persistence evidence is pending; inspect its diagnostics and resolve static findings. Final acceptance requires `passed:true` including review. Any edit or input change requires rechecking. The output directory holds `overview.json`, `pages.json`, `layouts.json`, `capture.json`, `report.json` and `report.md`; existing directories are refused.

After each Page gate, complete [Saved-Page review](review-mode.md#rule-review): open pixels, check models/layout and record static findings plus pending runtime/persistence checks against that capture. Repair static findings and re-review before advancing; automatic pass alone is insufficient. Preview follows the [execution stages](workflows/prototype.md#execution-plan-and-completion-evidence) and [review rounds](workflows/prototype.md#final-preview-review) after all in-scope Pages are complete. After save/reopen, collect fresh evidence and run the full report. Then compare the last Preview round's capture with the reopened one:

```sh
python3 RESOURCE_ROOT/scripts/compare_models.py PRE/pages.json POST/pages.json --first-capture PRE/capture.json --second-capture POST/capture.json --report /task/persistence.json
```

Carry the already-passing runtime report forward only when the Page models match and `captureComparison.passed` is true. The paired captures must bind their exact Page bytes, have stable editor identities, and agree on project, branch, Page/full-project scope, Desktop version and all build hashes. A reopened session may have a different session ID. Changed runtime builds require fresh execution even when Page models are equal; changed models require repair or re-execution of the affected cases against a fresh capture. Missing capture provenance remains unverified. Without both capture arguments the command compares normalized models only and cannot authorize runtime-report reuse. Neither mode executes cases or proves the actual save/reopen operation; retain that operation and the exercised runtime report as separate evidence. Do not synthesize a runtime trace or infer execution order from a final model.

Terminal feedback includes failure counts by check, up to eight representative diagnostics, `reportJson` and exact `reportPointer` locations. Read a full diagnostic with `prepare_plan.py show REPORT_JSON --pointer REPORT_POINTER`; inspect the gate's complete error list for the batch, including findings omitted from the summary. Each diagnostic carries its owning `rule`. A missing or malformed ledger file remains a failure without suppressing available model findings. Repair actual nodes against the source-reviewed plan through the [diagnostic loop](planning.md#diagnostics-and-repair), then save and recapture. Keep full evidence on disk rather than printing whole models or rewriting expectations to match output.

## Reuse within the same live design state

When another gate or a corrected expectation needs the same capture, pass `--reuse-evidence /absolute/path/to/previous-run` with `--profile`. The runner reuses only overview and complete Page models when the live project, branch, session, revision, changeCounter, Desktop build and file hashes match; otherwise it collects again. Layout snapshots are always refreshed and every configured gate runs again. Never reuse the pre-save capture for post-reopen acceptance.

## Replay and interpretation

Replay captured evidence without Desktop, including on Windows, with `--evidence /absolute/path/to/previous-run` instead of `--profile`. Exit 0 means every configured automated gate passed or has a reviewed applicability reason; exit 1 means failure or incomplete configuration/evidence. Reports distinguish `passed`, `failed`, `not_applicable` and `unverified` and list excluded acceptance dimensions. A replay proves only the captured state; review source interpretation, Preview interactions/scrolling and saved/reopened models before claiming full acceptance.
