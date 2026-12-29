import { fig, guid, node, schema } from "@/wab/__testonly__/fig-file";
import { denormalizeFigmaData } from "@/wab/client/figma";
import { FigFile } from "@/wab/client/figma-importer/fig-file";
import { zipSync } from "fflate";

vi.mock("@/wab/client/components/coding/FullCodeEditor.tsx", () => ({
  FullCodeEditor: () => null,
  CodePreview: () => null,
}));

const pages = [
  node(1, 0, "CANVAS", { name: "Desktop" }),
  node(2, 0, "CANVAS", { name: "Mobile" }),
  node(3, 0, "CANVAS", { name: "Library", internalOnly: true }),
  node(4, 0, "CANVAS", { visible: false }),
];

it.each([false, true])(
  "reads raw and ZIP files with deflate (ZIP: %s), preserving page order and excluding internal pages",
  (zip) => {
    const file = new FigFile();
    expect(file.read(fig(pages, { zip }))).toEqual([
      { id: "0:1", name: "Desktop", layerCount: 0 },
      { id: "0:2", name: "Mobile", layerCount: 0 },
    ]);
  },
);

it("decodes Zstandard chunks and converts only the selected page with editable text and Auto Layout", () => {
  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "FRAME", {
          name: "Stack",
          size: { x: 320, y: 100 },
          stackMode: "HORIZONTAL",
          stackSpacing: 12,
        }),
        node(6, 5, "TEXT", {
          name: "Title",
          size: { x: 100, y: 20 },
          fontSize: 18,
          textData: { characters: "你好 Figma" },
        }),
        node(7, 2, "RECTANGLE", { name: "OtherPage", size: { x: 20, y: 20 } }),
      ],
      { zstd: true },
    ),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes).toHaveLength(1);
  expect(nodes[0]).toMatchObject({
    name: "Stack",
    layoutMode: "HORIZONTAL",
    itemSpacing: 12,
    width: 320,
    children: [{ name: "Title", characters: "你好 Figma", fontSize: 18 }],
  });
  expect("children" in nodes[0] && nodes[0].children?.[0].parent).toBe(
    nodes[0],
  );
});

it("embeds only images referenced by the selected page, so reloading does not need local files", () => {
  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "RECTANGLE", {
          fillPaints: [
            { type: "IMAGE", image: { hash: new Uint8Array([0xaa]) } },
          ],
        }),
        node(6, 2, "RECTANGLE", {
          fillPaints: [
            { type: "IMAGE", image: { hash: new Uint8Array([0xbb]) } },
          ],
        }),
      ],
      {
        zip: true,
        images: {
          "images/aa": new Uint8Array([1, 2, 3]),
          "images/bb": new Uint8Array([4, 5, 6]),
        },
      },
    ),
  );
  const data = file.convert("0:1");
  expect(Object.keys(data.i)).toEqual(["aa"]);
  expect(data.i.aa).toBe("AQID");
  expect(denormalizeFigmaData(data).nodes[0]).toMatchObject({
    fills: [{ type: "IMAGE", imageHash: "aa" }],
  });
});

it("expands component instances into editable children from the internal component definitions", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 3, "SYMBOL", { name: "Card", size: { x: 100, y: 100 } }),
      node(6, 5, "TEXT", { textData: { characters: "Card title" } }),
      node(7, 1, "INSTANCE", {
        name: "ProductCard",
        symbolData: { symbolID: guid(5) },
      }),
    ]),
  );
  expect(denormalizeFigmaData(file.convert("0:1")).nodes[0]).toMatchObject({
    type: "FRAME",
    name: "ProductCard",
    width: 100,
    children: [{ type: "TEXT", characters: "Card title" }],
  });
});

it("converts binary vector commands to an SVG asset", () => {
  const path = new Uint8Array(19),
    view = new DataView(path.buffer);
  path[0] = 1;
  view.setFloat32(1, 0, true);
  view.setFloat32(5, 0, true);
  path[9] = 2;
  view.setFloat32(10, 10, true);
  view.setFloat32(14, 10, true);
  path[18] = 0;
  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "VECTOR", {
          size: { x: 10, y: 10 },
          fillGeometry: [{ commandsBlob: 0 }],
          fillPaints: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
        }),
      ],
      { blobs: [{ bytes: path }] },
    ),
  );
  expect(denormalizeFigmaData(file.convert("0:1")).nodes[0].svgData).toContain(
    'd="M 0 0 L 10 10 Z"',
  );
});

it("rejects truncated files and missing image data before creating any Studio nodes", () => {
  const file = new FigFile();
  expect(() => file.read(new Uint8Array([1, 2, 3]))).toThrow();
  const valid = fig(pages);
  expect(() => file.read(valid.subarray(0, valid.length - 1))).toThrow();
  expect(() => file.read(zipSync({ "not-canvas.fig": valid }))).toThrow();
  file.read(
    fig([
      ...pages,
      node(5, 1, "RECTANGLE", {
        fillPaints: [
          { type: "IMAGE", image: { hash: new Uint8Array([0xaa]) } },
        ],
      }),
    ]),
  );
  expect(() => file.convert("0:1")).toThrow("Figma image is missing");
  expect(() => file.convert("unknown")).toThrow("Unknown Figma page");
});

it("rejects a cyclic component reference", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 1, "INSTANCE", { symbolData: { symbolID: guid(5) } }),
    ]),
  );
  expect(() => file.convert("0:1")).toThrow("Cyclic Figma component");
});

it("applies the selected variable mode, follows aliases, and preserves baked values for missing references", () => {
  const file = new FigFile();
  const value = (id: number) => ({ value: { alias: { guid: guid(id) } } });
  file.read(
    fig([
      ...pages,
      node(10, 3, "VARIABLE_SET", {
        variableSetModes: [
          { id: guid(20), name: "Light" },
          { id: guid(21), name: "Dark" },
        ],
      }),
      node(11, 3, "VARIABLE", {
        variableSetID: { guid: guid(10) },
        variableDataValues: {
          entries: [
            {
              modeID: guid(20),
              variableData: {
                value: { colorValue: { r: 1, g: 1, b: 1, a: 1 } },
              },
            },
            {
              modeID: guid(21),
              variableData: {
                value: { colorValue: { r: 0, g: 0, b: 0, a: 1 } },
              },
            },
          ],
        },
      }),
      node(12, 3, "VARIABLE", {
        variableDataValues: {
          entries: [{ modeID: guid(20), variableData: value(11) }],
        },
      }),
      node(5, 1, "FRAME", {
        variableModeBySetMap: {
          entries: [
            { variableSetID: { guid: guid(10) }, variableModeID: guid(21) },
          ],
        },
      }),
      node(6, 5, "RECTANGLE", {
        fillPaints: [
          {
            type: "SOLID",
            color: { r: 1, g: 0, b: 0, a: 1 },
            colorVar: value(12),
          },
        ],
      }),
      node(7, 1, "TEXT", {
        fontSize: 18,
        parameterConsumptionMap: {
          entries: [{ variableField: "FONT_SIZE", variableData: value(99) }],
        },
      }),
    ]),
  );
  expect(denormalizeFigmaData(file.convert("0:1")).nodes).toMatchObject([
    { children: [{ fills: [{ color: { r: 0, g: 0, b: 0 } }] }] },
    { fontSize: 18 },
  ]);
});

