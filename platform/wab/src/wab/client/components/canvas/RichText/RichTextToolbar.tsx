import { useStudioArena } from "@/wab/client/studio-ctx/arena-state";
import { CustomCssProps } from "@/wab/client/components/canvas/CanvasText";
import {
  hasValidSlateSelection,
  marksForToolbar,
  TplTagElement,
} from "@/wab/client/components/canvas/slate";
import { SidebarModalProvider } from "@/wab/client/components/sidebar/SidebarModal";
import Button from "@/wab/client/components/widgets/Button";
import {
  ColorPicker,
} from "@/wab/client/components/widgets/ColorPicker";
import { useClientTokenValue } from "@/wab/client/components/widgets/ColorPicker/client-token-resolver";
import { useStyleTokenRefs } from "@/wab/client/studio-ctx/style-token-ref-inputs";
import { VariantedStylesHelper } from "@/wab/shared/VariantedStylesHelper";
import { useStore } from "zustand";
import { Icon } from "@/wab/client/components/widgets/Icon";
import Select from "@/wab/client/components/widgets/Select";
import { TriggerTarget } from "@/wab/client/components/widgets/TriggerAnchor";
import { useStudioCtx } from "@/wab/client/contexts/StudioContexts";
import { isForwardedFrameInteraction } from "@/wab/client/frame-ctx/frame-interactions";
import { useI18n } from "@/wab/client/i18n";
import { UiText } from "@/wab/client/i18n/UiText";
import StrikeIcon from "@/wab/client/plasmic/plasmic_kit/PlasmicIcon__Strike";
import BoldsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__BoldSvg";
import CodesvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__CodeSvg";
import HeadingsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__HeadingSvg";
import ItalicsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__ItalicSvg";
import OrderedListsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__OrderedListSvg";
import SubscriptIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__Subscript";
import SuperscriptIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__Superscript";
import TextsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__TextSvg";
import UnderlinesvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__UnderlineSvg";
import UnorderedListsvgIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__UnorderedListSvg";
import {
  DefaultRichTextToolbarProps,
  PlasmicRichTextToolbar,
} from "@/wab/client/plasmic/plasmic_kit_rich_text_toolbar/PlasmicRichTextToolbar";
import { EditingTextContext } from "@/wab/client/studio-ctx/view-ctx";
import { fontWeightOptions } from "@/wab/client/typography-utils";
import { INTERACT_OUTSIDE_EXCEPTION_SELECTORS } from "@/wab/commons/components/OnClickAway";
import { mergeRefs } from "@/wab/commons/components/ReactUtil";
import { spawn } from "@/wab/shared/common";
import {
  tagDisplayLabel,
  TagName,
  TextInlineTag,
  textInlineTags,
} from "@/wab/shared/html";
import { HTMLElementRefOf } from "@plasmicapp/react-web";
import { Menu, Popover } from "antd";
import * as React from "react";
import { Editor, Range, Element as SlateElement, Text } from "slate";

type BlockElement = {
  tag: TagName;
  icon: (props: any) => React.JSX.Element;
  label: string;
};

const INLINE_TAG_ICONS: Record<
  Exclude<TextInlineTag, "a">,
  (props: any) => React.JSX.Element
> = {
  code: CodesvgIcon,
  span: TextsvgIcon,
  strong: BoldsvgIcon,
  b: BoldsvgIcon,
  i: ItalicsvgIcon,
  em: ItalicsvgIcon,
  sub: SubscriptIcon,
  sup: SuperscriptIcon,
};

const blocks: BlockElement[] = [
  {
    tag: "h1",
    icon: HeadingsvgIcon,
    label: "Heading 1",
  },
  {
    tag: "h2",
    icon: HeadingsvgIcon,
    label: "Heading 2",
  },
  {
    tag: "h3",
    icon: HeadingsvgIcon,
    label: "Heading 3",
  },
  {
    tag: "h4",
    icon: HeadingsvgIcon,
    label: "Heading 4",
  },
  {
    tag: "h5",
    icon: HeadingsvgIcon,
    label: "Heading 5",
  },
  {
    tag: "h6",
    icon: HeadingsvgIcon,
    label: "Heading 6",
  },
  {
    tag: "ul",
    icon: UnorderedListsvgIcon,
    label: "Bulleted list",
  },
  {
    tag: "ol",
    icon: OrderedListsvgIcon,
    label: "Numbered list",
  },
  {
    tag: "blockquote",
    icon: TextsvgIcon,
    label: "Blockquote",
  },
  {
    tag: "pre",
    icon: CodesvgIcon,
    label: "Code",
  },
];

// Studio popups and chrome widgets that retain the current text edit.
// Forwarded canvas notifications are handled separately by canvas selection.
const KEEP_EDITING_SELECTORS = [
  ...INTERACT_OUTSIDE_EXCEPTION_SELECTORS,
  // The link prompt's mask. Clicking away should not end the editing session.
  ".ant-modal-root",
].join(",");

