
import { getUiLocale } from "@/wab/client/i18n";
import { translate } from "@/wab/client/i18n/locales";
import {
  isKnownNamedState,
  isKnownRenderExpr,
} from "@/wab/shared/model/classes";
/** @format */
import { showError, reportError } from "@/wab/client/ErrorNotifications";
import { ConnectToDBTableModal } from "@/wab/client/components/sidebar-tabs/DataSource/ConnectToDBTable";
import { updateOrCreateExpr } from "@/wab/client/components/sidebar-tabs/PropEditorRow";
import { htmlForComponentAction } from "@/wab/client/components/sidebar-tabs/component-action-html";
import { TplExpsProvider } from "@/wab/client/components/style-controls/StyleComponent";
import Button from "@/wab/client/components/widgets/Button";
import { htmlToTpl } from "@/wab/client/operations/html-to-tpl";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import { useProjectData } from "@/wab/client/studio-ctx/project-data-react";
import { formatWIError } from "@/wab/client/web-importer/errors";
import { ensureOk } from "@/wab/commons/neverthrow-utils";
import { BadRequestError } from "@/wab/shared/ApiErrors/errors";
import { getSlotParams } from "@/wab/shared/SlotUtils";
import { $$$ } from "@/wab/shared/TplQuery";
import { elementSchemaToTpl } from "@/wab/shared/code-components/code-components";
import { assert, ensure, hackyCast, maybe, spawn } from "@/wab/shared/common";
import { isCodeComponent } from "@/wab/shared/core/components";
import { codeLit } from "@/wab/shared/core/exprs";
import { SlotSelection } from "@/wab/shared/core/slots";
import { RenderExpr, TplComponent } from "@/wab/shared/model/classes";
import { Action, ActionProps, PlasmicElement } from "@plasmicapp/host";
import { ConfigProvider, notification } from "antd";
import domAlign from "dom-align";
import $ from "jquery";
     
import { ok } from "neverthrow";
import React from "react";
import { Root } from "react-dom/client";
import { useUnmount } from "react-use";

export const ComponentActionsSection = 
  function ComponentActionsSection(props: {
    viewCtx: ViewCtx;
    tpl: TplComponent;
    customTitle?: React.ReactNode;
    expsProvider: TplExpsProvider;
    componentPropValues: Record<string, any>;
    ccContextData: any;
    actions: Action<any>[];
  }) {
    const {
      viewCtx,
      tpl,
      expsProvider,
      actions,
      componentPropValues,
      ccContextData,
    } = props;
    return (
      <>
        {
          <div className="flex-col gap-xsm mb-xsm">
            {actions.map((action, idx) => {
              if (action.type == "button-action") {
                return (
                  <ButtonAction
                    key={`${idx}${action.label}`}
                    label={action.label}
                    onClick={action.onClick}
                    componentPropValues={componentPropValues}
                    ccContextData={ccContextData}
                    viewCtx={viewCtx}
                    expsProvider={expsProvider}
                    tplComp={tpl}
                  />
                );
              } else if (action.type == "custom-action") {
                return (
                  <CustomAction
                    key={idx}
                    control={action.control}
                    componentPropValues={componentPropValues}
                    ccContextData={ccContextData}
                    viewCtx={viewCtx}
                    expsProvider={expsProvider}
                    tplComp={tpl}
                  />
                );
              } else if (hackyCast(action).type === "form-schema") {
                return (
                  <ConnectToDBTableModal
                    key={idx}
                    viewCtx={viewCtx}
                    tpl={tpl}
                  />
                );
              } else {
                return null;
              }
            })}
          </div>
        }
      </>
    );
  }
;