it("uses component text property overrides and keeps separate SVG assets for differently overridden instances", () => {
  const path = new Uint8Array(9);
  path[0] = 1;
  const file = new FigFile();
  const instance = (id: number, text: string, r: number) =>
    node(id, 1, "INSTANCE", {
      symbolData: {
        symbolID: guid(5),
        symbolOverrides: [
          {
            guidPath: { guids: [guid(7)] },
            fillPaints: [{ type: "SOLID", color: { r, g: 0, b: 0, a: 1 } }],
          },
        ],
      },
      componentPropAssignments: [
        { defID: guid(30), value: { textValue: { characters: text } } },
      ],
    });
  file.read(
    fig(
      [
        ...pages,
        node(5, 3, "SYMBOL", {
          componentPropDefs: [
            {
              id: guid(30),
              initialValue: { textValue: { characters: "Default" } },
            },
          ],
        }),
        node(6, 5, "TEXT", {
          componentPropRefs: [
            { defID: guid(30), componentPropNodeField: "TEXT_DATA" },
          ],
        }),
        node(7, 5, "VECTOR", {
          size: { x: 10, y: -0.000002 },
          fillGeometry: [{ commandsBlob: 0 }],
        }),
        instance(8, "First title", 1),
        instance(9, "Second title", 0),
      ],
      { blobs: [{ bytes: path }] },
    ),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes).toMatchObject([
    {
      children: [
        { characters: "First title" },
        { svgData: expect.stringContaining("rgba(255,0,0,1)"), height: 0 },
      ],
    },
    {
      children: [
        { characters: "Second title" },
        { svgData: expect.stringContaining("rgba(0,0,0,1)") },
      ],
    },
  ]);
});

it("retains group children and inherited fill styles", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(10, 3, "RECTANGLE", {
        fillPaints: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
      }),
      node(5, 1, "GROUP"),
      node(6, 5, "RECTANGLE", { styleIdForFill: { guid: guid(10) } }),
    ]),
  );
  expect(denormalizeFigmaData(file.convert("0:1")).nodes[0]).toMatchObject({
    children: [{ fills: [{ color: { r: 1 } }] }],
  });
});

it("rejects executable names in an embedded schema before compiling it", () => {
  const malicious = structuredClone(schema);
  malicious.definitions[0].name = "GUID;globalThis.figImportInjected=true;//";
  expect(() => new FigFile().read(fig(pages, { schema: malicious }))).toThrow(
    "Invalid Figma schema definition",
  );
  expect(globalThis).not.toHaveProperty("figImportInjected");
});

it("skips unpainted vectors and geometryless vectors without blocking the remaining page", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 1, "VECTOR"),
      node(6, 1, "VECTOR", {
        size: { x: 10, y: 10 },
        fillPaints: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
      }),
      node(7, 1, "RECTANGLE"),
    ]),
  );
  expect(denormalizeFigmaData(file.convert("0:1")).nodes).toMatchObject([
    { type: "RECTANGLE" },
  ]);
});

it("converts vectorNetworkBlob fills and strokes with normalizedSize scaling, and tolerates NaN bounds", () => {
  // 3 vertices, 2 open stroked segments (0->1->2), 0 regions
  const strokeNet = new Uint8Array(12 + 3 * 12 + 2 * 28);
  const sv = new DataView(strokeNet.buffer);
  sv.setUint32(0, 3, true);
  sv.setUint32(4, 2, true);
  sv.setUint32(8, 0, true);
  [
    [0, 0],
    [10, 5],
    [10, 10],
  ].forEach(([x, y], i) => {
    const off = 12 + i * 12;
    sv.setFloat32(off + 4, x, true);
    sv.setFloat32(off + 8, y, true);
  });
  [
    [0, 1],
    [1, 2],
  ].forEach(([start, end], i) => {
    const off = 12 + 3 * 12 + i * 28;
    sv.setUint32(off + 4, start, true);
    sv.setUint32(off + 16, end, true);
  });

  // 3 vertices, 3 segments, 1 filled region (odd/evenodd)
  const fillNet = new Uint8Array(12 + 3 * 12 + 3 * 28 + 8 + 4 + 3 * 4);
  const fv = new DataView(fillNet.buffer);
  fv.setUint32(0, 3, true);
  fv.setUint32(4, 3, true);
  fv.setUint32(8, 1, true);
  [
    [0, 0],
    [10, 0],
    [10, 10],
  ].forEach(([x, y], i) => {
    const off = 12 + i * 12;
    fv.setFloat32(off + 4, x, true);
    fv.setFloat32(off + 8, y, true);
  });
  [
    [0, 1],
    [1, 2],
    [2, 0],
  ].forEach(([start, end], i) => {
    const off = 12 + 3 * 12 + i * 28;
    fv.setUint32(off + 4, start, true);
    fv.setUint32(off + 16, end, true);
  });
  const regOff = 12 + 3 * 12 + 3 * 28;
  fv.setUint32(regOff, 0, true); // ODD -> evenodd
  fv.setUint32(regOff + 4, 1, true); // 1 loop
  fv.setUint32(regOff + 8, 3, true); // 3 segments
  fv.setUint32(regOff + 12, 0, true);
  fv.setUint32(regOff + 16, 1, true);
  fv.setUint32(regOff + 20, 2, true);

  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "VECTOR", {
          size: { x: 20, y: 20 },
          strokeWeight: 2,
          strokeCap: "ROUND",
          strokeJoin: "ROUND",
          strokePaints: [
            { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } },
          ],
          vectorData: {
            vectorNetworkBlob: 0,
            normalizedSize: { x: 10, y: 10 },
          },
        }),
        node(6, 1, "VECTOR", {
          size: { x: 10, y: 10 },
          fillPaints: [{ type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 } }],
          vectorData: {
            vectorNetworkBlob: 1,
            normalizedSize: { x: 10, y: 10 },
          },
        }),
        node(7, 1, "FRAME", {
          size: { x: Number.NaN, y: Number.NaN },
          transform: {
            m00: Number.NaN,
            m01: 0,
            m02: Number.NaN,
            m10: 0,
            m11: 1,
            m12: 5,
          },
        }),
      ],
      { blobs: [{ bytes: strokeNet }, { bytes: fillNet }] },
    ),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0].svgData).toContain('d="M 0 0 L 20 10 L 20 20"');
  expect(nodes[0].svgData).toContain('stroke-linecap="round"');
  expect(nodes[1].svgData).toContain('d="M 0 0 L 10 0 L 10 10 L 0 0 Z"');
  expect(nodes[1].svgData).toContain('fill-rule="evenodd"');
  expect(nodes[2]).toMatchObject({ width: 0, height: 0, x: 0, y: 5 });
});

