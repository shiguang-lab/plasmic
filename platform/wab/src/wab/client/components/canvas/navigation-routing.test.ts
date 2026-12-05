import { routeNavigation, routeSegmentBlocked } from "@/wab/client/components/canvas/navigation-routing";
import { ensure } from "@/wab/shared/common";
import { Rect } from "@/wab/shared/geom";

const frame = (left: number, top = 0, width = 400, height = 700): Rect => ({ left, top, width, height });
const source = { left: 300, top: 120, width: 80, height: 40 };

it("anchors to the trigger and destination and follows either one moving", () => {
  const a = frame(0), b = frame(640);
  const route = ensure(routeNavigation(source, a, b, [a, b]), "Expected a navigable route");
  expect(route.points[0]).toEqual({ x: 380, y: 140 });
  expect(route.points.at(-1)).toEqual({ x: 640, y: 140 });
  const moved = ensure(routeNavigation({ ...source, top: 240 }, a, b, [a, b]), "Expected a navigable route");
  expect(moved.points[0].y).toBe(260);
  const movedFrame = frame(-640, 120);
  const reversed = ensure(routeNavigation(source, a, movedFrame, [a, movedFrame]), "Expected a navigable route");
  expect(reversed.points[0].x).toBe(380);
  expect(reversed.points.at(-1)?.x).toBe(-640);
});

it("routes around intervening artboards and reroutes when an obstacle moves", () => {
  const a = frame(0), b = frame(1280), obstacle = frame(640);
  const route = ensure(routeNavigation(source, a, b, [a, obstacle, b]), "Expected a navigable route");
  expect(route.path).toContain("Q");
  for (let i = 1; i < route.points.length; i++) {
    expect(routeSegmentBlocked(route.points[i - 1], route.points[i], obstacle)).toBe(false);
  }
  expect(route.points.some((p) => p.y < 0 || p.y > 700)).toBe(true);
  const movedObstacle = frame(640, 900);
  const direct = ensure(routeNavigation(source, a, b, [a, movedObstacle, b]), "Expected a navigable route");
  expect(direct.points).toHaveLength(2);
});

it("enters the left side even for vertically stacked pages", () => {
  const a = frame(0), b = frame(0, 940);
  const route = ensure(routeNavigation({ left: 120, top: 600, width: 120, height: 40 }, a, b, [a, b]), "Expected a navigable route");
  expect(route.points[0]).toEqual({ x: 240, y: 620 });
  expect(route.points.at(-1)).toEqual({ x: 0, y: 964 });
});

it.each([
  { layout: "side by side", frames: [frame(0), frame(640, 116.001)] },
  { layout: "stacked", frames: [frame(0), frame(0.001, 940), frame(0.002, 1880)] },
])("keeps segments axis-aligned before rounding corners in a $layout layout with fractional coordinates", ({ frames }) => {
  const route = ensure(routeNavigation(source, frames[0], frames[1], frames), "Expected a navigable route");
  for (let i = 1; i < route.points.length; i++) {
    const from = route.points[i - 1], to = route.points[i];
    expect(from.x === to.x || from.y === to.y).toBe(true);
  }
});

it("does not invent a line through completely overlapping frames", () => {
  const a = frame(0), b = frame(0);
  expect(routeNavigation(source, a, b, [a, b])).toBeUndefined();
});

it("keeps routes deterministic and finite for negative coordinates and mixed viewport sizes", () => {
  const a = frame(-1800, -900, 1440, 1024), b = frame(0, -400, 390, 844);
  const origin = { left: -600, top: -700, width: 150, height: 36 };
  const route = ensure(routeNavigation(origin, a, b, [a, b]), "Expected a navigable route");
  expect(route).toEqual(routeNavigation(origin, a, b, [a, b]));
  expect(route.path).not.toMatch(/NaN|Infinity/);
});

function sharedRail(a: { x: number; y: number }[], b: { x: number; y: number }[]) {
  return a.slice(1).some((end, i) => b.slice(1).some((otherEnd, j) => {
    const start = a[i], otherStart = b[j];
    if (start.x === end.x && otherStart.x === otherEnd.x && start.x === otherStart.x) {
      return Math.min(Math.max(start.y, end.y), Math.max(otherStart.y, otherEnd.y)) > Math.max(Math.min(start.y, end.y), Math.min(otherStart.y, otherEnd.y));
    }
    if (start.y === end.y && otherStart.y === otherEnd.y && start.y === otherStart.y) {
      return Math.min(Math.max(start.x, end.x), Math.max(otherStart.x, otherEnd.x)) > Math.max(Math.min(start.x, end.x), Math.min(otherStart.x, otherEnd.x));
    }
    return false;
  }));
}

it.each([
  [640, 0], [0, 940], [640, 940], [-640, 940], [1280, 0],
])("separates both directions for destination (%i, %i), including detours", (left, top) => {
  const a = frame(0), b = frame(left, top);
  const obstacle = frame(640, 0);
  const frames = left === 1280 ? [a, obstacle, b] : [a, b];
  const first = ensure(routeNavigation(source, a, b, frames), "Forward route");
  const second = ensure(routeNavigation({ ...source, left: left + source.left, top: top + source.top }, b, a, frames), "Reverse route");
  expect(sharedRail(first.points, second.points)).toBe(false);
  for (const [route, target] of [[first, b], [second, a]] as const) {
    expect(route.points.at(-1)?.x).toBe(target.left);
    expect(ensure(route.points.at(-2), "Entry stem").x).toBeLessThan(target.left);
  }
});

