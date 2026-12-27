import { useStudioArena } from "@/wab/client/studio-ctx/arena-state";
import { useFocusedOrFirstViewCtx } from "@/wab/client/studio-ctx/selection-state";
import { useAppRoles } from "@/wab/client/components/app-auth/app-auth-contexts";
import {
  ItemOrGroup,
  VirtualGroupedList,
} from "@/wab/client/components/sidebar/VirtualGroupedList";
import { Matcher } from "@/wab/client/components/view-common";
import Checkbox from "@/wab/client/components/widgets/Checkbox";
import { Icon } from "@/wab/client/components/widgets/Icon";
import Textbox from "@/wab/client/components/widgets/Textbox";
import { getUiLocale, useI18n } from "@/wab/client/i18n";
import { UiLabel, UiText } from "@/wab/client/i18n/UiText";
import { translate } from "@/wab/client/i18n/locales";
import { getInvalidDomNesting } from "@/wab/client/lint-invalid-nesting-dom";
import {
  getLintIssueIcon,
  getLintIssueTypeName,
  renderLintIssue,
} from "@/wab/client/linting/lint-issue-row";
import EmojiHappysvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__EmojiHappySvg";
import { useStudioCtx } from "@/wab/client/contexts/StudioContexts";
import { maybe, xGroupBy } from "@/wab/shared/common";
import {
  getComponentDisplayName,
  getPageOrComponentLabel,
} from "@/wab/shared/core/components";
import { LintIssue, LintIssueType } from "@/wab/shared/linting/lint-types";
import { lintUnprotectedDataQueries } from "@/wab/shared/linting/lint-unprotected-data-queries";
import { lintSite } from "@/wab/shared/linting/lint-utils";
import { Component, isKnownComponent } from "@/wab/shared/model/classes";
import { HTMLElementRefOf } from "@plasmicapp/react-web";
import { Button, Empty, Popover, Space, notification } from "antd";
import { LintDocumentInputs } from "@/wab/client/linting/lint-document-inputs";
import { useCanvasRenderCount } from "@/wab/client/hooks/useCanvasRenderStatus";
import { useFocusedViewCtx, useViewSelection } from "@/wab/client/studio-ctx/selection-state";
import { useViewRegistry } from "@/wab/client/studio-ctx/arena-state";
import { useStore } from "zustand";
import * as React from "react";
import { useState } from "react";

export type LeftLintIssuesPanelProps = React.HTMLAttributes<HTMLDivElement>;

function LeftLintIssuesPanel_(
  props: LeftLintIssuesPanelProps,
  ref: HTMLElementRefOf<"div">,
) {
  return (
    <div
      {...props}
      ref={ref}
      className={["editor-issues-panel", props.className]
        .filter(Boolean)
        .join(" ")}
    >
      <SiteIssuesList />
    </div>
  );
}

/** Duplicate labels will be consolidated into the same checkbox for controlling all associated types. */
const issueTypeToLabel: { [key in LintIssueType]: string } = {
  "suboptimal-varianted-visibility": "Suboptimal varianted visibility",
  "non-css-screen-variant-override": "Non-CSS overrides in responsive variants",
  "invalid-dom-nesting": "Invalid nesting",
  "invalid-tpl-nesting": "Invalid nesting",
  "choice-prop-values": "Component prop allowed values",
  "invisible-element": "Always-invisible elements",
  "unprotected-data-query": "Unprotected data queries",
  "linked-prop-drift": "Linked prop type mismatch",
};

const hiddenIssueTypes: LintIssueType[] = ["suboptimal-varianted-visibility"];

const issueLabelToTypes: { [key: string]: LintIssueType[] } = {};

for (const [type, label] of Object.entries(issueTypeToLabel)) {
  if (hiddenIssueTypes.includes(type as LintIssueType)) {
    continue;
  }
  if (!issueLabelToTypes[label]) {
    issueLabelToTypes[label] = [];
  }
  issueLabelToTypes[label].push(type as LintIssueType);
}

const LeftLintIssuesPanel = React.forwardRef(LeftLintIssuesPanel_);
export default LeftLintIssuesPanel;

const SiteIssuesList = React.memo(function SiteIssuesList() {
  const studio = useStudioCtx();
  const ready = useStore(studio.arenaState.readinessStore);
  const lifetime = studio.arenaState.lifetime();
  const inputs = React.useMemo(() => new LintDocumentInputs(studio), [studio, studio.modelSnapshots, studio.site, lifetime]);
  const version = React.useSyncExternalStore(inputs.subscribe, inputs.getSnapshot, inputs.getSnapshot);
  return ready && version >= 0 ? <SiteIssuesContent key={inputs.key} inputs={inputs} version={version} /> : null;
});