it("propagates overrides across nested containers, converts BOOLEAN_OPERATION SVGs, and preserves variable opacity and lineHeight", () => {
  const path = new Uint8Array(19);
  const view = new DataView(path.buffer);
  path[0] = 1;
  view.setFloat32(1, 0, true);
  view.setFloat32(5, 0, true);
  path[9] = 2;
  view.setFloat32(10, 12, true);
  view.setFloat32(14, 12, true);
  path[18] = 0;

  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(20, 3, "VARIABLE_SET", {
          variableSetModes: [{ id: guid(21), name: "Default" }],
        }),
        node(22, 3, "VARIABLE", {
          variableSetID: { guid: guid(20) },
          variableDataValues: {
            entries: [
              {
                modeID: guid(21),
                variableData: {
                  value: { colorValue: { r: 0.2, g: 0.4, b: 0.6, a: 0.6 } },
                },
              },
            ],
          },
        }),
        node(5, 3, "SYMBOL", { name: "StatusBar", size: { x: 100, y: 20 } }),
        node(6, 5, "FRAME", { name: "Wrapper", size: { x: 100, y: 20 } }),
        node(7, 6, "TEXT", {
          overrideKey: guid(101),
          textData: { characters: "9:41" },
          fillPaints: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
        }),
        node(8, 6, "BOOLEAN_OPERATION", {
          overrideKey: guid(102),
          size: { x: 12, y: 12 },
          fillPaints: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
        }),
        node(9, 8, "RECTANGLE", { name: "InnerBar" }),
        node(10, 1, "INSTANCE", {
          symbolData: {
            symbolID: guid(5),
            symbolOverrides: [
              {
                guidPath: { guids: [guid(101)] },
                fillPaints: [
                  {
                    type: "SOLID",
                    color: { r: 1, g: 1, b: 1, a: 1 },
                    opacity: 1,
                  },
                ],
              },
              {
                guidPath: { guids: [guid(102)] },
                fillPaints: [
                  {
                    type: "SOLID",
                    color: { r: 1, g: 1, b: 1, a: 1 },
                    opacity: 0.5,
                  },
                ],
              },
            ],
          },
          derivedSymbolData: [
            {
              guidPath: { guids: [guid(102)] },
              fillGeometry: [{ commandsBlob: 0 }],
            },
          ],
        }),
        node(11, 1, "FRAME", {
          name: "Aviso",
          stackMode: "HORIZONTAL",
          size: { x: 200, y: 36 },
        }),
        node(12, 11, "RECTANGLE", {
          name: "AbsoluteBg",
          stackPositioning: "ABSOLUTE",
          mask: true,
          fillPaints: [
            {
              type: "SOLID",
              color: { r: 0.2, g: 0.4, b: 0.6, a: 1 },
              opacity: 0.6,
              colorVar: { value: { alias: { guid: guid(22) } } },
            },
          ],
        }),
        node(13, 11, "TEXT", {
          textData: { characters: "Body" },
          lineHeight: { value: 1.5, units: "RAW" },
        }),
        node(14, 1, "BOOLEAN_OPERATION", {
          name: "FallbackBool",
          fillPaints: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
        }),
        node(15, 14, "RECTANGLE", { name: "ChildRect" }),
      ],
      { blobs: [{ bytes: path }] },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0]).toMatchObject({
    children: [
      {
        name: "Wrapper",
        children: [
          {
            type: "TEXT",
            fills: [{ color: { r: 1, g: 1, b: 1 }, opacity: 1 }],
          },
          {
            type: "BOOLEAN_OPERATION",
            svgData: expect.stringContaining("rgba(255,255,255,0.5)"),
          },
        ],
      },
    ],
  });
  expect(nodes[1]).toMatchObject({
    children: [
      {
        name: "AbsoluteBg",
        layoutPositioning: "ABSOLUTE",
        isMask: true,
        fills: [{ opacity: expect.closeTo(0.6, 5) }],
      },
      {
        characters: "Body",
        lineHeight: { value: 150, unit: "PERCENT" },
      },
    ],
  });
  expect(nodes[2]).toMatchObject({
    name: "FallbackBool",
    type: "FRAME",
    fills: [],
    strokes: [],
    children: [{ name: "ChildRect" }],
  });
});

it("preserves mixed rich-text styleRuns, independent border weights, and dashed vector stroke attributes", () => {
  const strokeNet = new Uint8Array(12 + 2 * 12 + 1 * 28);
  const view = new DataView(strokeNet.buffer);
  view.setUint32(0, 2, true);
  view.setUint32(4, 1, true);
  view.setUint32(8, 0, true);
  view.setFloat32(16, 0, true);
  view.setFloat32(20, 0, true);
  view.setFloat32(28, 20, true);
  view.setFloat32(32, 0, true);
  view.setUint32(40, 0, true);
  view.setUint32(52, 1, true);

  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "TEXT", {
          textData: {
            characters: "Total $8",
            characterStyleIDs: [0, 0, 0, 0, 0, 0, 2, 2],
            styleOverrideTable: [
              {
                type: "TEXT",
                styleID: 2,
                fontSize: 18,
                fontName: { family: "Lato", style: "Bold" },
                fillPaints: [
                  {
                    type: "SOLID",
                    color: { r: 1, g: 0, b: 0, a: 1 },
                    opacity: 1,
                  },
                ],
              },
            ],
          },
        }),
        node(6, 1, "FRAME", {
          name: "Divider",
          borderStrokeWeightsIndependent: true,
          borderBottomWeight: 1,
          strokePaints: [
            { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1 },
          ],
        }),
        node(7, 1, "VECTOR", {
          size: { x: 20, y: 2 },
          strokeWeight: 2,
          dashPattern: [4, 2],
          strokePaints: [
            { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1 },
          ],
          vectorData: { vectorNetworkBlob: 0 },
        }),
      ],
      { blobs: [{ bytes: strokeNet }] },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0]).toMatchObject({
    characters: "Total $8",
    styleRuns: [
      {
        start: 6,
        length: 2,
        style: {
          fontSize: 18,
          fontName: { family: "Lato", style: "Bold" },
          fills: [{ color: { r: 1, g: 0, b: 0 } }],
        },
      },
    ],
  });
  expect(nodes[1]).toMatchObject({
    strokeTopWeight: 0,
    strokeRightWeight: 0,
    strokeBottomWeight: 1,
    strokeLeftWeight: 0,
  });
  expect(nodes[2].svgData).toContain('stroke-dasharray="4 2"');
});

