import { ensure } from "@/wab/shared/common";
import {
  parseSync,
  types as t,
  transformFromAstSync,
  traverse,
} from "@babel/core";
import {
  outlineLargePreviewTrees,
  outlinePreviewRenderBoundaries,
} from "../preview-render-boundaries.mjs";
import { reactCompilerCandidates } from "../react-compiler-coverage.mjs";

function outline(source: string) {
  const ast = ensure(
    parseSync(source, {
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["jsx"] },
    }),
    "Parsed preview fixture",
  );
  outlinePreviewRenderBoundaries(ast, reactCompilerCandidates(ast));
  return ast;
}

function outlineLarge(source: string, opts?: { threshold?: number; chunkLimit?: number }) {
  const ast = ensure(
    parseSync(source, {
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["jsx", "typescript"] },
    }),
    "Parsed large preview fixture",
  );
  outlineLargePreviewTrees(ast, reactCompilerCandidates(ast), opts);
  return ast;
}
function evaluate(body: string) {
  const source = `function create() { ${body} }`;
  const ast = outline(source);
  const code = ensure(
    transformFromAstSync(ast, source, {
      babelrc: false,
      configFile: false,
      presets: [["@babel/preset-react", { runtime: "classic" }]],
    })?.code,
    "Outlined preview fixture",
  );
  const React = {
    Fragment: Symbol(),
    createElement: (type: any, props: any, ...children: any[]) =>
      typeof type === "function"
        ? type({ ...props, children })
        : children.flat(),
  };
  return new Function("React", "window", `${code}; return create();`)(React, {
    __plasmicLive: { renderBoundary: (render: () => unknown) => render },
  });
}

it("keeps deferred lexical reads, writes and each repeated item's scope", () => {
  const result = evaluate(`
    let count = 1;
    const renders = [1, 2].map(item => window.__plasmicLive.renderBoundary(() => <span>{item}:{count++}</span>));
    count = 3;
    return { renders, read: () => count };
  `);
  expect(result.renders[0]()).toEqual([1, ":", 3]);
  expect(result.renders[1]()).toEqual([2, ":", 4]);
  expect(result.read()).toBe(5);
});

it("retains local JSX component bindings and bare call receivers", () => {
  const render = evaluate(`
    const Label = props => <span>{props.children}</span>;
    const receiver = function() { "use strict"; return this; };
    return window.__plasmicLive.renderBoundary(() => <Label>{receiver() === undefined ? "correct" : "wrong"}</Label>);
  `);
  expect(render()).toEqual(["correct"]);
});

it("creates independently audited components without changing slot child types", () => {
  const ast = outline(
    `function Page() { return <main>{window.__plasmicLive.renderBoundary(() => <Tabs><Tab key="one" /></Tabs>)}</main>; }`,
  );
  expect(
    reactCompilerCandidates(ast).map((candidate) => candidate.name),
  ).toEqual(["Page", "PlasmicPreviewNode1"]);
  const slotChildren: string[] = [];
  traverse(ast, {
    JSXElement(path) {
      if (t.isJSXIdentifier(path.node.openingElement.name, { name: "Tabs" })) {
        for (const child of path.node.children) {
          if (
            t.isJSXElement(child) &&
            t.isJSXIdentifier(child.openingElement.name)
          ) {
            slotChildren.push(child.openingElement.name.name);
          }
        }
      }
    },
  });
  expect(slotChildren).toEqual(["Tab"]);
});

it.each([
  "window.__plasmicLive.renderBoundary(() => <span>{this.value}</span>)",
  "window.__plasmicLive.renderBoundary(() => <span>{eval('value')}</span>)",
  "window.__plasmicLive.renderBoundary(() => { const [v] = useState(0); return <span>{v}</span>; })",
  "other.__plasmicLive.renderBoundary(() => <span/>)",
])(
  "leaves scope-sensitive callbacks and foreign runtime calls intact: %s",
  (expression) => {
    const ast = outline(`function Page(){return <main>{${expression}}</main>}`);
    expect(
      ast.program.body.filter(
        (node) =>
          t.isFunctionDeclaration(node) &&
          node.id?.name.startsWith("PlasmicPreviewNode"),
      ),
    ).toHaveLength(0);
  },
);

it("does not shadow a render owner's local component name", () => {
  const render = evaluate(`const PlasmicPreviewNode1 = () => <span>local</span>; return window.__plasmicLive.renderBoundary(() => <PlasmicPreviewNode1/>);`);
  expect(render()).toEqual(["local"]);
});

