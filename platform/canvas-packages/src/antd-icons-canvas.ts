import AntdIcon from "@ant-design/icons/es/components/AntdIcon";
import type { IconDefinition } from "@ant-design/icons-svg/lib/types";
import registerComponent from "@plasmicapp/host/registerComponent";
import * as React from "react";

type IconTheme = "outlined" | "filled" | "twotone";

interface RawIconNode {
  tag: string;
  attrs?: Record<string, string | number | boolean>;
  children?: RawIconNode[];
}

export type CompactAntdIconDef = readonly [
  name: string,
  theme: IconTheme,
  icon: RawIconNode,
];

interface AntdIconsCanvasRuntime {
  register(defs: Record<string, CompactAntdIconDef>): number;
  has(exportName: string): boolean;
  getRegisteredNames(): string[];
}

const SECTIONS: Record<IconTheme, string> = {
  outlined: "Outlined",
  filled: "Filled",
  twotone: "Two Tone",
};

function resolveTwoToneNode(
  node: RawIconNode,
  primaryColor: string,
  secondaryColor: string,
): RawIconNode {
  let attrs = node.attrs;
  if (attrs) {
    let copied = false;
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value === "$p" || value === "$s") {
        if (!copied) {
          attrs = { ...attrs };
          copied = true;
        }
        attrs[key] = value === "$p" ? primaryColor : secondaryColor;
      }
    }
  }
  const children = node.children
    ? node.children.map((child) =>
        resolveTwoToneNode(child, primaryColor, secondaryColor),
      )
    : undefined;
  return children ? { ...node, attrs, children } : { ...node, attrs };
}

function toIconDefinition([name, theme, svgNode]: CompactAntdIconDef): IconDefinition {
  if (theme === "twotone") {
    return {
      name,
      theme,
      icon: (primaryColor: string, secondaryColor: string) =>
        resolveTwoToneNode(svgNode, primaryColor, secondaryColor) as any,
    };
  }
  return {
    name,
    theme,
    icon: svgNode as any,
  };
}

function installRuntime(): AntdIconsCanvasRuntime {
  const win = (typeof window !== "undefined" ? window : globalThis) as Record<string, any>;
  if (win.__PlasmicAntdIconsCanvas) {
    return win.__PlasmicAntdIconsCanvas as AntdIconsCanvasRuntime;
  }

  const registered = new Map<string, React.ComponentType<any>>();

  const has = (exportName: string): boolean => {
    if (registered.has(exportName)) {
      return true;
    }
    const registry = win.__PlasmicComponentRegistry;
    if (Array.isArray(registry)) {
      const fullName = `plasmic-antd-icon-${exportName}`;
      return registry.some((entry: any) => entry?.meta?.name === fullName);
    }
    return false;
  };

  const register = (defs: Record<string, CompactAntdIconDef>): number => {
    let added = 0;
    const registry = win.__PlasmicComponentRegistry;
    const existingNames = new Set<string>();
    if (Array.isArray(registry)) {
      for (const entry of registry) {
        if (entry?.meta?.name) {
          existingNames.add(entry.meta.name);
        }
      }
    }
    for (const exportName of Object.keys(defs)) {
      const fullName = `plasmic-antd-icon-${exportName}`;
      if (registered.has(exportName) || existingNames.has(fullName)) {
        continue;
      }
      const def = defs[exportName];
      if (!def) {
        continue;
      }
      const theme = def[1];
      const iconDef = toIconDefinition(def);
      const IconComponent = React.forwardRef<HTMLSpanElement, Record<string, any>>(
        (props, ref) =>
          React.createElement(AntdIcon as any, {
            ...props,
            ref,
            icon: iconDef,
          }),
      );
      IconComponent.displayName = exportName;
      registerComponent(IconComponent as any, {
        name: fullName,
        displayName: exportName,
        importPath: "@ant-design/icons",
        importName: exportName,
        section: SECTIONS[theme],
        props: {
          spin: { type: "boolean", defaultValueHint: false },
          rotate: "number",
          ...(theme === "twotone"
            ? { twoToneColor: { type: "color" as const } }
            : {}),
        },
        defaultStyles: { fontSize: "16px" },
      });
      registered.set(exportName, IconComponent);
      existingNames.add(fullName);
      added++;
    }
    return added;
  };

  const runtime: AntdIconsCanvasRuntime = {
    register,
    has,
    getRegisteredNames: () => [...registered.keys()],
  };
  win.__PlasmicAntdIconsCanvas = runtime;
  return runtime;
}

installRuntime();