it("does not inherit master SYMBOL canvas constraints or ABSOLUTE positioning onto instances", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 3, "SYMBOL", {
        name: "Header",
        size: { x: 375, y: 88 },
        horizontalConstraint: "SCALE",
        verticalConstraint: "SCALE",
        stackPositioning: "ABSOLUTE",
      }),
      node(6, 1, "INSTANCE", {
        name: "HeaderInstance",
        symbolData: { symbolID: guid(5) },
      }),
    ]),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0]).toMatchObject({
    name: "HeaderInstance",
    width: 375,
    height: 88,
    constraints: { horizontal: "MIN", vertical: "MIN" },
    layoutPositioning: "AUTO",
  });
});

it("respects ellipse strokeAlign and expands SVG viewBox when strokes extend past node bounds", () => {
  // Path blob extending outside 50x50: M -2 -2 L 52 -2 L 52 52 L -2 52 Z
  const ring = new Uint8Array(1 + 4 * 9 + 1);
  const rv = new DataView(ring.buffer);
  let pos = 0;
  const pushPt = (op: number, x: number, y: number) => {
    ring[pos++] = op;
    rv.setFloat32(pos, x, true);
    rv.setFloat32(pos + 4, y, true);
    pos += 8;
  };
  pushPt(1, -2, -2);
  pushPt(2, 52, -2);
  pushPt(2, 52, 52);
  pushPt(2, -2, 52);
  ring[pos] = 0;

  // Circle fill blob inside 50x50: M 0 25 L 50 25 L 25 50 Z
  const fillPath = new Uint8Array(1 + 3 * 9 + 1);
  const fv = new DataView(fillPath.buffer);
  pos = 0;
  const pushFillPt = (op: number, x: number, y: number) => {
    fillPath[pos++] = op;
    fv.setFloat32(pos, x, true);
    fv.setFloat32(pos + 4, y, true);
    pos += 8;
  };
  pushFillPt(1, 0, 25);
  pushFillPt(2, 50, 25);
  pushFillPt(2, 25, 50);
  fillPath[pos] = 0;

  const yellow = [{ type: "SOLID", color: { r: 1, g: 0.84, b: 0, a: 1 }, opacity: 1 }];
  const pale = [{ type: "SOLID", color: { r: 1, g: 0.97, b: 0.8, a: 1 }, opacity: 1 }];
  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "ELLIPSE", {
          name: "InsideCircle",
          size: { x: 50, y: 50 },
          strokeWeight: 4,
          strokeAlign: "INSIDE",
          fillPaints: pale,
          strokePaints: yellow,
        }),
        node(6, 1, "ELLIPSE", {
          name: "CenterCircle",
          size: { x: 50, y: 50 },
          strokeWeight: 3,
          strokeAlign: "CENTER",
          fillPaints: pale,
          strokePaints: yellow,
        }),
        node(7, 1, "ELLIPSE", {
          name: "FillGeomPlusStrokeFallback",
          size: { x: 50, y: 50 },
          strokeWeight: 2,
          strokeAlign: "INSIDE",
          fillGeometry: [{ commandsBlob: 1 }],
          fillPaints: pale,
          strokePaints: yellow,
        }),
        node(8, 1, "ELLIPSE", {
          name: "StrokeGeomOutside",
          size: { x: 50, y: 50 },
          strokeWeight: 2,
          strokeAlign: "OUTSIDE",
          strokeGeometry: [{ commandsBlob: 0 }],
          strokePaints: yellow,
        }),
        node(9, 1, "LINE", {
          name: "HorizontalLine",
          size: { x: 40, y: 0 },
          strokeWeight: 2,
          strokePaints: yellow,
        }),
        node(10, 1, "SECTION", {
          name: "FlowSection",
          size: { x: 400, y: 800 },
        }),
        node(11, 1, "FRAME", {
          name: "GroupWrapper",
          size: { x: 50, y: 50 },
          resizeToFit: true,
          frameMaskDisabled: false,
        }),
        node(12, 1, "FRAME", {
          name: "ClippedFrame",
          size: { x: 50, y: 50 },
          frameMaskDisabled: false,
        }),
      ],
      { blobs: [{ bytes: ring }, { bytes: fillPath }] },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  // INSIDE ellipse stroke insets rx/ry by strokeWeight/2 so viewBox stays 0..50
  expect(nodes[0].svgData).toContain('viewBox="0 0 50 50"');
  expect(nodes[0].svgData).toContain('rx="23" ry="23"');
  // CENTER ellipse expands viewBox by strokeWeight/2 on every edge
  expect(nodes[1].svgData).toContain('width="53" height="53" viewBox="-1.5 -1.5 53 53"');
  expect(nodes[1].svgData).toContain('rx="25" ry="25"');
  // fillGeometry without strokeGeometry still keeps the ellipse stroke
  expect(nodes[2].svgData).toContain('rx="24" ry="24" fill="none"');
  // strokeGeometry extending outside node bounds expands viewBox instead of clipping
  expect(nodes[3].svgData).toContain('width="54" height="54" viewBox="-2 -2 54 54"');
  // horizontal line expands vertically for strokeWeight instead of clipping at y=0
  expect(nodes[4].svgData).toContain('width="40" height="2" viewBox="0 -1 40 2"');
  // sections do not clip children
  expect(nodes[5]).toMatchObject({ type: "FRAME", clipsContent: false });
  // Figma groups (FRAME with resizeToFit=true) never clip children
  expect(nodes[6]).toMatchObject({ type: "FRAME", clipsContent: false });
  // Regular frames with frameMaskDisabled=false clip children
  expect(nodes[7]).toMatchObject({ type: "FRAME", clipsContent: true });
});

