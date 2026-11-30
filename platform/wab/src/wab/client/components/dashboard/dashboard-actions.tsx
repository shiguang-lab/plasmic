import { AppCtx } from "@/wab/client/app-ctx";
import { MenuBuilder } from "@/wab/client/components/menu-builder";
import { ContentEditorConfigModal } from "@/wab/client/components/modals/ContentEditorConfigModal";
import { maybeShowPaywall } from "@/wab/client/components/modals/PricingModal";
import {
  reactConfirm,
  reactPrompt,
  showTemporaryPrompt,
} from "@/wab/client/components/quick-modals";
import { Modal } from "@/wab/client/components/widgets/Modal";
import Select from "@/wab/client/components/widgets/Select";
import Textbox from "@/wab/client/components/widgets/Textbox";
import { useAsyncStrict } from "@/wab/client/hooks/useAsyncStrict";
import { getUiLocale, useI18n } from "@/wab/client/i18n";
import { UiLabel, UiText } from "@/wab/client/i18n/UiText";
import {
  MessageKey,
  translate,
  translateUiLabel,
} from "@/wab/client/i18n/locales";
import { useHistory } from "@/wab/client/route/HistoryProvider";
import {
  ApiPermission,
  ApiTeam,
  ApiWorkspace,
  CmsDatabaseId,
  TeamId,
  WorkspaceId,
} from "@/wab/shared/ApiSchema";
import { accessLevelRank } from "@/wab/shared/EntUtil";
import {
  ORGANIZATION_CAP,
  ORGANIZATION_LOWER,
  ORGANIZATION_PLURAL_LOWER,
  PERSONAL_WORKSPACE,
} from "@/wab/shared/Labels";
import { ensure } from "@/wab/shared/common";
import { getAccessLevelToResource } from "@/wab/shared/perms";
import { APP_ROUTES } from "@/wab/shared/route/app-routes";
import {
  UiConfig,
  canEditUiConfig,
  mergeUiConfigs,
} from "@/wab/shared/ui-config-utils";
import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import { Select as AntdSelect, Form, Menu } from "antd";
import { History } from "history";
import * as React from "react";
import { MakeADT } from "ts-adt/MakeADT";

interface TeamMenuProps {
  appCtx: AppCtx;
  team: ApiTeam;
  items: TeamMenuItem[];
  onUpdate: () => Promise<void>;
  redirectOnDelete?: boolean;
}

// This is only needed to conditionally hide the three dot button
// since the three dots and menus are independent components.
// TODO: Build a three dot button + menu component.
type TeamMenuItem = "ui-config" | "delete";
export function getTeamMenuItems(appCtx: AppCtx, team: ApiTeam) {
  const accessLevel = getAccessLevelToResource(
    { type: "team", resource: team },
    appCtx.selfInfo,
    appCtx.perms,
  );

  const items: TeamMenuItem[] = [];
  if (
    canEditUiConfig(
      team,
      { type: "team", resource: team },
      appCtx.selfInfo,
      appCtx.perms,
    )
  ) {
    items.push("ui-config");
  }
  if (accessLevelRank(accessLevel) >= accessLevelRank("owner")) {
    items.push("delete");
  }
  return items;
}