export function useStudioOps(
  viewCtx: ViewCtx,
  node: HTMLDivElement | null,
  tplComp: TplComponent,
  expsProvider: TplExpsProvider,
): ActionProps<any>["studioOps"] {
  const canvasCtx = viewCtx.canvasCtx;
  const sub = canvasCtx.Sub;
  const { theme } = React.useContext(ConfigProvider.ConfigContext);
  const root = React.useRef<Root | null>(null);
  const [modalProps, setModalProps] = React.useState<null | {
    onClose?: () => void;
  }>(null);
  const showModal = React.useCallback(
    (props) => setModalProps(props),
    [setModalProps],
  );

  const FullScreenModal = React.useMemo(
    () =>
      sub.createModal({
        $,
        containerSelector: ".canvas-editor",
        title: "",
        studioDocument: document,
        domAlign,
        popupWidth: 1024,
      }),
    [sub],
  );

  React.useEffect(() => {
    if (!node) {
      return;
    }
    if (!root.current) {
      root.current = sub.ReactDOMClient.createRoot(node);
    }
    const modalElement = sub.React.createElement(
      sub.GenericErrorBoundary,
      {
        className: "error-boundary",
      },
      sub.React.createElement(FullScreenModal, {
        ...modalProps,
        show: !!modalProps,
        onClose: () => {
          modalProps?.onClose?.();
          setModalProps(null);
        },
      }),
    );
    const renderElement = sub.StudioControlsProvider
      ? sub.React.createElement(
          sub.StudioControlsProvider,
          { studioDocument: node.ownerDocument, theme },
          modalElement,
        )
      : modalElement;
    root.current.render(renderElement);
  }, [modalProps, sub, node, FullScreenModal, theme]);

  useUnmount(() => {
    if (root.current) {
      root.current.unmount();
      root.current = null;
    }
  });

  const refreshQueryData = React.useCallback(
    () => canvasCtx.refreshFetchedDataFromPlasmicQuery(),
    [canvasCtx],
  );

  const appendToSlot = React.useCallback(
    (element: PlasmicElement, slotName: string) => {
      const ownerComp =
        viewCtx.currentComponentCtx()?.component() ?? viewCtx.component;
      const maybeError = elementSchemaToTpl(viewCtx.site, ownerComp, element, {
        codeComponentsOnly: false,
      });
      if (maybeError.isErr()) {
        throw new BadRequestError(maybeError.error.message);
      }
      const { tpl, warnings: componentWarnings } = maybeError.value;

      componentWarnings.forEach((err) => {
        showError(err, { title: translate(getUiLocale(), "Operation failed") });
        if (err.shouldLogError) {
          reportError(new Error(err.message));
        }
      });

      const slotSel = new SlotSelection({
        tpl: tplComp,
        slotParam: ensure(
          getSlotParams(tplComp.component).find(
            (p) => p.variable.name === slotName,
          ),
          `Component must have a param named "${slotName}"`,
        ),
      });

      viewCtx.change(() => {
        viewCtx.getViewOps().tryInsertAsChild(tpl, slotSel);
        viewCtx.setStudioFocusByTpl(tplComp);
      });
    },
    [viewCtx, tplComp],
  );

  const removeFromSlotAt = React.useCallback(
    (pos: number, slotName: string) => {
      viewCtx.change(() => {
        const arg = $$$(tplComp).getSlotArg(slotName);
        const slotElements =
          arg && isKnownRenderExpr(arg.expr) ? arg.expr.tpl : [];
        if (pos >= 0 && pos < slotElements.length) {
          $$$(slotElements[pos]).tryRemove({ deep: true });
        } else {
          notification.error({
            message: translate(getUiLocale(), "Invalid child index"),
            description:
              slotElements.length > 0
                ? translate(
                    getUiLocale(),
                    "Index should be between 0 and {max}",
                    { max: slotElements.length - 1 },
                  )
                : translate(getUiLocale(), "Slot is empty"),
            duration: 0,
          });
        }
      });
    },
    [viewCtx, tplComp],
  );

  const replaceSlotContent = React.useCallback<
    ActionProps<any>["studioOps"]["replaceSlotContent"]
  >(
    async ({ slotName, html, props = {} }) => {
      const vtm = viewCtx.variantTplMgr();
      const param = ensure(
        getSlotParams(tplComp.component).find(
          (p) => p.variable.name === slotName,
        ),
        `Component must have a slot named "${slotName}"`,
      );
      const existing = expsProvider
        .effectiveVs()
        .args.find((arg) => arg.param === param)?.expr;
      assert(
        !isKnownRenderExpr(existing) || !existing.tpl.length,
        "This slot already has content. Edit the existing template to preserve your changes.",
      );
      const parsed = ensureOk(
        await htmlToTpl(
          htmlForComponentAction(html, viewCtx.site, tplComp.component),
          {
            site: viewCtx.site,
            vtm,
            appCtx: viewCtx.studioCtx.appCtx,
            pageHrefs: true,
            getCodeComponentMeta: (component) => viewCtx.studioCtx.getCodeComponentMeta(component),
          },
        ),
      );
      assert(
        !parsed.errors.length,
        parsed.errors.map(formatWIError).join("; "),
      );
      await viewCtx.change(() => {
        const current = expsProvider
          .effectiveVs()
          .args.find((arg) => arg.param === param)?.expr;
        assert(
          !isKnownRenderExpr(current) || !current.tpl.length,
          "This slot already has content. Edit the existing template to preserve your changes.",
        );
        const errors = parsed.finalize({
          component: viewCtx.currentComponent(),
          tplMgr: viewCtx.tplMgr(),
          ccRegistry: viewCtx.studioCtx.codeComponentsRegistry,
        });
        assert(!errors.length, errors.map(formatWIError).join("; "));
        $$$(tplComp).setSlotArgForParam(
          param,
          new RenderExpr({ tpl: parsed.tpls }),
        );
        for (const [name, value] of Object.entries(props)) {
          const prop = ensure(
            tplComp.component.params.find((p) => p.variable.name === name),
            `Unknown prop ${name}`,
          );
          vtm.setArg(tplComp, prop.variable, codeLit(value));
        }
        viewCtx.setStudioFocusByTpl(tplComp);
      });
    },
    [viewCtx, tplComp, expsProvider],
  );

  const updateStates = React.useCallback(
    (newValues: any) => {
      if (typeof newValues !== "object") {
        return;
      }
      Object.keys(newValues).forEach((stateName) => {
        const val = newValues[stateName];
        const state = tplComp.component.states.find(
          (_state) => isKnownNamedState(_state) && _state.name === stateName,
        );
        if (!state) {
          return;
        }
        // `state` belongs to the code component, and is shared by every
        // instance, so we need to differentiate by matching on `tplNode`.`
        const implicitState = viewCtx
          .currentComponent()
          .states.find(
            (_state) =>
              _state.implicitState === state && _state.tplNode === tplComp,
          );
        if (!implicitState) {
          return;
        }
        viewCtx.setCanvasStateValue(implicitState, val);
      });
    },
    [viewCtx, expsProvider, tplComp],
  );

  const updateProps = React.useCallback(
    (newValues: any) => {
      const vtm = viewCtx.variantTplMgr();
      viewCtx.change(() => {
        if (typeof newValues !== "object") {
          return;
        }
        Object.keys(newValues).forEach((prop) => {
          const val = newValues[prop];
          const param = tplComp.component.params.find(
            (_param) => _param.variable.name === prop,
          );
          if (!param) {
            return;
          }
          if (val !== undefined) {
            const effectiveVs = expsProvider.effectiveVs();
            const arg = effectiveVs.args.find((_arg) => _arg.param === param);
            const curExpr =
              maybe(arg, (x) => x.expr) ||
              (isCodeComponent(tplComp.component) && param.defaultExpr) ||
              undefined;

            const newExpr = updateOrCreateExpr(
              curExpr,
              param.type,
              val,
              tplComp,
              viewCtx,
            );

            vtm.setArg(tplComp, param.variable, newExpr);
          } else {
            vtm.delArg(tplComp, param.variable);
          }
        });
      });
    },
    [viewCtx, expsProvider, tplComp],
  );

  const studioOps = React.useMemo(
    () => ({
      showModal,
      refreshQueryData,
      appendToSlot,
      replaceSlotContent,
      removeFromSlotAt,
      updateProps,
      updateStates,
    }),
    [
      showModal,
      refreshQueryData,
      appendToSlot,
      replaceSlotContent,
      removeFromSlotAt,
      updateProps,
      updateStates,
    ],
  );
  return studioOps;
}