it("clips non-ellipse INSIDE/OUTSIDE strokeGeometry, uses analytical INSIDE/OUTSIDE for ellipses, and keeps dynamicStrokeSettings rectangles as wavy vectors", () => {
  const pathBlob = (pts: [number, number, number][]) => {
    const buf = new Uint8Array(pts.length * 9 + 1);
    const dv = new DataView(buf.buffer);
    let pos = 0;
    for (const [op, x, y] of pts) {
      buf[pos++] = op;
      dv.setFloat32(pos, x, true);
      dv.setFloat32(pos + 4, y, true);
      pos += 8;
    }
    buf[pos] = 0;
    return { bytes: buf };
  };
  const rectFill = pathBlob([
    [1, 0, 0],
    [2, 50, 0],
    [2, 50, 50],
    [2, 0, 50],
  ]);
  const fill12 = pathBlob([
    [1, 0, 0],
    [2, 12, 0],
    [2, 12, 12],
    [2, 0, 12],
  ]);
  const centeredBand = pathBlob([
    [1, -2, -2],
    [2, 52, -2],
    [2, 52, 52],
    [2, -2, 52],
  ]);
  const wavyOutline = pathBlob([
    [1, -4, -4],
    [2, 54, -4],
    [2, 54, 54],
    [2, -4, 54],
  ]);
  const yellow = [{ type: "SOLID", color: { r: 1, g: 0.84, b: 0, a: 1 }, opacity: 1 }];
  const magenta = [{ type: "SOLID", color: { r: 0.99, g: 0.32, b: 0.87, a: 1 }, opacity: 1 }];

  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "ELLIPSE", {
          name: "EllipseInsideWithGeom",
          size: { x: 50, y: 50 },
          strokeWeight: 1.5,
          strokeAlign: "INSIDE",
          fillGeometry: [{ commandsBlob: 0 }],
          strokeGeometry: [{ commandsBlob: 1 }],
          strokePaints: yellow,
        }),
        node(6, 1, "ELLIPSE", {
          name: "EllipseOutsideWithGeom",
          size: { x: 12, y: 12 },
          strokeWeight: 1,
          strokeAlign: "OUTSIDE",
          fillGeometry: [{ commandsBlob: 3 }],
          strokeGeometry: [{ commandsBlob: 1 }],
          fillPaints: yellow,
          strokePaints: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1 }],
        }),
        node(7, 1, "VECTOR", {
          name: "VectorInside",
          size: { x: 50, y: 50 },
          strokeWeight: 2,
          strokeAlign: "INSIDE",
          fillGeometry: [{ commandsBlob: 0 }],
          strokeGeometry: [{ commandsBlob: 1 }],
          fillPaints: yellow,
          strokePaints: magenta,
        }),
        node(8, 1, "VECTOR", {
          name: "VectorOutside",
          size: { x: 50, y: 50 },
          strokeWeight: 2,
          strokeAlign: "OUTSIDE",
          fillGeometry: [{ commandsBlob: 0 }],
          strokeGeometry: [{ commandsBlob: 1 }],
          fillPaints: yellow,
          strokePaints: magenta,
        }),
        node(9, 1, "ROUNDED_RECTANGLE", {
          name: "WavyRect",
          size: { x: 50, y: 50 },
          strokeWeight: 5,
          strokeAlign: "CENTER",
          strokeGeometry: [{ commandsBlob: 2 }],
          strokePaints: magenta,
          dynamicStrokeSettings: { frequency: 0.75, wiggle: 0.3, smoothen: 0.5 },
        }),
      ],
      { blobs: [rectFill, centeredBand, wavyOutline, fill12] },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  // Analytical INSIDE ellipse ignores Figma's 2*strokeWeight centered strokeGeometry
  expect(nodes[0].svgData).toContain('width="50" height="50" viewBox="0 0 50 50"');
  expect(nodes[0].svgData).toContain('rx="24.25" ry="24.25" fill="none"');
  expect(nodes[0].svgData).toContain('stroke-width="1.5"');
  // Analytical OUTSIDE ellipse avoids overlapping the 12x12 inner fill
  expect(nodes[1].svgData).toContain('width="14" height="14" viewBox="-1 -1 14 14"');
  expect(nodes[1].svgData).toContain('rx="6.5" ry="6.5" fill="none"');
  // Vector INSIDE clips strokeGeometry to fillGeometry and keeps 50x50 viewBox
  expect(nodes[2].svgData).toContain('width="50" height="50" viewBox="0 0 50 50"');
  expect(nodes[2].svgData).toContain("<clipPath");
  expect(nodes[2].svgData).toContain('clip-path="url(#');
  // Vector OUTSIDE clips strokeGeometry to the evenodd exterior of fillGeometry
  expect(nodes[3].svgData).toContain('width="54" height="54" viewBox="-2 -2 54 54"');
  expect(nodes[3].svgData).toContain('clip-rule="evenodd"');
  // Dynamic-stroke ROUNDED_RECTANGLE converts to VECTOR SVG preserving wavy strokeGeometry
  expect(nodes[4]).toMatchObject({
    type: "VECTOR",
    name: "WavyRect",
  });
  expect(nodes[4].svgData).toContain('width="58" height="58" viewBox="-4 -4 58 58"');
});

it("does not synthesize vectorNetwork fills when fillGeometry is present with an empty commandsBlob", () => {
  const net = new Uint8Array(12 + 2 * 12 + 1 * 28);
  const nv = new DataView(net.buffer);
  nv.setUint32(0, 2, true);
  nv.setUint32(4, 1, true);
  nv.setUint32(8, 0, true);
  nv.setFloat32(12 + 4, 0, true);
  nv.setFloat32(12 + 8, 0, true);
  nv.setFloat32(12 + 12 + 4, 10, true);
  nv.setFloat32(12 + 12 + 8, 5, true);
  nv.setUint32(12 + 24 + 4, 0, true);
  nv.setUint32(12 + 24 + 16, 1, true);

  const emptyGeom = new Uint8Array(0);
  const strokeGeom = new Uint8Array(4 * 9 + 1);
  const sv = new DataView(strokeGeom.buffer);
  let pos = 0;
  for (const [op, x, y] of [
    [1, -1, -1],
    [2, 11, -1],
    [2, 11, 6],
    [2, -1, 6],
  ]) {
    strokeGeom[pos++] = op;
    sv.setFloat32(pos, x, true);
    sv.setFloat32(pos + 4, y, true);
    pos += 8;
  }
  strokeGeom[pos] = 0;

  const green = [{ type: "SOLID", color: { r: 0.18, g: 0.38, b: 0.32, a: 1 }, opacity: 1 }];
  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        node(5, 1, "VECTOR", {
          name: "WalletFlap",
          size: { x: 10, y: 5 },
          strokeWeight: 2,
          strokeAlign: "CENTER",
          fillPaints: green,
          strokePaints: green,
          fillGeometry: [{ commandsBlob: 0 }],
          strokeGeometry: [{ commandsBlob: 1 }],
          vectorData: { vectorNetworkBlob: 2, normalizedSize: { x: 10, y: 5 } },
        }),
      ],
      { blobs: [{ bytes: emptyGeom }, { bytes: strokeGeom }, { bytes: net }] },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0].svgData).toContain('d="M -1 -1 L 11 -1 L 11 6 L -1 6 Z"');
  expect(nodes[0].svgData).not.toContain("M 0 0 L 10 5");
});

it("preserves Figma auto-layout minSize and maxSize constraints", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 1, "FRAME", {
        name: "AmountGroup",
        size: { x: 112, y: 46 },
        stackMode: "VERTICAL",
        stackCounterSizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
        minSize: { value: { x: 112, y: 0 } },
        maxSize: { value: { x: 200, y: 80 } },
      }),
    ]),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0]).toMatchObject({
    name: "AmountGroup",
    minWidth: 112,
    maxWidth: 200,
    maxHeight: 80,
  });
  expect(nodes[0].minHeight).toBeUndefined();
});

