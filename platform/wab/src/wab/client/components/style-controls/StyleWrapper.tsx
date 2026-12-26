import {
  StyleTargetContext,
  WithStyleContextMenu,
} from "@/wab/client/components/style-controls/StyleComponent";
import { ensure, ensureArray } from "@/wab/shared/common";
import * as React from "react";

export function StyleWrapper(props: {
  styleName: string | string[];
  showDefinedIndicator?: boolean;
  displayStyleName?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const { styleName, displayStyleName, className } = props;
  const context = React.useContext(StyleTargetContext);
  const sc = ensure(context, "StyleWrapper requires a StyleTarget");
  const styleNames = ensureArray(styleName);
    return (
      <WithStyleContextMenu
        className={`style-wrapper ${className}`}
        styleNames={styleNames}
        displayStyleName={displayStyleName}
        sc={sc}
      >
        {props.children}
      </WithStyleContextMenu>
    );
}