function SiteIssuesContent({inputs, version}: {inputs: LintDocumentInputs; version: number}) {
  const { t: uiT } = useI18n();
  const studioCtx = useStudioCtx();
  useStudioArena(studioCtx, (state) => state.current);
  useStudioArena(studioCtx, (state) => state.frames[0]);
  const site = studioCtx.site;
  const view = useFocusedViewCtx(studioCtx);
  const focusedOrFirstView = useFocusedOrFirstViewCtx(studioCtx);
  useCanvasRenderCount(view);
  useViewSelection(view, (state) => state.context);
  useViewRegistry(studioCtx, (entries) => entries);
  const [registrationVersion, refreshRegistration] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => {
    if (!view || view.disposeSignal.aborted || !inputs.isCurrent()) {return;}
    let connected = true;
    const stop = view.canvasCtx.registrations.subscribeBeforePublish(() => () => {
      if (connected && inputs.isCurrent() && !view.disposeSignal.aborted) {refreshRegistration();}
    });
    return () => {connected = false; stop();};
  }, [view, inputs]);

  const { roles: appRoles } = useAppRoles(
    studioCtx.appCtx,
    studioCtx.siteInfo.id,
  );

  const siteIssues = React.useMemo(
    () => lintSite(site, studioCtx),
    [site, studioCtx, version, registrationVersion],
  );
  const [domIssues, setDomIssues] = React.useState<LintIssue[]>([]);
  const unprotectedDataQueriesIssues = React.useMemo(
    () => lintUnprotectedDataQueries(site, appRoles),
    [site, appRoles, version],
  );

  const [filter, setFilter] = React.useState<string>("");
  const matcher = new Matcher(filter);

  const [disabledTypes, setDisabledTypes] = useState<{
    [key in LintIssueType]?: boolean;
  }>({});

  const unfilteredIssues = [
    ...siteIssues,
    ...domIssues,
    ...unprotectedDataQueriesIssues,
  ];

  const filteredIssues = unfilteredIssues.filter(
    (t) =>
      (matcher.matches(t.type) || matcher.matches(t.component.name)) &&
      !disabledTypes[t.type],
  );

  const issuesByComponent = xGroupBy(
    filteredIssues,
    (issue) => issue.component,
  );

  const items: ItemOrGroup<Component | LintIssueType, LintIssue>[] = [
    ...issuesByComponent,
  ].map(([component, issues]) => ({
    type: "group" as const,
    group: component,
    key: component.uuid,
    items: [...xGroupBy(issues, (i) => i.type)].flatMap(([_type, typeIssues]) =>
      typeIssues.map((issue) => ({
        type: "item" as const,
        item: issue,
        key: issue.key,
      })),
    ),
  }));

  return (
    <>
      <div className="p-sm flex">
        <Button
          className="fill-width"
          onClick={() => {
            if (!inputs.isCurrent()) {return;}
            const viewCtx = studioCtx.focusedOrFirstViewCtx();
            if (!viewCtx) {
              return;
            }

            const invalidDomNesting = getInvalidDomNesting(viewCtx);
            notification.info({
              message: translate(getUiLocale(), "Finished deep inspection"),
              description:
                invalidDomNesting.length > 0
                  ? translate(
                      getUiLocale(),
                      "Found {count} DOM nesting issues. These are merged into the main list of issues.",
                      { count: invalidDomNesting.length },
                    )
                  : translate(getUiLocale(), "No DOM nesting issues found."),
            });
            setDomIssues(invalidDomNesting);
          }}
        >
          <UiText message={"Deep inspect current"} />{" "}
          {maybe(
            focusedOrFirstView?.component,
            getPageOrComponentLabel,
          )}
        </Button>
      </div>
      {unfilteredIssues.length > 0 ? (
        <>
          <div className="p-sm flex flex-align-baseline gap-m">
            <Textbox
              placeholder={uiT("Search issues...")}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
              }}
            />
            <Popover
              trigger={"click"}
              content={
                <div className={"flex flex-col gap-sm"}>
                  {Object.entries(issueLabelToTypes).map(
                    ([label, issueTypes]) => (
                      <Checkbox
                        onChange={(checked) =>
                          setDisabledTypes({
                            ...disabledTypes,
                            ...Object.fromEntries(
                              issueTypes.map((issueType) => [
                                issueType,
                                !checked,
                              ]),
                            ),
                          })
                        }
                        isChecked={!disabledTypes[issueTypes[0]]}
                      >
                        {label}
                      </Checkbox>
                    ),
                  )}
                </div>
              }
            >
              <a
                className={"flex-no-shrink"}
                onClick={(e) => e.preventDefault()}
              >
                <Space>
                  <UiText message={"Types"} />
                </Space>
              </a>
            </Popover>
          </div>
          <VirtualGroupedList
            items={items}
            itemHeight={48}
            renderItem={(issue) => renderLintIssue(issue)}
            headerHeight={50}
            renderGroupHeader={(group) => {
              if (isKnownComponent(group)) {
                return <div>{getComponentDisplayName(group)}</div>;
              } else {
                return (
                  <div>
                    {getLintIssueIcon(group)}{" "}
                    <UiLabel text={getLintIssueTypeName(group) ?? ""} />
                  </div>
                );
              }
            }}
          />
        </>
      ) : (
        <Empty
          className={"mt-xxlg"}
          image={<Icon icon={EmojiHappysvgIcon} size={24} />}
          imageStyle={{ height: "24px" }}
          description={uiT("No issues!")}
        ></Empty>
      )}
    </>
  );
}
