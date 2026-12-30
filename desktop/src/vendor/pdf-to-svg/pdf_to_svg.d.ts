/* tslint:disable */
/* eslint-disable */

/**
 * Convert the first page of a PDF buffer into a normalized, cross-renderer-safe SVG.
 *
 * Coordinates emitted by hayro-svg are in PDF points (72 dpi). When `expected_w` and
 * `expected_h` (in CSS pixels at 96 dpi) are provided, the output is scaled by `96/72`
 * and cropped to `min(raw_px, expected_px)` matching the previous MuPDF export contract.
 *
 * All text glyphs are outlined as vector paths (`<path>`). Editable `<text>` export is
 * handled at the DOM layer via DOM-to-SVG instead of PDF decoding.
 */
export function pdf_to_svg(pdf_bytes: Uint8Array | number[], expected_w?: number | null, expected_h?: number | null): string;
