import { ensure } from "@/wab/shared/common";
import { ScreenSizeSpec } from "@/wab/shared/css-size";

export interface FrameSize {
  name: string;
  width: number;
  height: number;
}

export interface FrameSizeGroup {
  groupName: string;
  sizes: FrameSize[];
}

export const enum ResponsiveStrategy {
  desktopFirst = "desktopFirst",
  mobileFirst = "mobileFirst",
  unknown = "unknown",
}

// Quick frame dimension presets; selecting one only fills width and height.
export const frameSizeGroups = [
  mkGroup("Desktop")`
    Desktop 1440 × 1024
    Laptop 1280 × 720`,

  mkGroup("Tablet")`
    Tablet 768 × 1024`,

  mkGroup("Phone")`
    Mobile 375 × 812
    Mobile Large 390 × 844`,
];

export const defaultResponsiveSettings =
  // Desktop first
  {
    screenSizes: [
      { width: 1366, height: 768 },
      { width: 414, height: 736 },
    ],
    breakpoints: [mkBreakpoint("Mobile", { maxWidth: 640 })],
  };

export const screenVariantPresetGroups = [
  {
    groupTitle: "Desktop first",
    presets: [
      {
        label: "Desktop, Mobile",
        breakpoints: [mkBreakpoint("Mobile", { maxWidth: 640 })],
      },
      {
        label: "Desktop, Tablet, Mobile",
        breakpoints: [
          mkBreakpoint("Tablet", { maxWidth: 1023 }),
          mkBreakpoint("Mobile", { maxWidth: 511 }),
        ],
      },
    ],
  },
  {
    groupTitle: "Mobile first",
    presets: [
      {
        label: "Mobile, Desktop",
        breakpoints: [mkBreakpoint("Desktop", { minWidth: 641 })],
      },
      {
        label: "Mobile, Tablet, Desktop",
        breakpoints: [
          mkBreakpoint("Tablet", { minWidth: 512 }),
          mkBreakpoint("Desktop", { minWidth: 1024 }),
        ],
      },
    ],
  },
];

function mkGroup(groupName: string) {
  return (specs: TemplateStringsArray): FrameSizeGroup => {
    function* gen() {
      for (const line of specs[0].trim().split("\n")) {
        const [, name, width, height] = ensure(
          /^ *(.*) (\d+) × (\d+)$/.exec(line), "Frame size specification must match the name, width and height format",
        );
        yield { name, width: +width, height: +height };
      }
    }

    return { groupName, sizes: [...gen()] };
  };
}

function mkBreakpoint(name, props: { minWidth?: number; maxWidth?: number }) {
  return {
    name,
    screenSizeSpec: new ScreenSizeSpec(props.minWidth, props.maxWidth),
  };
}