it("resolves OVERRIDDEN_SYMBOL_ID instance-swap bindings before expanding nested instances", () => {
  const file = new FigFile();
  const defaultImg = new Uint8Array([0x11, 0x22]);
  const swappedImg = new Uint8Array([0x33, 0x44]);
  const overrideImg = new Uint8Array([0x55, 0x66]);
  file.read(
    fig(
      [
        ...pages,
        // Default illustration symbol (10: 162x162 with vector/rect child 11)
        node(10, 3, "SYMBOL", { size: { x: 162, y: 162 } }),
        node(11, 10, "RECTANGLE", {
          size: { x: 162, y: 162 },
          fillPaints: [{ type: "IMAGE", image: { hash: defaultImg } }],
        }),
        // Swapped illustration symbol (12: 240x240 with child 13)
        node(12, 3, "SYMBOL", { size: { x: 240, y: 240 } }),
        node(13, 12, "ROUNDED_RECTANGLE", {
          size: { x: 240, y: 240 },
          fillPaints: [{ type: "IMAGE", image: { hash: swappedImg } }],
        }),
        // Parent component with INSTANCE_SWAP prop def targeting 10 by default
        node(20, 3, "SYMBOL", {
          size: { x: 335, y: 196 },
          componentPropDefs: [
            {
              id: guid(30),
              initialValue: { guidValue: guid(10) },
              varValue: { value: { symbolIdValue: { guid: guid(10) } } },
            },
          ],
        }),
        // Nested illustration slot (21) defaulting to 10, swapped by prop 30
        node(21, 20, "INSTANCE", {
          size: { x: 120, y: 120 },
          symbolData: { symbolID: guid(10) },
          componentPropRefs: [
            { defID: guid(30), componentPropNodeField: "OVERRIDDEN_SYMBOL_ID" },
          ],
        }),
        // Outer instance overriding prop 30 -> symbol 12 + resizing 13 and overriding fill
        node(40, 1, "INSTANCE", {
          size: { x: 335, y: 165 },
          symbolData: {
            symbolID: guid(20),
            symbolOverrides: [
              {
                guidPath: { guids: [guid(21), guid(13)] },
                fillPaints: [{ type: "IMAGE", image: { hash: overrideImg } }],
              },
            ],
          },
          derivedSymbolData: [
            {
              guidPath: { guids: [guid(21), guid(13)] },
              size: { x: 120, y: 120 },
            },
          ],
          componentPropAssignments: [
            {
              defID: guid(30),
              value: { guidValue: guid(12) },
              varValue: { value: { symbolIdValue: { guid: guid(12) } } },
            },
          ],
        }),
        // Outer instance leaving prop 30 at default (symbol 10)
        node(41, 1, "INSTANCE", {
          size: { x: 335, y: 196 },
          symbolData: { symbolID: guid(20) },
        }),
      ],
      {
        zip: true,
        images: {
          "images/1122": defaultImg,
          "images/3344": swappedImg,
          "images/5566": overrideImg,
        },
      },
    ),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes).toMatchObject([
    {
      id: "0:40",
      children: [
        {
          id: "0:21",
          width: 120,
          height: 120,
          children: [
            {
              id: "0:13",
              width: 120,
              height: 120,
              fills: [{ type: "IMAGE", imageHash: "5566" }],
            },
          ],
        },
      ],
    },
    {
      id: "0:41",
      children: [
        {
          id: "0:21",
          children: [
            {
              id: "0:11",
              width: 162,
              height: 162,
              fills: [{ type: "IMAGE", imageHash: "1122" }],
            },
          ],
        },
      ],
    },
  ]);
});

it("counts and converts only visible top-level container layers per page with coordinates and per-layer images", () => {
  const file = new FigFile();
  const readPages = file.read(
    fig(
      [
        node(1, 0, "CANVAS", { name: "REQ195_还款2.0设计稿" }),
        node(2, 1, "FRAME", {
          name: "还款H5引导页",
          size: { x: 390, y: 844 },
          transform: { m00: 1, m01: 0, m02: 100, m10: 0, m11: 1, m12: 200 },
          fillPaints: [{ type: "IMAGE", image: { hash: new Uint8Array([0xaa]) } }],
        }),
        node(3, 1, "SECTION", {
          name: "1、还款主页结构对比",
          size: { x: 960, y: 700 },
          transform: { m00: 1, m01: 0, m02: 600, m10: 0, m11: 1, m12: 240 },
        }),
        node(4, 3, "FRAME", {
          name: "ScreenB",
          size: { x: 390, y: 844 },
          horizontalConstraint: "SCALE",
          verticalConstraint: "SCALE",
          fillPaints: [{ type: "IMAGE", image: { hash: new Uint8Array([0xbb]) } }],
        }),
        node(5, 1, "FRAME", {
          name: "HiddenFrame",
          visible: false,
          size: { x: 390, y: 844 },
        }),
        node(6, 1, "TEXT", {
          name: "CanvasNote",
          size: { x: 200, y: 24 },
          textData: { characters: "Annotation" },
        }),
        node(7, 1, "VECTOR", {
          name: "Arrow",
          size: { x: 40, y: 40 },
        }),
        node(8, 1, "COMPONENT_SET", {
          name: "ButtonVariants",
          size: { x: 240, y: 120 },
          transform: { m00: 1, m01: 0, m02: 1700, m10: 0, m11: 1, m12: 200 },
        }),
      ],
      {
        zip: true,
        images: {
          "images/aa": new Uint8Array([1, 2, 3]),
          "images/bb": new Uint8Array([4, 5, 6]),
        },
      },
    ),
  );
  expect(readPages).toEqual([
    { id: "0:1", name: "REQ195_还款2.0设计稿", layerCount: 3 },
  ]);

  const layers = file.convertPageLayers("0:1");
  expect(layers.map((l) => ({ name: l.name, x: l.x, y: l.y, width: l.width, height: l.height }))).toEqual([
    { name: "还款H5引导页", x: 100, y: 200, width: 390, height: 844 },
    { name: "1、还款主页结构对比", x: 600, y: 240, width: 960, height: 844 },
    { name: "ButtonVariants", x: 1700, y: 200, width: 240, height: 120 },
  ]);
  expect(Object.keys(layers[0].data.i)).toEqual(["aa"]);
  expect(Object.keys(layers[1].data.i)).toEqual(["bb"]);
  expect(Object.keys(layers[2].data.i)).toEqual([]);
  const sectionNodes = denormalizeFigmaData(layers[1].data).nodes;
  expect((sectionNodes[0] as any).children[0].constraints).toMatchObject({
    horizontal: "MIN",
    vertical: "MIN",
  });
});