export function TeamMenu(props: TeamMenuProps) {
  const { t: studioUiT } = useI18n();

  const { appCtx, team, items, onUpdate, redirectOnDelete } = props;
  const history = useHistory();

  const builder = new MenuBuilder();

  if (items.includes("ui-config")) {
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          key="ui-config"
          onClick={async () => {
            const config = await promptContentCreatorConfig(
              appCtx,
              studioUiT('Studio UI for "{name}"', {
                name: team.name,
              }),
              team.uiConfig ?? {},
              "team",
            );
            if (config) {
              await appCtx.api.updateTeam(team.id, {
                uiConfig: config,
              });
              await onUpdate();
            }
          }}
        >
          <UiText
            message={"Configure Studio UI for {part1}"}
            values={{ part1: <UiLabel text={ORGANIZATION_CAP} /> }}
          />
        </Menu.Item>,
      );
    });
  }

  if (items.includes("delete")) {
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          key="delete"
          onClick={async () => {
            const { meta } = await appCtx.app.withSpinner(
              appCtx.api.getTeamMeta(team.id),
            );
            const confirm = await reactConfirm({
              title: studioUiT("Delete {part1}", {
                part1: translateUiLabel(getUiLocale(), ORGANIZATION_LOWER),
              }),
              message: (
                <>
                  <p>
                    <UiText
                      message={
                        "Are you sure you want to delete the {part1} {part2}?"
                      }
                      values={{
                        part1: <UiLabel text={ORGANIZATION_LOWER} />,
                        part2: <strong>{team.name}</strong>,
                      }}
                    />
                  </p>
                  {meta.workspaceCount ? (
                    <p>
                      <UiText
                        message={
                          "If you delete it, you will also lose its {part1}{part2}. If you want to keep those workspaces and projects, please move them to a different {part3} first."
                        }
                        values={{
                          part1: (
                            <strong>
                              {meta.workspaceCount}{" "}
                              <UiText message={"workspaces"} />
                            </strong>
                          ),
                          part2: meta.projectCount ? (
                            <>
                              {" "}
                              <UiText message={"and"} />{" "}
                              <strong>
                                {meta.projectCount}{" "}
                                <UiText message={"projects"} />
                              </strong>
                            </>
                          ) : (
                            ``
                          ),
                          part3: <UiLabel text={ORGANIZATION_LOWER} />,
                        }}
                      />
                    </p>
                  ) : (
                    ``
                  )}
                </>
              ),
              danger: true,
            });
            if (!confirm) {
              return;
            }
            await appCtx.api.deleteTeam(team.id);
            await appCtx.reloadAppCtx();
            if (redirectOnDelete) {
              history.push(APP_ROUTES.allProjects.fill({}));
            } else {
              await onUpdate();
            }
          }}
        >
          <strong>
            <UiText message={"Delete"} />
          </strong>{" "}
          {<UiLabel text={ORGANIZATION_LOWER} />}
        </Menu.Item>,
      );
    });
  }

  return builder.build();
}

interface WorkspaceMenuProps {
  appCtx: AppCtx;
  workspace: ApiWorkspace;
  perms: ApiPermission[];
  onUpdate: () => Promise<void>;
  redirectOnDelete?: boolean;
  projectCount: number | undefined;
  onShare: () => void;
}

