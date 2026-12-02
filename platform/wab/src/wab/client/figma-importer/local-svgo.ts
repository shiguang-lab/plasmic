import { ProcessSvgResponse } from "@/wab/shared/ApiSchema";
import { svgoProcessWithParser } from "@/wab/shared/svgo";
import type { Config } from "svgo";
import { optimize as optimizeBrowser } from "svgo/dist/svgo.browser.js";

/**
 * Runs SVGO locally in browser environments so importing Figma SVGs avoids
 * round-tripping hundreds of XML payloads through `/api/v1/process-svg`.
 */
export function processSvgLocally(
  svgXml: string,
): ProcessSvgResponse | undefined {
  if (typeof DOMParser === "undefined") {
    return undefined;
  }
  const res = svgoProcessWithParser(
    svgXml,
    new DOMParser(),
    optimizeBrowser as (svg: string, config?: Config) => { data: string },
  );
  return res.status === "success" ? res : undefined;
}