it("expands top-level unclipped frames to fit overflowing visible children without expanding clipped frames", () => {
  const file = new FigFile();
  file.read(
    fig([
      node(1, 0, "CANVAS", { name: "Page 1" }),
      node(2, 1, "FRAME", {
        name: "UnclippedBoard",
        size: { x: 2794, y: 1000 },
        frameMaskDisabled: true,
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      }),
      node(3, 2, "RECTANGLE", {
        name: "ExtendedRight",
        size: { x: 477, y: 1200 },
        transform: { m00: 1, m01: 0, m02: 2762, m10: 0, m11: 1, m12: 100 },
      }),
      node(4, 2, "FRAME", {
        name: "NestedUnclipped",
        size: { x: 100, y: 100 },
        frameMaskDisabled: true,
        transform: { m00: 1, m01: 0, m02: 10, m10: 0, m11: 1, m12: 10 },
      }),
      node(5, 4, "RECTANGLE", {
        name: "DeepOverflow",
        size: { x: 200, y: 1500 },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      }),
      node(6, 2, "RECTANGLE", {
        name: "HiddenOverflow",
        visible: false,
        size: { x: 9999, y: 9999 },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      }),
      node(7, 1, "FRAME", {
        name: "ClippedBoard",
        size: { x: 390, y: 844 },
        frameMaskDisabled: false,
        transform: { m00: 1, m01: 0, m02: 4000, m10: 0, m11: 1, m12: 0 },
      }),
      node(8, 7, "RECTANGLE", {
        name: "ClippedOverflow",
        size: { x: 800, y: 1600 },
        transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      }),
    ]),
  );
  const layers = file.convertPageLayers("0:1");
  expect(
    layers.map((l) => ({ name: l.name, width: l.width, height: l.height })),
  ).toEqual([
    { name: "UnclippedBoard", width: 3239, height: 1510 },
    { name: "ClippedBoard", width: 390, height: 844 },
  ]);
});

it("scales nested component instances by uniformScaleFactor without double-scaling derivedSymbolData", () => {
  const makeRectBlob = (w: number, h: number) => {
    const buf = new Uint8Array(4 * 9 + 1);
    const v = new DataView(buf.buffer);
    let o = 0;
    const pts: [number, number, number][] = [
      [1, 0, 0],
      [2, w, 0],
      [2, w, h],
      [2, 0, h],
    ];
    for (const [op, x, y] of pts) {
      buf[o++] = op;
      v.setFloat32(o, x, true);
      v.setFloat32(o + 4, y, true);
      o += 8;
    }
    buf[o] = 0;
    return buf;
  };

  const file = new FigFile();
  file.read(
    fig(
      [
        ...pages,
        // Inner master SYMBOL (App icon, 256x256)
        node(10, 3, "SYMBOL", {
          name: "App icon",
          size: { x: 256, y: 256 },
          cornerRadius: 64,
          strokeWeight: 0.5,
        }),
        node(11, 10, "FRAME", {
          name: "Monogram",
          size: { x: 170, y: 149 },
          transform: { m00: 1, m01: 0, m02: 43, m10: 0, m11: 1, m12: 55.5 },
        }),
        // Vector overridden by outer derivedSymbolData (must not double-scale)
        node(12, 11, "VECTOR", {
          name: "Glyph",
          size: { x: 170, y: 149 },
          fillPaints: [{ type: "SOLID", color: { r: 0.8, g: 1, b: 0.2, a: 1 } }],
          fillGeometry: [{ commandsBlob: 0 }],
        }),
        // Vector WITHOUT derivedSymbolData override (must scale by combined factor)
        node(13, 10, "VECTOR", {
          name: "RawBadge",
          size: { x: 32, y: 32 },
          transform: { m00: 1, m01: 0, m02: 160, m10: 0, m11: 1, m12: 128 },
          fillPaints: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
          fillGeometry: [{ commandsBlob: 2 }],
        }),
        // Outer master SYMBOL (Logo, 351x84)
        node(20, 3, "SYMBOL", {
          name: "Logo",
          size: { x: 351, y: 84 },
        }),
        // Inner scaled INSTANCE inside Logo (84/256 = 0.328125)
        node(21, 20, "INSTANCE", {
          name: "App icon",
          size: { x: 84, y: 84 },
          cornerRadius: 21,
          strokeWeight: 0.1640625,
          symbolData: {
            symbolID: guid(10),
            uniformScaleFactor: 0.328125,
          },
          derivedSymbolData: [
            {
              guidPath: { guids: [guid(12)] },
              fillGeometry: [{ commandsBlob: 3 }],
            },
          ],
        }),
        node(22, 20, "TEXT", {
          name: "Brand",
          size: { x: 241, y: 72 },
          transform: { m00: 1, m01: 0, m02: 108, m10: 0, m11: 1, m12: 6 },
          fontSize: 57,
          lineHeight: { value: 72, units: "PIXELS" },
          letterSpacing: { value: -4, units: "PERCENT" },
          textData: {
            characters: "TaraCash",
            characterStyleIDs: [1, 1, 1, 1, 0, 0, 0, 0],
            styleOverrideTable: [
              {
                styleID: 1,
                fontSize: 54,
                letterSpacing: { value: 3, units: "PIXELS" },
                lineHeight: { value: 66, units: "PIXELS" },
              },
            ],
          },
        }),
        node(23, 20, "FRAME", {
          name: "Tag",
          size: { x: 90, y: 30 },
          transform: { m00: 1, m01: 0, m02: 120, m10: 0, m11: 1, m12: 45 },
          stackMode: "HORIZONTAL",
          stackSpacing: 12,
          stackHorizontalPadding: 15,
          stackVerticalPadding: 6,
          effects: [
            {
              type: "DROP_SHADOW",
              radius: 9,
              spread: 3,
              offset: { x: 0, y: 6 },
            },
          ],
        }),
        // Outer scaled INSTANCE on page (1/3)
        node(30, 1, "INSTANCE", {
          name: "Logo",
          size: { x: 117, y: 28 },
          transform: { m00: 1, m01: 0, m02: 20, m10: 0, m11: 1, m12: 107 },
          symbolData: {
            symbolID: guid(20),
            uniformScaleFactor: 1 / 3,
          },
          derivedSymbolData: [
            {
              guidPath: { guids: [guid(21), guid(12)] },
              fillGeometry: [{ commandsBlob: 1 }],
            },
            {
              guidPath: { guids: [guid(22)] },
              size: { x: 81, y: 24 },
            },
          ],
        }),
      ],
      {
        blobs: [
          { bytes: makeRectBlob(170, 149) },
          { bytes: makeRectBlob(170 * (28 / 256), 149 * (28 / 256)) },
          { bytes: makeRectBlob(32, 32) },
          { bytes: makeRectBlob(170 * 0.328125, 149 * 0.328125) },
        ],
      },
    ),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes).toHaveLength(1);
  const logo = nodes[0] as any;
  expect(logo).toMatchObject({ name: "Logo", width: 117, height: 28, x: 20, y: 107 });

  const icon = logo.children[0];
  expect(icon.width).toBeCloseTo(28, 4);
  expect(icon.height).toBeCloseTo(28, 4);
  expect(icon.cornerRadius).toBeCloseTo(7, 4);
  expect(icon.strokeWeight).toBeCloseTo(0.1640625 / 3, 5);

  const monogram = icon.children[0];
  expect(monogram.x).toBeCloseTo(43 * (28 / 256), 4);
  expect(monogram.y).toBeCloseTo(55.5 * (28 / 256), 4);
  expect(monogram.width).toBeCloseTo(170 * (28 / 256), 4);
  expect(monogram.height).toBeCloseTo(149 * (28 / 256), 4);

  const glyph = monogram.children[0];
  expect(glyph.width).toBeCloseTo(170 * (28 / 256), 4);
  expect(glyph.height).toBeCloseTo(149 * (28 / 256), 4);
  const glyphVb = glyph.svgData.match(/viewBox="([^"]+)"/)[1].split(" ").map(Number);
  expect(glyphVb[2]).toBeCloseTo(170 * (28 / 256), 3);
  expect(glyphVb[3]).toBeCloseTo(149 * (28 / 256), 3);

  const rawBadge = icon.children[1];
  expect(rawBadge.x).toBeCloseTo(160 * (28 / 256), 4);
  expect(rawBadge.y).toBeCloseTo(128 * (28 / 256), 4);
  expect(rawBadge.width).toBeCloseTo(32 * (28 / 256), 4);
  const badgeVb = rawBadge.svgData.match(/viewBox="([^"]+)"/)[1].split(" ").map(Number);
  expect(badgeVb[2]).toBeCloseTo(32 * (28 / 256), 3);
  expect(badgeVb[3]).toBeCloseTo(32 * (28 / 256), 3);

  const brand = logo.children[1];
  expect(brand.x).toBeCloseTo(36, 4);
  expect(brand.y).toBeCloseTo(2, 4);
  expect(brand.width).toBeCloseTo(81, 4);
  expect(brand.height).toBeCloseTo(24, 4);
  expect(brand.fontSize).toBeCloseTo(19, 4);
  expect(brand.lineHeight).toMatchObject({
    value: expect.closeTo(24, 4),
    unit: "PIXELS",
  });
  expect(brand.letterSpacing).toMatchObject({
    value: expect.closeTo(-4, 4),
    unit: "PERCENT",
  });
  expect(brand.styleRuns[0].style.fontSize).toBeCloseTo(18, 4);
  expect(brand.styleRuns[0].style.letterSpacing).toMatchObject({
    value: expect.closeTo(1, 4),
    unit: "PIXELS",
  });
  expect(brand.styleRuns[0].style.lineHeight).toMatchObject({
    value: expect.closeTo(22, 4),
    unit: "PIXELS",
  });

  const tag = logo.children[2];
  expect(tag.x).toBeCloseTo(40, 4);
  expect(tag.y).toBeCloseTo(15, 4);
  expect(tag.width).toBeCloseTo(30, 4);
  expect(tag.itemSpacing).toBeCloseTo(4, 4);
  expect(tag.paddingLeft).toBeCloseTo(5, 4);
  expect(tag.paddingTop).toBeCloseTo(2, 4);
  expect(tag.effects[0].radius).toBeCloseTo(3, 4);
  expect(tag.effects[0].spread).toBeCloseTo(1, 4);
  expect(tag.effects[0].offset).toMatchObject({
    x: expect.closeTo(0, 4),
    y: expect.closeTo(2, 4),
  });
});

