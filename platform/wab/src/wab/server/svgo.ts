// Copied from https://github.com/jakearchibald/svgomg/blob/master/src/js/svgo-worker/index.js

"use strict";
import { ProcessSvgResponse } from "@/wab/shared/ApiSchema";
import { svgoProcessWithParser } from "@/wab/shared/svgo";
import { JSDOM } from "jsdom";
import { optimize } from "svgo";

export function svgoProcess(svgXml: string): ProcessSvgResponse {
  const jsDom = new JSDOM();
  const domParser = new jsDom.window.DOMParser();
  return svgoProcessWithParser(svgXml, domParser, optimize);
}
