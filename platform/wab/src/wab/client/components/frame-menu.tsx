import {
  MenuBuilder,
  MenuItemContent,
} from "@/wab/client/components/menu-builder";
import {
  buildFrameExportTargets,
  copyTargetAsPng,
  openBatchExportDialog,
} from "@/wab/client/components/sidebar-tabs/export-helpers";
import { reactConfirm } from "@/wab/client/components/quick-modals";
import { getUiLocale } from "@/wab/client/i18n";
import { UiLabel, UiText } from "@/wab/client/i18n/UiText";
import { translate, translateUiLabel } from "@/wab/client/i18n/locales";
import { getComboForAction } from "@/wab/client/shortcuts/studio/studio-shortcuts";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import {
  FrameViewMode,
  isDuplicatableFrame,
  isMixedArena,
  isPageArena,
} from "@/wab/shared/Arenas";
import { ARENA_LOWER, FRAME_LOWER } from "@/wab/shared/Labels";
import { isFrameWithVariantCombo } from "@/wab/shared/Variants";
import { ensure } from "@/wab/shared/common";
import {
  isBaseVariantFrame,
  isGlobalVariantFrame,
} from "@/wab/shared/component-arenas";
import { Arena, ArenaFrame } from "@/wab/shared/model/classes";
import { Menu } from "antd";
import { ok } from "neverthrow";
import * as React from "react";

