import { DocsPortalCtx } from "@/wab/client/components/docs/DocsPortalCtx";
import { PlasmicComponentListItem } from "@/wab/client/plasmic/plasmic_kit_docs_portal/PlasmicComponentListItem";
import { DocsComponentRow, useDocsFocusedComponentRef } from "@/wab/client/components/docs/DocsModelResources";
import * as React from "react";

interface ComponentListItemProps {
  docsCtx: DocsPortalCtx;
  component: DocsComponentRow;
}

function ComponentListItem(
  props: ComponentListItemProps,
) {
  const { component, docsCtx } = props;
  const focused = useDocsFocusedComponentRef(docsCtx);
  const selected = focused === component.ref;
  return (
    <PlasmicComponentListItem isSelected={selected}>
      {component.name}
    </PlasmicComponentListItem>
  );
}

export default ComponentListItem;