export function WorkspaceMenu(props: WorkspaceMenuProps) {
  const { t: studioUiT } = useI18n();

  const history = useHistory();
  const {
    appCtx,
    workspace,
    perms,
    onUpdate,
    redirectOnDelete,
    projectCount,
    onShare,
    ...rest
  } = props;

  const workspaceAccessLevel = getAccessLevelToResource(
    { type: "workspace", resource: workspace },
    appCtx.selfInfo,
    perms,
  );

  const teamAccessLevel = getAccessLevelToResource(
    { type: "team", resource: workspace.team },
    appCtx.selfInfo,
    perms,
  );

  return (
    <Menu {...rest}>
      <Menu.Item key="share" onClick={onShare}>
        <UiText message="Share" />
      </Menu.Item>
      <Menu.Item
        key="dataSources"
        onClick={() => {
          history.push(
            `${APP_ROUTES.workspace.fill({ workspaceId: workspace.id })}#tab=dataSources`,
          );
        }}
      >
        <UiText message="Data sources" />
      </Menu.Item>
      {accessLevelRank(teamAccessLevel) >= accessLevelRank("editor") &&
        workspace.team.featureTier?.editContentCreatorMode && (
          <Menu.Item
            onClick={async () => {
              const contentCreatorConfig = await promptContentCreatorConfig(
                appCtx,
                studioUiT('Content editor mode for "{name}"', {
                  name: workspace.name,
                }),
                mergeUiConfigs(
                  appCtx.appConfig.defaultContentCreatorConfig,
                  workspace.contentCreatorConfig ?? undefined,
                ),
                "content-editor",
              );

              if (contentCreatorConfig) {
                await appCtx.api.updateWorkspace(workspace.id, {
                  contentCreatorConfig,
                });
                await onUpdate();
              }
            }}
          >
            <strong>
              <UiText message={"Edit"} />
            </strong>{" "}
            <UiText message={"content creator mode"} />
          </Menu.Item>
        )}
      {accessLevelRank(teamAccessLevel) >= accessLevelRank("editor") && (
        <Menu.Item
          onClick={async () => {
            const teamId = await promptTeam(appCtx, workspace.team.id);
            if (!teamId) {
              return;
            }
            await maybeShowPaywall(
              appCtx,
              async () =>
                await appCtx.api.updateWorkspace(workspace.id, { teamId }),
              {
                title: studioUiT("Upgrade to move this workspace"),
                description: studioUiT(
                  "The destination organization does not support workspaces or it has no enough seats to move this workspace. Select a new plan and/or increase the number of seats to perform this action.",
                ),
              },
            );
            await appCtx.reloadAppCtx();
            await onUpdate();
          }}
        >
          <UiText
            message={"{part1} to another {part2}"}
            values={{
              part1: (
                <strong>
                  <UiText message={"Move"} />
                </strong>
              ),
              part2: <UiLabel text={ORGANIZATION_LOWER} />,
            }}
          />
        </Menu.Item>
      )}
      {accessLevelRank(workspaceAccessLevel) >= accessLevelRank("owner") && (
        <Menu.Item
          onClick={async () => {
            const confirm = await reactConfirm({
              title: studioUiT("Delete workspace"),
              message: (
                <>
                  <p>
                    <UiText
                      message={
                        "Are you sure you want to delete the workspace {part1}?"
                      }
                      values={{ part1: <strong>{workspace.name}</strong> }}
                    />
                  </p>
                  {projectCount ? (
                    <p>
                      <UiText
                        message={
                          "If you delete it, you will also lose its {part1}. If you want to keep those projects, please move them to a different workspace first."
                        }
                        values={{
                          part1: (
                            <strong>
                              {projectCount} <UiText message={"project"} />
                              {projectCount > 1 ? "s" : ""}
                            </strong>
                          ),
                        }}
                      />
                    </p>
                  ) : (
                    ``
                  )}
                </>
              ),
              danger: true,
            });
            if (!confirm) {
              return;
            }
            await appCtx.api.deleteWorkspace(workspace.id);
            await appCtx.reloadAppCtx();
            if (redirectOnDelete) {
              history.push(APP_ROUTES.org.fill({ teamId: workspace.team.id }));
            } else {
              await onUpdate();
            }
          }}
        >
          <strong>
            <UiText message={"Delete"} />
          </strong>{" "}
          <UiText message={"workspace"} />
        </Menu.Item>
      )}
    </Menu>
  );
}

async function promptTeam(
  appCtx: AppCtx,
  currentTeamId: TeamId,
): Promise<TeamId | undefined> {
  const selfInfo = ensure(appCtx.selfInfo, "Unexpected nullish selfInfo");
  const { teams: allTeams, perms } = appCtx;

  const teams = allTeams.filter(
    (t) =>
      t.id !== currentTeamId &&
      accessLevelRank(
        getAccessLevelToResource(
          { type: "team", resource: t },
          selfInfo,
          perms,
        ),
      ) >= accessLevelRank("editor"),
  );

  return await showTemporaryPrompt<TeamId | undefined>((onSubmit, onCancel) => (
    <TeamPrompt teams={teams} onSubmit={onSubmit} onCancel={onCancel} />
  ));
}

