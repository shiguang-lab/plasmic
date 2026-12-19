import { DocsPortalCtx } from "@/wab/client/components/docs/DocsPortalCtx";
import { ImagePreview } from "@/wab/client/components/style-controls/ImageSelector";
import {
  DefaultImageListItemProps,
  PlasmicImageListItem,
} from "@/wab/client/plasmic/plasmic_kit_docs_portal/PlasmicImageListItem";
import { ensure } from "@/wab/shared/common";
import { DocsIconRow, useDocsFocusedIconRef } from "@/wab/client/components/docs/DocsModelResources";
import * as React from "react";

interface ImageListItemProps extends Omit<DefaultImageListItemProps, "icon"> {
  icon: DocsIconRow;
  docsCtx: DocsPortalCtx;
}

function ImageListItem(
  props: ImageListItemProps,
) {
  const { icon, docsCtx, ...rest } = props;
  const focused = useDocsFocusedIconRef(docsCtx);
  const selected = focused === icon.ref;
  return (
    <PlasmicImageListItem
      {...rest}
      isSelected={selected}
      icon={
        <ImagePreview
          uri={ensure(icon.dataUri, "must have dataUri")}
          className="mr-ch"
          style={{
            width: 16,
            height: 16,
          }}
        />
      }
    >
      {icon.name}
    </PlasmicImageListItem>
  );
}

export default ImageListItem;
