import sty from "@/wab/client/components/menus/FrameSizeMenu.module.sass";
import { UiText } from "@/wab/client/i18n/UiText";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { FrameSize, frameSizeGroups } from "@/wab/shared/responsiveness";
import { Menu } from "antd";
import React from "react";

export function makeFrameSizeMenu({
  onClick,
  onSelectCustom,
  studioCtx,
}: {
  onClick: (size: FrameSize) => void;
  onSelectCustom?: () => void;
  studioCtx: StudioCtx;
}) {
  const sizes = frameSizeGroups.flatMap((group) => group.sizes);
  return (
    <Menu>
      {sizes.map((size) => (
        <Menu.Item key={size.name} onClick={() => onClick(size)}>
          <span className={sty.screenSizeMenuItem}>
            {size.name}{" "}
            <div className={sty.screenSizeDims}>
              {size.width} x {size.height}
            </div>
          </span>
        </Menu.Item>
      ))}
      {onSelectCustom && (
        <Menu.Item key="custom" onClick={onSelectCustom}>
          <UiText message={"Custom"} />
        </Menu.Item>
      )}
      <Menu.Divider />
      <Menu.Item
        onClick={() =>
          studioCtx.switchLeftTab("responsiveness", {
            highlight: true,
          })
        }
      >
        <UiText message={"Edit breakpoints"} />
      </Menu.Item>
    </Menu>
  );
}
