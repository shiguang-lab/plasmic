"""Check native device columns and shared page references in a complete Project read."""
from collections import Counter
from math import isfinite


def resolve_presets(requested, sizes, errors):
    expected = set()
    if not isinstance(requested, list) or not requested or any(not isinstance(p, str) or not p.strip() for p in requested) or len(set(requested)) != len(requested):
        errors.append("Distinct nonempty device preset names required")
        return expected
    for name in requested:
        matches = [p for p in sizes if p.get("name") == name]
        if len(matches) != 1:
            errors.append(f"Missing or ambiguous native preset: {name}")
        elif any(type(matches[0].get(k)) not in (int, float) or not isfinite(matches[0][k]) or matches[0][k] <= 0 for k in ("width", "height")):
            errors.append(f"Finite positive native preset dimensions required: {name}")
        else:
            expected.add((matches[0].get("width"), matches[0].get("height")))
    return expected


def check(overview, presets=None, overview_name=None, page_presets=None):
    errors = []
    projects = [p for p in overview.get("results", []) if p.get("__type") == "Project"]
    if len(projects) != 1:
        return {"passed": False, "errors": ["Exactly one Project required"]}
    project = projects[0]
    page_components = [p for p in project.get("components", []) if p.get("type") == "page"]
    pages = {p["uuid"] for p in page_components}
    routes = {p["uuid"]: (p.get("pageMeta") or {}).get("path") for p in page_components}
    requested = ["Desktop"] if presets is None else presets
    sizes = project.get("devicePresets", [])
    default_expected = resolve_presets(requested, sizes, errors) if (presets is not None or page_presets is None) else set()
    if not isinstance(requested, list):
        requested = []
    expected_by_page = {}
    if page_presets is not None:
        if not isinstance(page_presets, dict) or not page_presets:
            errors.append("Nonempty pagePresets mapping required when supplied")
        else:
            known_keys = pages | {path for path in routes.values() if isinstance(path, str)}
            for key in page_presets:
                if key not in known_keys:
                    errors.append({"page": key, "error": "Unknown page in pagePresets"})
            for uuid in sorted(pages):
                route = routes.get(uuid)
                has_uuid = uuid in page_presets
                has_route = isinstance(route, str) and route in page_presets
                if has_uuid and has_route and page_presets[uuid] != page_presets[route]:
                    errors.append({"page": uuid, "error": "Conflicting pagePresets entries for UUID and route"})
                    continue
                chosen = page_presets[uuid] if has_uuid else page_presets[route] if has_route else None
                if chosen is not None:
                    expected_by_page[uuid] = resolve_presets(chosen, sizes, errors)
                elif presets is not None:
                    expected_by_page[uuid] = default_expected
                else:
                    expected_by_page[uuid] = resolve_presets(["Desktop"], sizes, errors)
    if not pages:
        errors.append("Routed Pages required")
    for uuid in sorted(pages):
        expected = expected_by_page.get(uuid, default_expected)
        actual = {(f.get("width"), f.get("height")) for f in project.get("pageFrames", []) if f.get("componentUuid") == uuid}
        if not expected or actual != expected:
            errors.append({"page": uuid, "error": "Device columns differ from requested native presets", "expected": sorted(expected), "actual": sorted(actual, key=str)})
    if overview_name is None:
        return {"passed": not errors, "presets": requested, **({"pagePresets": page_presets} if page_presets is not None else {}), "pageCount": len(pages), "errors": errors}
    groups = [canvas for canvas in project.get("canvases", []) if canvas.get("name") == overview_name]
    if not isinstance(overview_name, str) or not overview_name.strip() or len(groups) != 1:
        errors.append({"error": "Expected one explicitly requested artboard group", "expected": overview_name})
    else:
        frames = [f for f in groups[0]["frames"] if f.get("componentUuid") in pages]
        if Counter(f["componentUuid"] for f in frames) != Counter({p: 1 for p in pages}):
            errors.append("Overview Page references are missing or duplicated")
        for index, frame in enumerate(frames):
            expected = expected_by_page.get(frame.get("componentUuid"), default_expected)
            if (frame.get("width"), frame.get("height")) not in expected:
                errors.append({"frame": frame.get("uuid"), "error": "Overview viewport differs from requested presets"})
            x, y = frame.get("x"), frame.get("y")
            w, h = frame.get("width"), frame.get("height")
            if any(type(v) not in (int, float) or not isfinite(v) for v in (x, y, w, h)) or w <= 0 or h <= 0:
                errors.append("Finite positive overview geometry required")
                continue
            for other in frames[:index]:
                if all(type(other.get(k)) in (int, float) for k in ("x", "y", "width", "height")) and x < other["x"] + other["width"] and other["x"] < x + w and y < other["y"] + other["height"] and other["y"] < y + h:
                    errors.append("Overview Page frames overlap")
    return {"passed": not errors, "presets": requested, "pageCount": len(pages), "errors": errors}