it("splits wide and deep oversized JSX trees into module-level components while preserving DOM and keys", () => {
  const wideItems = Array.from({ length: 12 }, (_, i) => `<span>item-${i}</span>`).join("");
  const wideSource = `function Page({ prefix }) {
    const rows = ["a", "b"];
    return <div data-plasmic-root={true}>${wideItems}{rows.map((r, idx) => <div key={idx}><span>{prefix}:{r}</span></div>)}</div>;
  }`;
  const wideAst = outlineLarge(wideSource, { threshold: 8, chunkLimit: 4 });
  const outlinedWide = wideAst.program.body.filter(
    (node) => t.isFunctionDeclaration(node) && node.id?.name.startsWith("PlasmicPreviewNode"),
  );
  expect(outlinedWide.length).toBeGreaterThanOrEqual(2);
  expect(reactCompilerCandidates(wideAst).map((c) => c.name)).toContain("Page");
  const wideCode = ensure(
    transformFromAstSync(wideAst, wideSource, {
      babelrc: false,
      configFile: false,
      presets: [["@babel/preset-react", { runtime: "classic" }]],
    })?.code,
    "Compiled wide preview fixture",
  );
  const ReactLike = {
    Fragment: Symbol(),
    createElement: (type: any, props: any, ...children: any[]) =>
      typeof type === "function"
        ? type({ ...props, children })
        : children.flat(Infinity),
  };
  const renderedWide = new Function("React", `${wideCode}; return Page({ prefix: "row" });`)(ReactLike);
  expect(renderedWide.flat(Infinity).join("")).toBe(
    `${Array.from({ length: 12 }, (_, i) => `item-${i}`).join("")}row:arow:b`,
  );

  let deep = "<span>leaf</span>";
  for (let i = 0; i < 14; i++) {
    deep = `<div className="d${i}">${deep}</div>`;
  }
  const deepAst = outlineLarge(
    `function DeepPage() { return <div data-plasmic-root={true}>${deep}</div>; }`,
    { threshold: 8, chunkLimit: 4 },
  );
  const outlinedDeep = deepAst.program.body.filter(
    (node) => t.isFunctionDeclaration(node) && node.id?.name.startsWith("PlasmicPreviewNode"),
  );
  expect(outlinedDeep.length).toBeGreaterThanOrEqual(2);
});

it("leaves svg internals, component slots, Hooks, and $stateInitializers intact", () => {
  const ast = outlineLarge(
    `function Page({ Tabs, Tab, useCustom, $stateInitializers }) {
      return <div data-plasmic-root={true}>
        <svg viewBox="0 0 10 10">${Array.from({ length: 10 }, () => "<path d='M0 0' />").join("")}</svg>
        <Tabs>${Array.from({ length: 10 }, (_, i) => `<Tab key={${i}} />`).join("")}</Tabs>
        <div><span>{useCustom()}</span><span>{$stateInitializers.push(1)}</span></div>
      </div>;
    }`,
    { threshold: 5, chunkLimit: 3 },
  );
  const outlined = ast.program.body.filter(
    (node) => t.isFunctionDeclaration(node) && node.id?.name.startsWith("PlasmicPreviewNode"),
  ) as t.FunctionDeclaration[];
  // Direct children of <svg> and component slots (<Tabs>) stay intact, and Hook calls / $stateInitializers are never outlined.
  const tabChildren: string[] = [];
  const svgChildren: string[] = [];
  let hasHook = false;
  let hasInit = false;
  const jsxTagName = (node: t.JSXOpeningElement["name"]) =>
    t.isJSXIdentifier(node)
      ? node.name
      : t.isJSXMemberExpression(node) && t.isJSXIdentifier(node.property)
        ? node.property.name
        : undefined;
  traverse(ast, {
    JSXElement(path) {
      if (jsxTagName(path.node.openingElement.name) === "Tabs") {
        for (const child of path.node.children) {
          if (t.isJSXElement(child)) {
            const name = jsxTagName(child.openingElement.name);
            if (name) { tabChildren.push(name); }
          }
        }
      }
      if (jsxTagName(path.node.openingElement.name) === "svg") {
        for (const child of path.node.children) {
          if (t.isJSXElement(child)) {
            const name = jsxTagName(child.openingElement.name);
            if (name) { svgChildren.push(name); }
          }
        }
      }
    },
  });
  for (const fn of outlined) {
    t.traverseFast(fn.body, (node) => {
      if (t.isIdentifier(node, { name: "useCustom" })) { hasHook = true; }
      if (t.isIdentifier(node, { name: "$stateInitializers" })) { hasInit = true; }
    });
  }
  expect(tabChildren).toEqual(Array(10).fill("Tab"));
  expect(svgChildren).toEqual(Array(10).fill("path"));
  expect({ hasHook, hasInit }).toEqual({ hasHook: false, hasInit: false });
});
