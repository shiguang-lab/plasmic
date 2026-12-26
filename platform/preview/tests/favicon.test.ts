import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const previewPublic = path.resolve(__dirname, "../public");
const studioPublic = path.resolve(__dirname, "../../wab/public");

describe("published preview favicon", () => {
  it.each(["favicon.svg", "favicon.ico"])(
    "serves the product %s",
    async (file) => {
      const [preview, studio] = await Promise.all([
        readFile(path.join(previewPublic, file)),
        readFile(path.join(studioPublic, file)),
      ]);
      expect(preview.equals(studio)).toBe(true);
    },
  );
});
