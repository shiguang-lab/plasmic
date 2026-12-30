mod normalize;

use std::sync::Arc;

use hayro_interpret::InterpreterSettings;
use hayro_svg::{RenderCache, SvgRenderSettings};
use hayro_syntax::Pdf;
use wasm_bindgen::prelude::*;

/// Convert the first page of a PDF buffer into a normalized, cross-renderer-safe SVG.
///
/// Coordinates emitted by hayro-svg are in PDF points (72 dpi). When `expected_w` and
/// `expected_h` (in CSS pixels at 96 dpi) are provided, the output is scaled by `96/72`
/// and cropped to `min(raw_px, expected_px)` matching the previous MuPDF export contract.
///
/// All text glyphs are outlined as vector paths (`<path>`). Editable `<text>` export is
/// handled at the DOM layer via DOM-to-SVG instead of PDF decoding.
#[wasm_bindgen]
pub fn pdf_to_svg(
    pdf_bytes: &[u8],
    expected_w: Option<f64>,
    expected_h: Option<f64>,
) -> Result<String, JsValue> {
    let data = Arc::new(pdf_bytes.to_vec());
    let pdf = Pdf::new(data).map_err(|_| JsValue::from_str("Failed to parse PDF document"))?;
    let pages = pdf.pages();
    let page = pages
        .first()
        .ok_or_else(|| JsValue::from_str("PDF document has no pages"))?;

    let (pt_w, pt_h) = page.render_dimensions();
    let scale = 96.0 / 72.0;
    let raw_w = (pt_w as f64) * scale;
    let raw_h = (pt_h as f64) * scale;
    let (out_w, out_h) = match (expected_w, expected_h) {
        (Some(ew), Some(eh)) if ew.is_finite() && ew > 0.0 && eh.is_finite() && eh > 0.0 => {
            (raw_w.min(ew), raw_h.min(eh))
        }
        _ => (raw_w, raw_h),
    };

    let cache = RenderCache::new();
    let interpreter_settings = InterpreterSettings::default();
    let render_settings = SvgRenderSettings::default();
    let raw_svg = hayro_svg::convert(page, &cache, &interpreter_settings, &render_settings);

    Ok(normalize::normalize_svg(&raw_svg, out_w, out_h, scale))
}