function TeamPrompt({
  teams,
  onSubmit,
  onCancel,
}: {
  teams: ApiTeam[];
  onSubmit: (teamId: TeamId | undefined) => void;
  onCancel: () => void;
}) {
  const [form] = Form.useForm();
  const formId = React.useId();
  return (
    <Modal
      title={null}
      open={true}

      okButtonProps={{ htmlType: "submit", form: formId }}
      okText={<UiText message="Move workspace" />}
      cancelText={<UiText message="Cancel" />}
      onCancel={onCancel}
      closable={false}
      wrapClassName="prompt-modal"
    >
      <Form
        id={formId}
        form={form}
        onFinish={(e) => {
          onSubmit(e.select ?? undefined);
        }}
        layout="vertical"
      >
        <Form.Item
          name="select"
          label={
            <UiText
              message="Select a destination {part1}:"
              values={{
                part1: translateUiLabel(getUiLocale(), ORGANIZATION_LOWER),
              }}
            />
          }
        >
          <Select name="select" autoFocus type="bordered">
            {teams.map((t) => (
              <Select.Option key={t.id} value={t.id}>
                {t.name}
              </Select.Option>
            ))}
            {teams.length === 0 && (
              <Select.Option value={null} isDisabled={true}>
                <UiText
                  message={"{part1} {part2} to move workspace into."}
                  values={{
                    part1: <UiText message={"No"} />,
                    part2: <UiLabel text={ORGANIZATION_PLURAL_LOWER} />,
                  }}
                />
              </Select.Option>
            )}
          </Select>
        </Form.Item>
      </Form>
    </Modal>
  );
}

async function promptContentCreatorConfig(
  appCtx: AppCtx,
  title: string,
  currentConfig: UiConfig,
  level: "workspace" | "team" | "content-editor",
): Promise<UiConfig | undefined> {
  return await showTemporaryPrompt<UiConfig | undefined>(
    (onSubmit, onCancel) => (
      <ContentEditorConfigModal
        title={title}
        appCtx={appCtx}
        level={level}
        onSubmit={onSubmit}
        onCancel={onCancel}
        config={currentConfig}
      />
    ),
  );
}
type PromptMoveToWorkspaceOperation = "Duplicate" | "Move";
// { result: "noWorkspace" } is used when user submitted the form choosing
// to move the project to their personal drafts space.
type PromptWorkspaceResponse = MakeADT<
  "result",
  {
    workspace: { workspace: ApiWorkspace; name?: string };
    noWorkspace: {};
  }
>;
export async function promptMoveToWorkspace(
  appCtx: AppCtx,
  currentWorkspaceId: WorkspaceId | null,
  allowNoWorkspace: boolean,
  operationLabel: PromptMoveToWorkspaceOperation,
  projectName?: string,
): Promise<PromptWorkspaceResponse | undefined> {
  return showTemporaryPrompt<PromptWorkspaceResponse | undefined>(
    (onSubmit, onCancel) => (
      <MoveToWorkspacePrompt
        appCtx={appCtx}
        allowNoWorkspace={allowNoWorkspace}
        confirmButtonMessage={operationLabel}
        message="Select a destination workspace:"
        noWorkspacesMessage="No workspaces available."
        selectedWorkspaceId={currentWorkspaceId ?? undefined}
        projectName={projectName}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    ),
  );
}

function MoveToWorkspacePrompt({
  appCtx,
  ...props
}: Omit<
  React.ComponentProps<typeof WorkspacePrompt>,
  "workspaces" | "allTeams"
> & {
  appCtx: AppCtx;
}) {
  const data = useAsyncStrict(async () => {
    await appCtx.reloadAppCtx();
    const selfInfo = ensure(appCtx.selfInfo, "Unexpected nullish selfInfo");
    return {
      workspaces: appCtx.workspaces.filter(
        (w) =>
          w.id !== props.selectedWorkspaceId &&
          accessLevelRank(
            getAccessLevelToResource(
              { type: "workspace", resource: w },
              selfInfo,
              appCtx.perms,
            ),
          ) >= accessLevelRank("editor"),
      ),
      allTeams: appCtx.getAllTeams(),
    };
  }, [appCtx, props.selectedWorkspaceId]);

  return (
    <WorkspacePrompt
      {...props}
      workspaces={data.value?.workspaces ?? []}
      allTeams={data.value?.allTeams ?? []}
      loading={data.loading}
      loadFailed={!!data.error}
    />
  );
}