function ButtonAction<P>({
  label,
  onClick,
  componentPropValues,
  ccContextData,
  viewCtx,
  expsProvider,
  tplComp,
}: {
  label: string;
  onClick: (props: ActionProps<P>) => void;
  componentPropValues: P;
  ccContextData: any;
  viewCtx: ViewCtx;
  expsProvider: TplExpsProvider;
  tplComp: TplComponent;
}) {
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
  const studioOps = useStudioOps(
    viewCtx,
    container,
    tplComp,
    expsProvider,
  );
  const projectData = useProjectData(viewCtx.studioCtx);

  return (
    <>
      <Button
        onClick={() => {
          spawn(
            viewCtx.studioCtx
              .change(() =>
                ok(
                  onClick({
                    componentProps: componentPropValues,
                    contextData: ccContextData,
                    studioOps: studioOps,
                    projectData: projectData,
                    studioDocument: document,
                  }),
                ),
              )
              .then(ensureOk)
              .catch((error) => {
                showError(error, { title: translate(getUiLocale(), "Component action failed") });
                reportError(error);
              }),
          );
        }}
      >
        {label}
      </Button>
      <div ref={setContainer} style={{ display: "contents" }} />
    </>
  );
}

function CustomAction<P>({
  control,
  componentPropValues,
  ccContextData,
  viewCtx,
  expsProvider,
  tplComp,
}: {
  control: React.ComponentType<ActionProps<P>>;
  componentPropValues: P;
  ccContextData: any;
  viewCtx: ViewCtx;
  expsProvider: TplExpsProvider;
  tplComp: TplComponent;
}) {
  const sub = viewCtx.canvasCtx.Sub;
  const { theme } = React.useContext(ConfigProvider.ConfigContext);
  const [actionContainer, setActionContainer] = React.useState<HTMLDivElement | null>(null);
  const actionRoot = React.useRef<Root | null>(null);
  const [modalContainer, setModalContainer] = React.useState<HTMLDivElement | null>(null);
  const studioOps = useStudioOps(
    viewCtx,
    modalContainer,
    tplComp,
    expsProvider,
  );
  const projectData = useProjectData(viewCtx.studioCtx);

  React.useEffect(() => () => {
    actionRoot.current?.unmount();
    actionRoot.current = null;
  }, []);

  React.useEffect(() => {
    const node = actionContainer;
    if (!node) {
      return;
    }
    if (!actionRoot.current) {
      actionRoot.current = sub.ReactDOMClient.createRoot(node);
    }
    const actionElement = sub.React.createElement(
      sub.GenericErrorBoundary,
      {
        className: "error-boundary",
      },
      sub.React.createElement(control, {
        componentProps: componentPropValues,
        contextData: ccContextData,
        studioOps: studioOps,
        projectData: projectData,
        studioDocument: window.document,
      }),
    );
    const renderElement = sub.StudioControlsProvider
      ? sub.React.createElement(
          sub.StudioControlsProvider,
          { studioDocument: node.ownerDocument, theme },
          actionElement,
        )
      : actionElement;
    actionRoot.current.render(renderElement);
  }, [
    actionContainer,
    componentPropValues,
    ccContextData,
    studioOps,
    sub,
    theme,
    control,
    projectData,
  ]);

  return (
    <>
      <div ref={setActionContainer} style={{ display: "contents" }} />
      <div ref={setModalContainer} style={{ display: "contents" }} />
    </>
  );
}
