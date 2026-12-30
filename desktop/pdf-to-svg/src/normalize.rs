use std::collections::{HashMap, HashSet};

/// Post-process hayro-svg output for maximum cross-renderer compatibility:
/// 1. Move all `<defs>...</defs>` blocks immediately after the opening `<svg ...>` tag.
/// 2. Flatten nested `<clipPath id="X" clip-path="url(#Y)">` attributes into nested
///    `<g clip-path="url(#...)">` wrappers at every usage site (fixes librsvg/sharp).
/// 3. Scale body content from PDF points (72 dpi) to CSS pixels (96 dpi) and set
///    `width`, `height`, and `viewBox` to the cropped pixel bounds.
pub fn normalize_svg(svg: &str, out_w: f64, out_h: f64, content_scale: f64) -> String {
    let Some(svg_start) = svg.find("<svg") else {
        return svg.to_string();
    };
    let Some(svg_open_end_rel) = svg[svg_start..].find('>') else {
        return svg.to_string();
    };
    let svg_open_end = svg_start + svg_open_end_rel + 1;
    let w_str = format_num(out_w);
    let h_str = format_num(out_h);
    let mut header = svg[..svg_open_end].to_string();
    let self_closing_root = header.ends_with("/>");
    if self_closing_root {
        header.truncate(header.len() - 2);
        header.push('>');
    }
    header = set_attr(&header, "width", &w_str);
    header = set_attr(&header, "height", &h_str);
    header = set_attr(&header, "viewBox", &format!("0 0 {w_str} {h_str}"));

    if self_closing_root {
        header.pop();
        header.push_str("/>");
        return header;
    }

    let rest = &svg[svg_open_end..];
    let Some(svg_close_pos) = rest.rfind("</svg>") else {
        return svg.to_string();
    };
    let inner = &rest[..svg_close_pos];
    let trailing = &rest[svg_close_pos..];

    let (body, defs_raw) = extract_defs(inner);
    let (defs_clean, clip_parents) = strip_nested_clip_attrs(&defs_raw);
    let (defs_expanded, body_expanded) = if clip_parents.is_empty() {
        (defs_clean, body)
    } else {
        (
            expand_clip_usages(&defs_clean, &clip_parents),
            expand_clip_usages(&body, &clip_parents),
        )
    };

    let needs_scale = (content_scale - 1.0).abs() > 1e-6;
    let mut out = String::with_capacity(svg.len() + defs_expanded.len() + 64);
    out.push_str(&header);
    out.push_str(&defs_expanded);
    if needs_scale {
        out.push_str(&format!("<g transform=\"scale({})\">", format_scale(content_scale)));
    }
    out.push_str(&body_expanded);
    if needs_scale {
        out.push_str("</g>");
    }
    out.push_str(trailing);
    out
}

