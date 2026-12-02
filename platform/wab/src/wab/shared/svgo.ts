import { ProcessSvgResponse } from "@/wab/shared/ApiSchema";
import { ensure } from "@/wab/shared/common";
import { parseSvgXml } from "@/wab/shared/data-urls";
import type { Config, PluginConfig } from "svgo";

type OptimizeFn = (svg: string, config?: Config) => { data: string };

const removeMarginStyle = {
  type: "visitor",
  name: "remove-margin-styles",

  fn() {
    return {
      element: {
        enter({ attributes }) {
          if (!attributes?.style) {
            return;
          }
          let styles: string = attributes.style;

          while (styles.includes("margin")) {
            const position = styles.indexOf("margin");
            const end = styles.indexOf(";", position);

            styles =
              (position !== 0 ? styles.slice(0, position) : "") +
              (end !== -1 ? styles.slice(end + 1) : "");
          }

          attributes.style = styles;
          return;
        },
      },
    };
  },
} as const;

const createDimensionsExtractor = () => {
  const dimensions: { width?: number; height?: number; aspectRatio?: number } =
    {};
  const plugin = {
    type: "visitor",
    name: "extract-dimensions",
    fn() {
      return {
        element: {
          enter({ name, attributes }, { type }) {
            if (name === "svg" && type === "root") {
              if (
                attributes.width !== undefined &&
                attributes.height !== undefined
              ) {
                dimensions.width = Number.parseFloat(attributes.width);
                dimensions.height = Number.parseFloat(attributes.height);
              } else if (attributes.viewBox !== undefined) {
                const viewBox = attributes.viewBox.split(/,\s*|\s+/);
                dimensions.width = Number.parseFloat(viewBox[2]);
                dimensions.height = Number.parseFloat(viewBox[3]);
                const ratio = dimensions.width / dimensions.height;
                dimensions.aspectRatio =
                  ratio && isFinite(ratio) ? ratio : undefined;
              }
            }
          },
        },
      };
    },
  };

  return { dimensions, plugin };
};

const pluginsData: PluginConfig[] = [
  { name: "removeDoctype" },
  { name: "removeXMLProcInst" },
  { name: "removeComments" },
  { name: "removeMetadata" },
  { name: "removeEditorsNSData", params: {} },
  { name: "cleanupAttrs", params: {} },
  {
    name: "inlineStyles",
    params: {
      onlyMatchedOnce: false,
    },
  },
  { name: "minifyStyles", params: {} },
  { name: "convertStyleToAttrs", params: {} },
  {
    name: "cleanupIds",
    params: {
      force: true,
    },
  },
  { name: "removeUselessDefs" },
  { name: "cleanupNumericValues", params: {} },
  { name: "cleanupListOfValues", params: {} },
  { name: "convertColors", params: {} },
  { name: "removeNonInheritableGroupAttrs" },
  { name: "removeUselessStrokeAndFill", params: {} },
  { name: "removeViewBox" },
  { name: "cleanupEnableBackground" },
  { name: "removeHiddenElems", params: {} },
  { name: "removeEmptyText", params: {} },
  { name: "convertShapeToPath", params: {} },
  { name: "convertEllipseToCircle" },
  { name: "moveElemsAttrsToGroup" },
  { name: "moveGroupAttrsToElems" },
  { name: "collapseGroups" },
  { name: "convertPathData" },
  { name: "convertTransform" },
  { name: "removeEmptyAttrs" },
  { name: "removeEmptyContainers" },
  { name: "mergePaths" },
  { name: "removeUnusedNS" },
  { name: "reusePaths" },
  { name: "sortAttrs" },
  { name: "sortDefsChildren" },
  { name: "removeTitle" },
  { name: "removeDesc" },
  { name: "removeStyleElement" },
  { name: "removeScriptElement" },
  removeMarginStyle as unknown as PluginConfig,
];

/**
 * Optimizes SVG XML with SVGO using caller-provided DOMParser and SVGO optimize
 * implementation so server and browser bundles share one optimization pipeline.
 */
export function svgoProcessWithParser(
  svgXml: string,
  domParser: DOMParser,
  optimizeFn: OptimizeFn,
): ProcessSvgResponse {
  try {
    const svgElt = parseSvgXml(addMissingXmlns(svgXml), domParser);
    const serialized =
      svgElt.outerHTML ?? new XMLSerializer().serializeToString(svgElt);

    const { dimensions, plugin: extractDimensionsPlugin } =
      createDimensionsExtractor();

    const { data: firstPass } = optimizeFn(serialized, {
      multipass: true,
      plugins: [
        ...pluginsData,
        extractDimensionsPlugin as unknown as PluginConfig,
      ],
      js2svg: {
        pretty: true,
        indent: 2,
      },
    });

    // Remove dimensions after all plugins, so the user can control it
    // in the UI.
    const { data } = optimizeFn(firstPass, {
      plugins: [{ name: "removeDimensions" }],
      js2svg: {
        pretty: true,
        indent: 2,
      },
    });

    return {
      status: "success",
      result: {
        xml: data,
        width: ensure(dimensions.width, "Svg must have defined width value"),
        height: ensure(dimensions.height, "Svg must have defined height value"),
        aspectRatio: dimensions.aspectRatio,
      },
    };
  } catch (e) {
    return {
      status: "failure",
      error: e,
    };
  }
}

function addMissingXmlns(svgXml: string) {
  if (!svgXml.includes("xmlns=")) {
    svgXml = svgXml.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svgXml;
}