it.each([1, 0.25, 2])("avoids measured title bounds at zoom %s", (zoom) => {
  const a = frame(0), b = frame(1280), obstacle = frame(640);
  const headers = [a, obstacle, b].map((r) => ({ left: r.left, top: -64 / zoom, width: 360, height: 48 / zoom }));
  for (const [origin, from, to] of [[source, a, b], [{ ...source, left: 1580 }, b, a]] as const) {
    const route = ensure(routeNavigation(origin, from, to, [a, obstacle, b], headers), "Title-aware route");
    for (let i = 1; i < route.points.length; i++) {
      for (const header of headers) {
        expect(routeSegmentBlocked(route.points[i - 1], route.points[i], header)).toBe(false);
      }
    }
  }
});

it("aligns top return rails across slightly uneven headers and anchors return arrows to a fixed point", () => {
  const p0 = frame(0, 0), q1 = frame(640, -4), q2 = frame(1280, -2), p2 = frame(1920, -10);
  const all = [p0, q1, q2, p2];
  const headers = [
    { left: 0, top: -48, width: 320, height: 32 },
    { left: 640, top: -52, width: 320, height: 32 },
    { left: 1280, top: -50, width: 320, height: 32 },
    { left: 1920, top: -72, width: 320, height: 48 },
  ];
  const fromQ2Back = ensure(routeNavigation({ left: 1288, top: 40, width: 40, height: 40 }, q2, q1, all, headers), "Q2 Back");
  const fromQ2Edit = ensure(routeNavigation({ left: 1620, top: 180, width: 40, height: 30 }, q2, q1, all, headers), "Q2 Edit");
  const fromP2Back = ensure(routeNavigation({ left: 1928, top: 60, width: 40, height: 40 }, p2, q1, all, headers), "P2 Back");
  const fromQ1Back = ensure(routeNavigation({ left: 648, top: 40, width: 40, height: 40 }, q1, p0, all, headers), "Q1 Back");

  const expectedQ1Entry = { x: q1.left, y: q1.top + 48 };
  expect(fromQ2Back.points.at(-1)).toEqual(expectedQ1Entry);
  expect(fromQ2Edit.points.at(-1)).toEqual(expectedQ1Entry);
  expect(fromP2Back.points.at(-1)).toEqual(expectedQ1Entry);
  expect(fromQ1Back.points.at(-1)).toEqual({ x: p0.left, y: p0.top + 48 });

  const topY = (route: typeof fromQ2Back) => Math.min(...route.points.map((p) => p.y));
  expect(topY(fromQ2Back)).toBe(topY(fromQ2Edit));
  expect(topY(fromQ2Back)).toBe(topY(fromP2Back));
  expect(topY(fromQ2Back)).toBe(topY(fromQ1Back));
});

it("still finds a route across tight inter-artboard gaps narrower than default return clearance", () => {
  const a = frame(0), b = frame(460), c = frame(920);
  const route = ensure(routeNavigation({ left: 940, top: 100, width: 40, height: 40 }, c, b, [a, b, c]), "Tight return route");
  expect(route.points.at(-1)).toEqual({ x: b.left, y: b.top + 48 });
});

it("keeps return rails and drops aligned under floating-point scale roundtrips and mixed side gaps", () => {
  const scale = 0.3647;
  const inv = 1 / scale;
  const scaleRect = (r: Rect): Rect => ({
    left: Math.round(r.left * scale * 64) / 64 * inv,
    top: Math.round(r.top * scale * 64) / 64 * inv,
    width: Math.round(r.width * scale * 64) / 64 * inv,
    height: Math.round(r.height * scale * 64) / 64 * inv,
  });
  const baseXs = [-83, 587, 1257, 1927, 2597];
  const frames = baseXs.map((left) => scaleRect(frame(left, -21, 446, 948)));
  const headers = baseXs.map((left) => scaleRect({ left: left + 8, top: -85, width: 220, height: 56 }));
  const q1ToP0 = ensure(routeNavigation({ left: frames[1].left + 20, top: 60, width: 40, height: 24 }, frames[1], frames[0], frames, headers), "Q1->P0");
  const q2ToQ1 = ensure(routeNavigation({ left: frames[2].left + 20, top: 60, width: 40, height: 24 }, frames[2], frames[1], frames, headers), "Q2->Q1");
  const q3ToP0 = ensure(routeNavigation({ left: frames[3].left + 20, top: 560, width: 320, height: 40 }, frames[3], frames[0], frames, headers), "Q3->P0");
  const p2ToQ1 = ensure(routeNavigation({ left: frames[4].left + 20, top: 60, width: 40, height: 24 }, frames[4], frames[1], frames, headers), "P2->Q1");
  const topY = (route: typeof q1ToP0) => Math.min(...route.points.map((p) => p.y));
  const dropX = (route: typeof q1ToP0) => route.points[route.points.length - 2].x;
  expect(topY(q3ToP0)).toBe(topY(q1ToP0));
  expect(topY(p2ToQ1)).toBe(topY(q2ToQ1));
  expect(topY(q2ToQ1)).toBe(topY(q1ToP0));
  expect(dropX(q3ToP0)).toBe(dropX(q1ToP0));
  expect(dropX(p2ToQ1)).toBe(dropX(q2ToQ1));
});