it("preserves scrollDirection as overflowDirection on frames", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(10, 1, "FRAME", {
        name: "VerticalScroll",
        size: { x: 375, y: 554 },
        scrollDirection: "VERTICAL",
      }),
      node(11, 1, "FRAME", {
        name: "HorizontalScroll",
        size: { x: 375, y: 120 },
        scrollDirection: "HORIZONTAL",
      }),
      node(12, 1, "FRAME", {
        name: "BothScroll",
        size: { x: 375, y: 300 },
        scrollDirection: "BOTH",
      }),
      node(13, 1, "FRAME", {
        name: "NoScroll",
        size: { x: 375, y: 300 },
        scrollDirection: "NONE",
      }),
    ]),
  );

  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  expect(nodes[0]).toMatchObject({
    name: "VerticalScroll",
    overflowDirection: "VERTICAL",
  });
  expect(nodes[1]).toMatchObject({
    name: "HorizontalScroll",
    overflowDirection: "HORIZONTAL",
  });
  expect(nodes[2]).toMatchObject({
    name: "BothScroll",
    overflowDirection: "BOTH",
  });
  expect((nodes[3] as any).overflowDirection).toBeUndefined();
});

it("applies root-level symbolOverrides targeting the master SYMBOL without clobbering direct instance fields", () => {
  const file = new FigFile();
  file.read(
    fig([
      ...pages,
      node(5, 2, "SYMBOL", {
        name: "Button",
        size: { x: 200, y: 48 },
        cornerRadius: 12,
        rectangleTopLeftCornerRadius: 12,
        rectangleTopRightCornerRadius: 12,
        rectangleBottomLeftCornerRadius: 12,
        rectangleBottomRightCornerRadius: 12,
        stackCounterSizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
        fillPaints: [
          { type: "SOLID", color: { r: 0.06, g: 0.17, b: 0.33, a: 1 } },
        ],
      }),
      node(6, 5, "TEXT", {
        name: "Label",
        textData: { characters: "Action" },
      }),
      // Tab instance clears fillPaints & cornerRadius only via self-targeting override.
      node(10, 1, "INSTANCE", {
        name: "Tab",
        size: { x: 150, y: 48 },
        symbolData: {
          symbolID: guid(5),
          symbolOverrides: [
            {
              guidPath: { guids: [guid(5)] },
              fillPaints: [],
              cornerRadius: 0,
              rectangleTopLeftCornerRadius: 0,
              rectangleTopRightCornerRadius: 0,
              rectangleBottomLeftCornerRadius: 0,
              rectangleBottomRightCornerRadius: 0,
              stackCounterSizing: "FIXED",
            },
            {
              guidPath: { guids: [guid(6)] },
              textData: { characters: "E-wallet" },
            },
          ],
        },
      }),
      // Direct instance fillPaints (resolved variable value) stays ahead of stale self-override.
      node(11, 1, "INSTANCE", {
        name: "ResolvedCard",
        size: { x: 150, y: 48 },
        fillPaints: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }],
        symbolData: {
          symbolID: guid(5),
          symbolOverrides: [
            {
              guidPath: { guids: [guid(5)] },
              fillPaints: [
                { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } },
              ],
            },
          ],
        },
      }),
    ]),
  );
  const { nodes } = denormalizeFigmaData(file.convert("0:1"));
  const tab = nodes.find((n: any) => n.name === "Tab") as any;
  expect(tab).toMatchObject({
    name: "Tab",
    fills: [],
    cornerRadius: 0,
    topLeftRadius: 0,
    topRightRadius: 0,
    bottomLeftRadius: 0,
    bottomRightRadius: 0,
    counterAxisSizingMode: "FIXED",
  });
  expect(tab.children[0].characters).toBe("E-wallet");
  const resolvedCard = nodes.find((n: any) => n.name === "ResolvedCard") as any;
  expect(resolvedCard.fills[0].color).toMatchObject({ r: 1, g: 1, b: 1, a: 1 });
});
