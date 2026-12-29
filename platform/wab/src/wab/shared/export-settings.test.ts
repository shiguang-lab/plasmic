import {
  areExportSettingsEqual,
  createDefaultExportSetting,
  dedupeExportRelativePath,
  defaultExportSuffix,
  defaultQualityForFormat,
  estimateExportDimensions,
  formatExportRelativePath,
  formatShowsIgnoreOverlapping,
  formatShowsImageResampling,
  formatShowsQuality,
  formatShowsSvgOptions,
  parseConstraintInput,
  parseExportSettings,
  qualityToPreset,
  serializeExportSettings,
} from "@/wab/shared/export-settings";

describe("export-settings", () => {
  it("parses scale, width, and height constraints", () => {
    expect(parseConstraintInput("2x")).toEqual({ type: "scale", value: 2 });
    expect(parseConstraintInput("1.5")).toEqual({ type: "scale", value: 1.5 });
    expect(parseConstraintInput("512w")).toEqual({ type: "width", value: 512 });
    expect(parseConstraintInput("240H")).toEqual({ type: "height", value: 240 });
    expect(parseConstraintInput("abc")).toBeNull();
    expect(parseConstraintInput("0x")).toBeNull();
  });

  it("computes default suffixes matching Figma conventions", () => {
    expect(defaultExportSuffix({ type: "scale", value: 1 })).toBe("");
    expect(defaultExportSuffix({ type: "scale", value: 2 })).toBe("@2x");
    expect(defaultExportSuffix({ type: "scale", value: 1.5 })).toBe("@1.5x");
    expect(defaultExportSuffix({ type: "width", value: 512 })).toBe("@512w");
    expect(defaultExportSuffix({ type: "height", value: 200 })).toBe("@200h");
  });

  it("round-trips valid export settings and safely ignores malformed input", () => {
    const s1 = createDefaultExportSetting({
      id: "preset-1",
      format: "png",
      constraint: { type: "scale", value: 2 },
    });
    const s2 = createDefaultExportSetting({
      id: "preset-2",
      format: "webp",
      constraint: { type: "width", value: 600 },
      suffix: "-card",
      contentsOnly: false,
      includeBoundingBox: true,
      backgroundColor: "#ffffff",
      quality: 82,
    });
    const encoded = serializeExportSettings([s1, s2]);
    expect(encoded).toBeTruthy();
    const decoded = parseExportSettings(encoded);
    expect(decoded).toEqual([s1, s2]);
    expect(areExportSettingsEqual([s1, s2], decoded)).toBe(true);
    expect(serializeExportSettings([])).toBeNull();
    expect(parseExportSettings("not-json")).toEqual([]);
    expect(parseExportSettings("{}")).toEqual([]);
  });

  it("formats nested / folder paths and deduplicates colliding names", () => {
    expect(
      formatExportRelativePath("icon / home", { format: "png", suffix: "@2x" }),
    ).toBe("icon/home@2x.png");
    expect(
      formatExportRelativePath("../bad:name*", { format: "jpeg", suffix: "" }),
    ).toBe("bad-name.jpg");
    const used = new Set<string>();
    expect(dedupeExportRelativePath("icon/home@2x.png", used)).toBe("icon/home@2x.png");
    expect(dedupeExportRelativePath("icon/home@2x.png", used)).toBe("icon/home@2x-2.png");
    expect(dedupeExportRelativePath("icon/HOME@2x.png", used)).toBe("icon/HOME@2x-3.png");
  });

  it("estimates dimensions and flags exports exceeding side or pixel caps", () => {
    expect(estimateExportDimensions({ type: "scale", value: 2 }, 390, 844)).toEqual({
      width: 780,
      height: 1688,
      scale: 2,
      exceedsLimit: false,
    });
    expect(
      estimateExportDimensions({ type: "scale", value: 4 }, 5000, 3000).exceedsLimit,
    ).toBe(true);
    expect(
      estimateExportDimensions({ type: "width", value: 800 }, 400, 200),
    ).toEqual({
      width: 800,
      height: 400,
      scale: 2,
      exceedsLimit: false,
    });
  });

  it("matches Figma per-format option visibility and defaults", () => {
    expect(formatShowsQuality("png")).toBe(false);
    expect(formatShowsQuality("svg")).toBe(false);
    expect(formatShowsQuality("pdf")).toBe(true);
    expect(formatShowsQuality("jpeg")).toBe(true);
    expect(formatShowsQuality("webp")).toBe(true);

    expect(formatShowsImageResampling("png")).toBe(true);
    expect(formatShowsImageResampling("jpeg")).toBe(true);
    expect(formatShowsImageResampling("pdf")).toBe(true);
    expect(formatShowsImageResampling("svg")).toBe(false);

    expect(formatShowsIgnoreOverlapping("png")).toBe(true);
    expect(formatShowsIgnoreOverlapping("jpeg")).toBe(true);
    expect(formatShowsIgnoreOverlapping("svg")).toBe(true);
    expect(formatShowsIgnoreOverlapping("pdf")).toBe(false);

    expect(formatShowsSvgOptions("svg")).toBe(true);
    expect(formatShowsSvgOptions("png")).toBe(false);
    expect(formatShowsSvgOptions("pdf")).toBe(false);
    expect(formatShowsSvgOptions("jpeg")).toBe(false);

    expect(defaultQualityForFormat("pdf")).toBe(75);
    expect(defaultQualityForFormat("jpeg")).toBe(90);
    expect(qualityToPreset(90)).toBe("high");
    expect(qualityToPreset(75)).toBe("medium");
    expect(qualityToPreset(50)).toBe("low");

    const legacy = parseExportSettings(
      JSON.stringify([
        {
          id: "old",
          format: "svg",
          constraint: { type: "scale", value: 1 },
          suffix: "",
          contentsOnly: true,
          includeBoundingBox: false,
          quality: 90,
        },
      ]),
    );
    expect(legacy[0]).toMatchObject({
      colorProfile: "same",
      imageResampling: "detailed",
      svgIdAttribute: false,
      svgOutlineText: true,
    });
  });
});