export function makeFrameMenu({
  viewCtx,
  onMenuClick,
  frame = viewCtx.arenaFrame(),
}: {
  viewCtx: ViewCtx;
  onMenuClick?: () => void;
  frame?: ArenaFrame;
}) {
  const originArena = ensure(viewCtx.studioCtx.currentArena, "A current arena is required to build the frame menu");
  const _canCreateComponentFromFrame = !frame.container.component.name;

  const isCombinationPageArenaFrame =
    isPageArena(originArena) &&
    originArena.customMatrix.rows.some((r) =>
      r.cols.some((c) => c.frame === frame),
    );

  const builder = new MenuBuilder();

  if (isDuplicatableFrame(originArena, frame)) {
    const onClickToDuplicate = () =>
      viewCtx.change(() => viewCtx.getViewOps().duplicate(frame));
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          onClick={onClickToDuplicate}
          key={`duplicate-${FRAME_LOWER}`}
        >
          <MenuItemContent shortcut={getComboForAction("DUPLICATE")}>
            <UiText message={"Duplicate"} /> {<UiLabel text={FRAME_LOWER} />}
          </MenuItemContent>
        </Menu.Item>,
      );
    });
  }

  if (isMixedArena(originArena)) {
    const otherArenas = viewCtx.studioCtx.site.arenas.filter(
      (it) => it.uid !== originArena?.uid && isMixedArena(it),
    );
    const onClickToMoveToArena = (destinationArena: Arena) => () =>
      viewCtx.studioCtx.changeUnsafe(() =>
        viewCtx.studioCtx
          .siteOps()
          .moveFrameToArena(originArena, frame, destinationArena),
      );
    builder.genSub(
      <UiText
        message="Move to {part1}..."
        values={{ part1: translateUiLabel(getUiLocale(), ARENA_LOWER) }}
      />,
      (push) => {
        for (const it of otherArenas) {
          push(
            <Menu.Item key={it.uid} onClick={onClickToMoveToArena(it)}>
              <MenuItemContent>{it.name}</MenuItemContent>
            </Menu.Item>,
          );
        }
        // eslint-disable-next-line @typescript-eslint/no-shadow
        builder.genSection(undefined, (push) => {
          push(
            <Menu.Item
              onClick={() =>
                viewCtx.studioCtx.changeUnsafe(() =>
                  onClickToMoveToArena(
                    viewCtx.studioCtx.tplMgr().addArena(frame.name),
                  ),
                )
              }
              key={`new-${ARENA_LOWER}`}
            >
              <MenuItemContent>
                <UiText message={"New"} /> {<UiLabel text={ARENA_LOWER} />}
              </MenuItemContent>
            </Menu.Item>,
          );
        });
      },
    );
  }

  if (_canCreateComponentFromFrame) {
    builder.genSection(undefined, (push) => {
      if (frame.viewMode === FrameViewMode.Stretch) {
        push(
          <Menu.Item
            key="extract-page"
            onClick={() =>
              viewCtx.getViewOps().convertFrameToComponent(undefined, "page")
            }
          >
            <MenuItemContent>
              <UiText message={"Convert to a Page"} />
            </MenuItemContent>
          </Menu.Item>,
        );
      }

      push(
        <Menu.Item
          key="extract-component"
          onClick={() =>
            viewCtx.getViewOps().convertFrameToComponent(undefined, "component")
          }
        >
          <MenuItemContent>
            <UiText message={"Convert to a reusable Component"} />
          </MenuItemContent>
        </Menu.Item>,
      );
    });
  }

  if (!isBaseVariantFrame(viewCtx.site, frame)) {
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          onClick={async () => viewCtx.getViewOps().deleteFrame(frame)}
          key={`delete-${FRAME_LOWER}`}
        >
          <MenuItemContent shortcut={getComboForAction("DELETE")}>
            {isPageArena(originArena) && !isCombinationPageArenaFrame
              ? translate(getUiLocale(), "Delete this screen size")
              : translate(getUiLocale(), "Delete {part1}", {
                  part1: translateUiLabel(getUiLocale(), FRAME_LOWER),
                })}
          </MenuItemContent>
        </Menu.Item>,
      );
    });
  }

  if (isPageArena(originArena) && isGlobalVariantFrame(originArena, frame)) {
    const globalVariant = frame.targetGlobalVariants[0];
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          onClick={async () => {
            const response = await reactConfirm({
              title: (
                <UiText
                  message="Delete {part1}"
                  values={{ part1: <UiLabel text={FRAME_LOWER} /> }}
                />
              ),
              message: (
                <>
                  <UiText
                    message={
                      "This will clear all overrides for this variant in the current page. Would you like to proceed?"
                    }
                  />
                </>
              ),
            });
            if (response) {
              await viewCtx.studioCtx.change(() => {
                viewCtx.studioCtx
                  .siteOps()
                  .removePageArenaVariant(originArena, globalVariant);
                return ok();
              });
            }
          }}
          key={`delete-global-variant-artboard`}
        >
          <MenuItemContent>
            <UiText
              message="Delete {frame} for {variant}"
              values={{
                frame: <UiLabel text={FRAME_LOWER} />,
                variant: <strong>{globalVariant.name}</strong>,
              }}
            />
          </MenuItemContent>
        </Menu.Item>,
      );
    });
  }

  if (
    (!isPageArena(originArena) &&
      isFrameWithVariantCombo({ site: viewCtx.site, frame })) ||
    isCombinationPageArenaFrame
  ) {
    builder.genSection(undefined, (push) => {
      push(
        <Menu.Item
          onClick={() =>
            viewCtx.change(() =>
              viewCtx.getViewOps().clearFrameComboSettings(frame),
            )
          }
          key={`clear-${FRAME_LOWER}`}
        >
          <MenuItemContent>
            <UiText message={"Clear settings for this combo"} />
          </MenuItemContent>
        </Menu.Item>,
      );
    });
  }

  builder.genSection(undefined, (push) => {
    push(
      <Menu.Item
        key="export-frame"
        onClick={() => {
          const targets = buildFrameExportTargets(viewCtx.studioCtx, [frame]);
          openBatchExportDialog(targets);
        }}
      >
        <MenuItemContent shortcut={getComboForAction("EXPORT_SELECTION")}>
          <UiText message={"Export…"} />
        </MenuItemContent>
      </Menu.Item>,
    );
    push(
      <Menu.Item
        key="copy-frame-as-png"
        onClick={() => {
          const [target] = buildFrameExportTargets(viewCtx.studioCtx, [frame]);
          if (target) {
            void copyTargetAsPng(viewCtx.studioCtx, target);
          }
        }}
      >
        <MenuItemContent>
          <UiText message={"Copy as PNG"} />
        </MenuItemContent>
      </Menu.Item>,
    );
  });

  return builder.build({ onMenuClick, menuName: "frame-menu" });
}