fn format_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-4 {
        format!("{}", v.round() as i64)
    } else {
        format!("{v:.4}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

fn format_scale(v: f64) -> String {
    format!("{v:.8}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

fn set_attr(open_tag: &str, name: &str, value: &str) -> String {
    let needle = format!(" {name}=\"");
    if let Some(pos) = open_tag.find(&needle) {
        let val_start = pos + needle.len();
        if let Some(val_end_rel) = open_tag[val_start..].find('"') {
            let mut out = String::with_capacity(open_tag.len() + value.len());
            out.push_str(&open_tag[..val_start]);
            out.push_str(value);
            out.push_str(&open_tag[val_start + val_end_rel..]);
            return out;
        }
    }
    let insert_at = open_tag.len() - 1;
    let mut out = String::with_capacity(open_tag.len() + name.len() + value.len() + 4);
    out.push_str(&open_tag[..insert_at]);
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    out.push_str(value);
    out.push('"');
    out.push_str(&open_tag[insert_at..]);
    out
}

fn extract_defs(inner: &str) -> (String, String) {
    let mut body = String::with_capacity(inner.len());
    let mut defs = String::new();
    let mut i = 0;
    let bytes = inner.as_bytes();
    while i < bytes.len() {
        if inner[i..].starts_with("<defs") {
            let next_ch = bytes.get(i + 5).copied().unwrap_or(b' ');
            if matches!(next_ch, b' ' | b'>' | b'\n' | b'\t') {
                if let Some(end_rel) = inner[i..].find("</defs>") {
                    let end = i + end_rel + "</defs>".len();
                    defs.push_str(&inner[i..end]);
                    i = end;
                    continue;
                }
            }
        }
        let Some(next_lt) = inner[i..].find('<') else {
            body.push_str(&inner[i..]);
            break;
        };
        if next_lt == 0 {
            body.push('<');
            i += 1;
        } else {
            body.push_str(&inner[i..i + next_lt]);
            i += next_lt;
        }
    }
    (body, defs)
}

fn get_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let needle = format!(" {name}=\"");
    let pos = tag.find(&needle)?;
    let start = pos + needle.len();
    let end = tag[start..].find('"')?;
    Some(&tag[start..start + end])
}

fn remove_attr(tag: &str, name: &str) -> String {
    let needle = format!(" {name}=\"");
    let Some(pos) = tag.find(&needle) else {
        return tag.to_string();
    };
    let start = pos + needle.len();
    let Some(end_rel) = tag[start..].find('"') else {
        return tag.to_string();
    };
    let end = start + end_rel + 1;
    let mut out = String::with_capacity(tag.len());
    out.push_str(&tag[..pos]);
    out.push_str(&tag[end..]);
    out
}

fn parse_url_id(val: &str) -> Option<&str> {
    val.strip_prefix("url(#")?.strip_suffix(')')
}

fn strip_nested_clip_attrs(defs: &str) -> (String, HashMap<String, String>) {
    let mut parents = HashMap::new();
    let mut out = String::with_capacity(defs.len());
    let mut i = 0;
    while i < defs.len() {
        if defs[i..].starts_with("<clipPath ") {
            if let Some(end_rel) = defs[i..].find('>') {
                let tag = &defs[i..i + end_rel + 1];
                if let (Some(id), Some(cp)) = (get_attr(tag, "id"), get_attr(tag, "clip-path")) {
                    if let Some(parent_id) = parse_url_id(cp) {
                        parents.insert(id.to_string(), parent_id.to_string());
                        out.push_str(&remove_attr(tag, "clip-path"));
                        i += end_rel + 1;
                        continue;
                    }
                }
                out.push_str(tag);
                i += end_rel + 1;
                continue;
            }
        }
        let Some(next_lt) = defs[i..].find('<') else {
            out.push_str(&defs[i..]);
            break;
        };
        if next_lt == 0 {
            out.push('<');
            i += 1;
        } else {
            out.push_str(&defs[i..i + next_lt]);
            i += next_lt;
        }
    }
    (out, parents)
}

fn clip_chain(id: &str, parents: &HashMap<String, String>) -> Vec<String> {
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = Some(id);
    while let Some(c) = cur {
        if !seen.insert(c) {
            break;
        }
        chain.push(c.to_string());
        cur = parents.get(c).map(|s| s.as_str());
    }
    chain.reverse();
    chain
}

fn expand_clip_usages(body: &str, parents: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(body.len() + body.len() / 16);
    let mut stack: Vec<(String, usize)> = Vec::new();
    let mut i = 0;

    while i < body.len() {
        let Some(lt_rel) = body[i..].find('<') else {
            out.push_str(&body[i..]);
            break;
        };
        out.push_str(&body[i..i + lt_rel]);
        i += lt_rel;

        if body[i..].starts_with("<!--") {
            if let Some(end_rel) = body[i..].find("-->") {
                let end = i + end_rel + 3;
                out.push_str(&body[i..end]);
                i = end;
                continue;
            }
        }
        if body[i..].starts_with("<?") {
            if let Some(end_rel) = body[i..].find("?>") {
                let end = i + end_rel + 2;
                out.push_str(&body[i..end]);
                i = end;
                continue;
            }
        }

        let Some(gt_rel) = body[i..].find('>') else {
            out.push_str(&body[i..]);
            break;
        };
        let tag = &body[i..i + gt_rel + 1];
        i += gt_rel + 1;

        if let Some(close_rest) = tag.strip_prefix("</") {
            let name = close_rest.trim_end_matches('>').trim();
            out.push_str(tag);
            if let Some((open_name, extra)) = stack.pop() {
                debug_assert_eq!(open_name, name);
                for _ in 0..extra {
                    out.push_str("</g>");
                }
            }
            continue;
        }

        let self_closing = tag.ends_with("/>");
        let name_end = tag[1..]
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
            .unwrap_or(tag.len() - 2);
        let name = &tag[1..1 + name_end];

        let mut extra = 0usize;
        if let Some(cp) = get_attr(tag, "clip-path") {
            if let Some(id) = parse_url_id(cp) {
                let chain = clip_chain(id, parents);
                if chain.len() > 1 {
                    for ancestor in &chain[..chain.len() - 1] {
                        out.push_str("<g clip-path=\"url(#");
                        out.push_str(ancestor);
                        out.push_str(")\">");
                        extra += 1;
                    }
                }
            }
        }

        out.push_str(tag);
        if self_closing {
            for _ in 0..extra {
                out.push_str("</g>");
            }
        } else {
            stack.push((name.to_string(), extra));
        }
    }

    out
}
