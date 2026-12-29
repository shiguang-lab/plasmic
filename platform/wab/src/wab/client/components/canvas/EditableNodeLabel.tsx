import styles from "@/wab/client/components/canvas/EditableNodeLabel.module.sass";
import { Textbox } from "@/wab/client/components/widgets/Textbox";
import { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { ViewCtx } from "@/wab/client/studio-ctx/view-ctx";
import {
  InlineEdit,
  type InlineEditHelpers,
} from "@/wab/commons/components/InlineEdit";
import { cx, spawn } from "@/wab/shared/common";
import type { ArenaFrame } from "@/wab/shared/model/classes";
import * as React from "react";
import { useEffect } from "react";
import { useStore } from "zustand";

type EditableNodeLabelProps = {
  studioCtx: StudioCtx;
  viewCtx?: ViewCtx;
  className?: string;
  titleClassName?: string;
  displayName: string;
  icon?: React.ReactNode;
  nameable: ArenaFrame;
  titleRef?: React.RefObject<HTMLSpanElement | null>;
  canEdit?: boolean;
  onEditingChange?: (editing: boolean) => void;
  inverted?: boolean;
};

export function EditableNodeLabel(props: EditableNodeLabelProps) {
  return (
    <InlineEdit
      render={(helpers) => <EditableNodeLabelContent {...props} {...helpers} />}
    />
  );
}

function EditableNodeLabelContent(
  props: EditableNodeLabelProps & InlineEditHelpers,
) {
  const { editing, onStart, onDone } = props;
  const {
    studioCtx,
    viewCtx,
    className,
    titleClassName,
    displayName,
    icon,
    nameable,
    titleRef,
    canEdit = true,
    onEditingChange,
    inverted = false,
  } = props;

  const isRenamingFocused = useStore(studioCtx.renamingFocusedStore);
  const localTextRef = React.useRef<HTMLSpanElement | null>(null);
  const textRef = titleRef ?? localTextRef;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [editWidth, setEditWidth] = React.useState(75);

  const startEditing = React.useCallback(() => {
    if (!canEdit) {
      return;
    }
    const textEl = textRef.current;
    const measuredWidth = Math.max(
      textEl?.offsetWidth ?? 0,
      textEl?.scrollWidth ?? 0,
    );
    setEditWidth(Math.max(75, measuredWidth + 16));
    onStart();
  }, [canEdit, onStart, textRef]);

  useEffect(() => {
    onEditingChange?.(editing);
  }, [editing, onEditingChange]);

  useEffect(() => {
    return () => {
      onEditingChange?.(false);
    };
  }, [onEditingChange]);

  useEffect(() => {
    if (!isRenamingFocused) {
      return;
    }
    const isTarget =
      studioCtx.focusedFrame() === nameable ||
      studioCtx.hoverBoxControlledObj === nameable;
    if (isTarget) {
      if (!editing && canEdit) {
        startEditing();
      }
      studioCtx.endRenamingFocused();
    }
  }, [isRenamingFocused, editing, canEdit, nameable, studioCtx, startEditing]);

  useEffect(() => {
    if (!editing) {
      return;
    }
    const handleGlobalPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (
        containerRef.current &&
        target instanceof Node &&
        !containerRef.current.contains(target)
      ) {
        onDone();
      }
    };
    document.addEventListener("pointerdown", handleGlobalPointerDown, true);
    return () => {
      document.removeEventListener(
        "pointerdown",
        handleGlobalPointerDown,
        true,
      );
    };
  }, [editing, onDone]);

  return editing ? (
    <div
      ref={containerRef}
      className={cx(className, styles.container)}
      data-canvas-artboard-title-editor=""
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {icon && <div className="InlineIcon mr-sm">{icon}</div>}
      <RenameTextbox
        nameable={nameable}
        // We specify a key here to re-mount the Textbox when we
        // switch to a different node. That makes sure that our
        // onEdit handler will fire, and the current node is renamed.
        key={nameable.uid}
        className={inverted ? undefined : styles.editingInput}
        inputClassName={inverted ? undefined : styles.input}
        styleType={
          inverted
            ? ["seamless", "inverted", "autoheight"]
            : ["seamless", "autoheight"]
        }
        noOutline
        style={{ font: "inherit", color: inverted ? undefined : "inherit" }}
        wrapperProps={{
          style: {
            width: editWidth,
            minHeight: 0,
          },
        }}
        selectAllOnFocus
        autoFocus
        onBlur={onDone}
        onEnter={onDone}
        onEscape={onDone}
        skipEditOnEnter={true}
        onEdit={(name) => {
          spawn(
            studioCtx.changeUnsafe(() => {
              if (viewCtx) {
                viewCtx.getViewOps().renameNode(nameable, name);
              } else if (nameable.container.component.name) {
                nameable.container.component.name = name;
                nameable.name = "";
              } else {
                nameable.name = name;
              }
              onDone();
            }),
          );
        }}
      />
    </div>
  ) : icon ? (
    <div
      className={cx(className, styles.container)}
      onDoubleClick={canEdit ? startEditing : undefined}
    >
      <div className="InlineIcon mr-sm">{icon}</div>
      <span ref={textRef} className={titleClassName}>
        {displayName}
      </span>
    </div>
  ) : (
    <span
      ref={textRef}
      className={cx(className, titleClassName)}
      onDoubleClick={canEdit ? startEditing : undefined}
    >
      {displayName}
    </span>
  );
}

/** Capture the input default once for each editing target; drafts own subsequent text. */
function RenameTextbox({
  nameable,
  ...props
}: React.ComponentProps<typeof Textbox> & {
  nameable: ArenaFrame;
}) {
  const [initialName] = React.useState(
    () => nameable.container.component.name || nameable.name,
  );
  const finished = React.useRef(false);
  return (
    <Textbox
      {...props}
      defaultValue={initialName}
      onEscape={(value) => {
        finished.current = true;
        props.onEscape?.(value);
      }}
      onEdit={(value) => {
        // Textbox also commits edited inputs during its unmount cleanup.
        if (!finished.current) {
          finished.current = true;
          props.onEdit?.(value);
        }
      }}
    />
  );
}