interface RichTextToolbarProps extends DefaultRichTextToolbarProps {
  ctx: EditingTextContext;
}

function RichTextToolbar_(
  { ctx, ...props }: RichTextToolbarProps,
  ref: HTMLElementRefOf<"div">,
) {
  const { t: studioUiT, label: uiLabel } = useI18n();

  const { t: uiT } = useI18n();
  // This is just a wrapper to use the run() function from
  // viewCtx.editingTextContext() with no need to check if it's undefined.
  const runInEditor = (action: string, params?: any) => {
    if (ctx.run) {
      spawn(ctx.run(action, params));
    }
  };

  const markCss = (cssProps: React.CSSProperties, toggle = true) => {
    runInEditor("CUSTOM_CSS", { props: cssProps, toggle } as CustomCssProps);
  };

  // Current marks (i.e. CSS props applied to current selection).
  const [marks, setMarks] = React.useState<Omit<Text, "text">>({});
  const fontWeight = marks["font-weight"];
  const fontStyle = marks["font-style"];
  const textDecorationLine = marks["text-decoration-line"];

  // Current block tag (e.g. "h1", "ul" or undefined for no block).
  const [block, setBlock] = React.useState<TagName | undefined>(undefined);

  const studioCtx = useStudioCtx();
  const focusedMode = useStudioArena(studioCtx, (state) => state.focusedMode);
  const colorContext = React.useMemo(() => new VariantedStylesHelper(), []);
  const colorInput = useStyleTokenRefs(studioCtx, [marks.color ?? ""], colorContext, "ColorDirectSorted", (snapshot) => snapshot.rows[0]);
  const colorToken = colorInput.selected?.resolved;
  const tokenColor = useClientTokenValue(colorToken?.value, colorToken, colorInput.lifetime);
  const maybeRealColor = colorToken ? tokenColor : marks.color;

  // TODO: We default color to black, but maybe we could default it to the
  // effective color of the current TplText.
  const currentColor = maybeRealColor ?? "#000000";

  const [colorPickerVisible, setColorPickerVisible] = React.useState(false);

  // End (and commit) the editing session on clicks in the studio chrome
  // outside the toolbar.
  const rootElt = React.useRef<HTMLDivElement | null>(null);
  const rootRef = React.useCallback((element: HTMLDivElement | null) => mergeRefs(ref, rootElt)(element), [ref]);
  React.useEffect(() => {
    const listener = (e: PointerEvent) => {
      if (isForwardedFrameInteraction(e)) {
        return;
      }
      const target = e.target;
      if (
        e.button === 0 &&
        target instanceof Element &&
        !target.closest(KEEP_EDITING_SELECTORS) &&
        !rootElt.current?.contains(target)
      ) {
        studioCtx.focusedViewCtx()?.tryBlurEditingText();
      }
    };
    document.addEventListener("pointerdown", listener, true);
    return () => document.removeEventListener("pointerdown", listener, true);
  }, [studioCtx]);

  React.useEffect(() => {
    const { editor } = ctx;
    if (!editor) {
      return;
    }

    // If the color picker is visible and the selection is collapsed, then
    // hide the color picker. We check if selection is collapsed because
    // otherwise we would hide the color picker when a color is picked,
    // because adding marks to an unmarked text changes the selection path.
    if (
      editor.selection &&
      Range.isCollapsed(editor.selection)
    ) {
      setColorPickerVisible(false);
    }

    // Update current block.
    if (!hasValidSlateSelection(editor)) {
      return;
    }
    const blockElement = Editor.above(editor, {
      match: (n) =>
        SlateElement.isElement(n) &&
        Editor.isBlock(editor, n) &&
        n.type === "TplTag" &&
        n.tag !== "li",
    })?.[0] as TplTagElement | undefined;
    setBlock(blockElement?.tag);

    // Update marks (CSS props in current selection).
    if (!hasValidSlateSelection(editor, true)) {
      setMarks({});
      return;
    }
    setMarks(marksForToolbar(editor) ?? {});
  }, [ctx]);

  const showBlock = useStore(studioCtx.uiEnvironment.store, (state) => state.canEditTag);

  const inlineMenuItems = textInlineTags
    // "a" is handled by the dedicated Link button, which prompts for an href.
    .filter((tag): tag is Exclude<TextInlineTag, "a"> => tag !== "a")
    .map((tag) => ({
      tag,
      label: tagDisplayLabel(tag),
      icon: INLINE_TAG_ICONS[tag],
    }));

  return (
    <SidebarModalProvider>
      <PlasmicRichTextToolbar
        {...props}
        root={{ ref: rootRef }}
        style={{
          position: "absolute",
          top: focusedMode ? 60 : 12,
        }}
        hideBlock={!showBlock}
        block={{
          props: {
            "aria-label": studioUiT("Block type"),
            children: [
              ...blocks.map((b) => (
                <Select.Option
                  key={b.tag}
                  value={b.tag}
                  aria-label={uiLabel(b.label)}
                  textValue={uiLabel(b.label)}
                >
                  <Icon icon={b.icon} style={{ marginRight: 4 }} />{" "}
                  {uiLabel(b.label)}
                </Select.Option>
              )),
              <Select.Option
                key={null}
                value={null}
                textValue={studioUiT("Default")}
              >
                <Icon icon={TextsvgIcon} style={{ marginRight: 4 }} />
                <UiText message={"Default"} />
              </Select.Option>,
            ],
            onChange: (tag) => runInEditor("WRAP_BLOCK", tag),
            value: block || null,
          },
        }}
        currentColor={{
          style: {
            background: currentColor,
          },
        }}
        color={{
          wrap: (node) => (
            <Popover
              open={colorPickerVisible}
              onOpenChange={(visible) => {
                setColorPickerVisible(visible);
                markCss({ color: currentColor }, false);
              }}
              motion={{ motionName: "" }}
              content={() =>
                colorPickerVisible && (
                  <div style={{ width: 250 }}>
                    <ColorPicker
                      color={currentColor}
                      onChange={(color: string) => {
                        const { editor } = ctx;
                        const oldColor = (editor ? Editor.marks(editor) : {})
                          ?.color;
                        if (oldColor !== color) {
                          markCss({ color }, false);
                        }
                      }}
                    />
                    <div style={{ marginTop: 8 }}>
                      <Button
                        onClick={() => {
                          markCss({ color: undefined });
                          setColorPickerVisible(false);
                        }}
                      >
                        <UiText message={"Unset color"} />
                      </Button>
                    </div>
                  </div>
                )
              }
              trigger="click"
            >
              <TriggerTarget>{node}</TriggerTarget>
            </Popover>
          ),
        }}
        fontWeight={{
          props: {
            "aria-label": studioUiT("Bold"),
            type: fontWeight ? ["noDivider", "secondary"] : "noDivider",
            onClick: () => {
              if (fontWeight) {
                markCss({ fontWeight: undefined });
              } else {
                runInEditor("BOLD");
              }
            },
            menu: () => (
              <Menu>
                {fontWeightOptions.map((option) => (
                  <Menu.Item
                    aria-label={uiLabel(option.label)}
                    key={option.value}
                    onClick={() =>
                      markCss({ fontWeight: `${option.value}` as any })
                    }
                  >
                    {option.value} - {uiLabel(option.label)}
                  </Menu.Item>
                ))}
                <Menu.Item
                  aria-label={uiT("Unset")}
                  onClick={() => markCss({ fontWeight: undefined })}
                >
                  <UiText message={"Unset"} />
                </Menu.Item>
              </Menu>
            ),
          },
        }}
        fontStyle={{
          props: {
            type: fontStyle ? "secondary" : undefined,
            onClick: () => runInEditor("ITALIC"),
          },
        }}
        textDecoration={{
          props: {
            "aria-label": uiT("Underline"),
            type: textDecorationLine ? ["noDivider", "secondary"] : "noDivider",
            onClick: () => runInEditor("UNDERLINE"),
            menu: () => (
              <Menu>
                <Menu.Item
                  key="underline"
                  aria-label={uiT("Underline")}
                  onClick={() => runInEditor("UNDERLINE")}
                >
                  <Icon icon={UnderlinesvgIcon} />
                  <UiText message={"Underline"} />
                </Menu.Item>
                <Menu.Item
                  key="line-through"
                  aria-label={uiT("Strikethrough")}
                  onClick={() => runInEditor("STRIKETHROUGH")}
                >
                  <Icon icon={StrikeIcon} />{" "}
                  <UiText message={"Strikethrough"} />
                </Menu.Item>
                <Menu.Item
                  aria-label={uiT("Unset")}
                  onClick={() => markCss({ textDecorationLine: undefined })}
                >
                  <UiText message={"Unset"} />
                </Menu.Item>
              </Menu>
            ),
          },
        }}
        inline={{
          // TODO: Make button active if selection has link, code or span.
          props: {
            "aria-label": uiT("Link"),
            onClick: () => runInEditor("LINK"),
            menu: () => (
              <Menu>
                {inlineMenuItems.map((item) => (
                  <Menu.Item
                    key={item.tag}
                    aria-label={uiLabel(item.label)}
                    onClick={() => runInEditor("WRAP_INLINE", item.tag)}
                  >
                    <Icon icon={item.icon} style={{ marginRight: 4 }} />
                    {uiLabel(item.label)}
                  </Menu.Item>
                ))}
              </Menu>
            ),
          },
        }}
      />
    </SidebarModalProvider>
  );
}

const RichTextToolbar = React.memo(React.forwardRef(RichTextToolbar_));
export default RichTextToolbar;
