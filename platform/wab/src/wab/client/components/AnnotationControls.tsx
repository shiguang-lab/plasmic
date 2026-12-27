import { useViewSelection } from "@/wab/client/studio-ctx/selection-state";
import { useShallow } from "zustand/react/shallow";
import { PanelSection } from "@/wab/client/components/sidebar/PanelSection";
import { ListBox, ListBoxItem } from "@/wab/client/components/widgets";
import { EditableLabel } from "@/wab/client/components/widgets/EditableLabel";
import { useViewCtx } from "@/wab/client/contexts/StudioContexts";
import { useI18n } from "@/wab/client/i18n";
import {
  Annotation,
  addAnnotation,
  getAnnotations,
} from "@/wab/shared/Annotations";
import { ensure, zeroWidthSpace } from "@/wab/shared/common";
import { Collapse } from "antd";
import React, { useState } from "react";

export function AnnotationControls() {
  const { t: uiT } = useI18n();
  const vc = useViewCtx();
  const target = useViewSelection(vc, (state) => state.targets[0]);
  const tplRef = useViewSelection(vc, (state) => state.tpls[0]);
  const [expanded, setExpanded] = useState<string | undefined>(undefined);

  const focusedTplRef =
    target?.kind === "slot" ? (target.slotOwner ?? target.tpl) : tplRef;
  const tpl = ensure(
    focusedTplRef ? vc.modelSnapshots.resolve(focusedTplRef) : null,
    "A focused template node is required to edit annotations",
  );

  return (
    <PanelSection title={uiT("Annotations")}>
      <ListBox
        appendPrepend={"append"}
        onAdd={() =>
          vc.change(() => {
            const annot = new Annotation("Unnamed", "Enter some content");
            addAnnotation(tpl, annot);
            setExpanded(annot.id);
          })
        }
        addText={uiT("Add annotation")}
      >
        {getAnnotations(tpl).map((annot, i) => (
          <ListBoxItem
            mainContent={
              <Collapse
                className={"mini-collapse"}
                activeKey={expanded}
                onChange={([key]) => setExpanded(key ? annot.id : undefined)}
              >
                <Collapse.Panel
                  showArrow={false}
                  key={annot.id}
                  header={
                    <EditableLabel
                      value={annot.name}
                      onEdit={(value) => vc.change(() => (annot.name = value))}
                    />
                  }
                >
                  <div style={{ marginTop: 4 }}>
                    <EditableLabel
                      value={annot.value || zeroWidthSpace}
                      onEdit={(value) => vc.change(() => (annot.value = value))}
                      labelFactory={(props) => <div {...props} />}
                      inputBoxFactory={(props) => (
                        <textarea
                          {...(props as React.ComponentProps<"textarea">)}
                        />
                      )}
                    />
                  </div>
                </Collapse.Panel>
              </Collapse>
            }
            index={i}
          />
        ))}
      </ListBox>
    </PanelSection>
  );
}