interface PromptWorkspaceProps {
  workspaces: ApiWorkspace[];
  message: MessageKey;
  noWorkspacesMessage: MessageKey;
  confirmButtonMessage?: PromptMoveToWorkspaceOperation;
  selectedWorkspaceId?: WorkspaceId;
  allowNoWorkspace: boolean;
  allTeams: ApiTeam[];
  projectName?: string;
  loading?: boolean;
  loadFailed?: boolean;
}

export async function promptWorkspace(props: PromptWorkspaceProps) {
  return showTemporaryPrompt<PromptWorkspaceResponse | undefined>(
    (onSubmit, onCancel) => (
      <WorkspacePrompt {...props} onSubmit={onSubmit} onCancel={onCancel} />
    ),
  );
}

function WorkspacePrompt({
  workspaces,
  message,
  confirmButtonMessage,
  noWorkspacesMessage,
  selectedWorkspaceId,
  allowNoWorkspace,
  allTeams,
  projectName,
  loading = false,
  loadFailed = false,
  onSubmit,
  onCancel,
}: PromptWorkspaceProps & {
  onSubmit: (result: PromptWorkspaceResponse) => void;
  onCancel: () => void;
}) {
  const [form] = Form.useForm();
  const popupViewport = React.useRef<HTMLElement>(null);
  const formId = React.useId();
  const selected = Form.useWatch("select", form);
  const defaultNewName = projectName
    ? translate(getUiLocale(), "Copy of {name}", { name: projectName })
    : translate(getUiLocale(), "New Project");
  const teams = allTeams.filter((t) =>
    workspaces.find((w) => w.team.id === t.id),
  );

  return (
    <Modal
      open={true}
      okText={<UiText message={confirmButtonMessage ?? "Confirm"} />}
      cancelText={<UiText message="Cancel" />}
      okButtonProps={{
        htmlType: "submit",
        form: formId,
        disabled: loading || loadFailed || (!allowNoWorkspace && !selected),
      }}
      onCancel={onCancel}
      closable={false}
      wrapClassName="prompt-modal"
    >
      <Form
        id={formId}
        form={form}
        onFinish={(e) => {
          if (loading || loadFailed) {
            return;
          }
          const workspace = workspaces.find((w) => w.id === e.select);
          if (workspace) {
            onSubmit({
              result: "workspace",
              workspace,
              name: e.name || undefined,
            });
          } else {
            if (allowNoWorkspace) {
              onSubmit({ result: "noWorkspace" });
            } else {
              onCancel();
            }
          }
        }}
        layout="vertical"
      >
        {confirmButtonMessage === "Duplicate" && (
          <Form.Item
            name="name"
            label={<UiText message="Enter a name for the duplicated project" />}
          >
            <Textbox
              name="name"
              placeholder={defaultNewName}
              defaultValue={defaultNewName}
              styleType={["bordered"]}
              autoFocus
              data-test-id="promptName"
            />
          </Form.Item>
        )}
        <Form.Item name="select" label={<UiText message={message} />}>
          <AntdSelect
            autoFocus
            loading={loading}
            disabled={loading || loadFailed}
            aria-busy={loading}
            placeholder={
              <UiText message={loading ? "Loading…" : "Select..."} />
            }
            notFoundContent={<UiText message={noWorkspacesMessage} />}
            virtual={false}
            // Let the shared Scrollbar own scrolling; the option list fits its content.
            listHeight={(workspaces.length + teams.length + 1) * 40}
            popupRender={(menu) => (
              <Scrollbar ref={popupViewport} style={{ maxHeight: 256 }}>
                {menu}
              </Scrollbar>
            )}
            onInputKeyDown={() => {
              requestAnimationFrame(() => {
                popupViewport.current
                  ?.querySelector(".ant-select-item-option-active")
                  ?.scrollIntoView({ block: "nearest" });
              });
            }}
            options={[
              ...(selectedWorkspaceId && allowNoWorkspace
                ? [{ value: "", label: <UiLabel text={PERSONAL_WORKSPACE} /> }]
                : []),
              ...teams.map((team) => ({
                label: team.name,
                options: workspaces
                  .filter((workspace) => workspace.team.id === team.id)
                  .map((workspace) => ({
                    value: workspace.id,
                    label: workspace.name,
                  })),
              })),
            ]}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export async function promptNewTeam(appCtx: AppCtx, history: History) {
  const name = await reactPrompt({
    title: <UiText message="New organization" />,
    message: <UiText message="Name" />,
    actionText: <UiText message="Create" />,
    rules: [
      {
        required: true,
        whitespace: true,
        message: <UiText message="Required" />,
      },
    ],
  });
  if (!name) {
    return;
  }
  const { team } = await appCtx.api.createTeam(name.trim());
  await appCtx.reloadAppCtx();
  // Redirect to the team page immediately
  history.push(
    APP_ROUTES.org.fill({
      teamId: team.id,
    }),
  );
}

export async function promptNewWorkspace(
  appCtx: AppCtx,
  history: History,
  teamId: TeamId,
) {
  const name = await reactPrompt({
    title: <UiText message="New workspace" />,
    message: <UiText message="Name" />,
    actionText: <UiText message="Create" />,
    rules: [
      {
        required: true,
        whitespace: true,
        message: <UiText message="Required" />,
      },
    ],
  });
  if (!name) {
    return;
  }
  const { workspace } = await maybeShowPaywall(
    appCtx,
    async () =>
      await appCtx.api.createWorkspace({
        name: name.trim(),
        teamId,
      }),
    {
      title: translate(getUiLocale(), "Upgrade to create a shared workspace"),
      description: translate(
        getUiLocale(),
        "This organization's current plan does not support shared workspaces. Select a new plan to upgrade.",
      ),
    },
  );
  await appCtx.reloadAppCtx();
  history.push(
    APP_ROUTES.workspace.fill({
      workspaceId: workspace.id,
    }),
  );
}

export async function promptNewDatabase(
  appCtx: AppCtx,
  history: History,
  workspaceId: WorkspaceId,
) {
  const name = await reactPrompt({
    title: <UiText message="New CMS" />,
    message: <UiText message="Name" />,
    actionText: <UiText message="Create" />,
    rules: [
      {
        required: true,
        whitespace: true,
        message: <UiText message="Required" />,
      },
    ],
  });
  if (!name) {
    return;
  }
  const database = await appCtx.api.createDatabase(workspaceId, {
    name: name.trim(),
  });
  history.push(
    APP_ROUTES.cmsRoot.fill({
      databaseId: database.id,
    }),
  );
}

export async function promptNewTable(
  appCtx: AppCtx,
  history: History,
  databaseId: CmsDatabaseId,
) {
  const name = await reactPrompt({
    title: <UiText message="New CMS table" />,
    message: <UiText message="Name" />,
    actionText: <UiText message="Create" />,
    rules: [
      {
        required: true,
        whitespace: true,
        message: <UiText message="Required" />,
      },
    ],
  });
  if (!name) {
    return;
  }
  const table = await appCtx.api.createCmsTable(databaseId, {
    name: name.trim(),
    identifier: name.trim(),
  });
  history.push(
    APP_ROUTES.model.fill({
      databaseId,
      tableId: table.id,
    }),
  );
}
