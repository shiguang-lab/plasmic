const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ReactNode = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const OfficialIcons = require("@ant-design/icons");
const { JSDOM } = require("jsdom");

const iconData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "build", "antd-icons-data.json"), "utf8"),
);
const allNames = Object.keys(iconData).sort();

const SECTIONS = {
  outlined: "Outlined",
  filled: "Filled",
  twotone: "Two Tone",
};

function createHostWindow() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  win.eval(
    fs.readFileSync(
      path.join(__dirname, "../sub/public/static/sub/build/client.js"),
      "utf8",
    ),
  );
  return win;
}

function getIconsMap(win) {
  const map = new Map();
  for (const entry of win.__PlasmicComponentRegistry ?? []) {
    if (/^plasmic-antd-icon-/.test(entry.meta.name)) {
      map.set(entry.meta.importName, entry);
    }
  }
  return map;
}

function renderIconHtml(win, component, props) {
  const { React, ReactDOM, ReactDOMClient } = win.__Sub;
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = ReactDOMClient.createRoot(host);
  try {
    ReactDOM.flushSync(() => root.render(React.createElement(component, props)));
    return host.innerHTML;
  } finally {
    ReactDOM.flushSync(() => root.unmount());
    host.remove();
  }
}

function normalizeStyleDiff(html) {
  return html.replace(/style="([^"]*)"/g, (_m, style) => {
    const parts = style
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("-ms-transform:"))
      .map((s) => s.replace(/:\s+/, ":"))
      .join(";");
    return `style="${parts}"`;
  });
}

for (const suffix of ["-v2"]) {
  test(`antd-icons-canvas${suffix} matches official @ant-design/icons for all 848 icons`, () => {
    const canvasWin = createHostWindow();
    try {
      const canvasBundlePath = path.join(
        __dirname,
        "build",
        `antd-icons-canvas${suffix}.js`,
      );
      const canvasSize = fs.statSync(canvasBundlePath).size;
      assert.ok(
        canvasSize < 50 * 1024,
        `Expected lean shell < 50 KB, got ${canvasSize} bytes`,
      );

      canvasWin.eval(fs.readFileSync(canvasBundlePath, "utf8"));
      assert.equal(getIconsMap(canvasWin).size, 0, "shell registers zero icons on load");

      // 1. Incremental subset registration preserves component identity and skips duplicates.
      const subset = {
        PlusOutlined: iconData.PlusOutlined,
        AccountBookTwoTone: iconData.AccountBookTwoTone,
      };
      assert.equal(canvasWin.__PlasmicAntdIconsCanvas.register(subset), 2);
      assert.equal(canvasWin.__PlasmicAntdIconsCanvas.has("PlusOutlined"), true);
      assert.equal(canvasWin.__PlasmicAntdIconsCanvas.has("SearchOutlined"), false);
      const plusBefore = getIconsMap(canvasWin).get("PlusOutlined").component;
      assert.equal(canvasWin.__PlasmicAntdIconsCanvas.register(subset), 0);

      // 2. Register remaining icons and verify identity preserved.
      assert.equal(canvasWin.__PlasmicAntdIconsCanvas.register(iconData), allNames.length - 2);
      assert.equal(
        getIconsMap(canvasWin).get("PlusOutlined").component,
        plusBefore,
        "incremental registration must keep existing component reference",
      );

      const canvasMap = getIconsMap(canvasWin);
      assert.equal(canvasMap.size, 848);

      // 3. Exact metadata & rendered outerHTML parity across all 848 official icons.
      for (const name of allNames) {
        const theme = iconData[name][1];
        const actual = canvasMap.get(name);
        assert.ok(actual, `Missing icon ${name}`);
        assert.deepEqual(JSON.parse(JSON.stringify(actual.meta)), {
          name: `plasmic-antd-icon-${name}`,
          displayName: name,
          importPath: "@ant-design/icons",
          importName: name,
          section: SECTIONS[theme],
          props: {
            spin: { type: "boolean", defaultValueHint: false },
            rotate: "number",
            ...(theme === "twotone"
              ? { twoToneColor: { type: "color" } }
              : {}),
          },
          defaultStyles: { fontSize: "16px" },
        });

        const props = {
          className: "test-cls",
          rotate: 45,
          spin: true,
          style: { color: "rgb(12, 34, 56)", fontSize: 18 },
        };
        const expectedHtml = renderToStaticMarkup(
          ReactNode.createElement(OfficialIcons[name], props),
        );
        assert.equal(
          normalizeStyleDiff(renderIconHtml(canvasWin, actual.component, props)),
          normalizeStyleDiff(expectedHtml),
          `HTML mismatch for ${name}`,
        );

        if (name.endsWith("TwoTone")) {
          for (const twoToneColor of ["#ff0000", ["#112233", "#445566"]]) {
            assert.equal(
              normalizeStyleDiff(renderIconHtml(canvasWin, actual.component, { twoToneColor })),
              normalizeStyleDiff(
                renderToStaticMarkup(
                  ReactNode.createElement(OfficialIcons[name], { twoToneColor }),
                ),
              ),
              `TwoTone mismatch for ${name} (${JSON.stringify(twoToneColor)})`,
            );
          }
        }
      }

      // 4. Verify ref forwarding and click handler on sample icons.
      const { React, ReactDOM, ReactDOMClient } = canvasWin.__Sub;
      const host = canvasWin.document.createElement("div");
      canvasWin.document.body.appendChild(host);
      const root = ReactDOMClient.createRoot(host);
      let refNode = null;
      let clicked = 0;
      try {
        ReactDOM.flushSync(() =>
          root.render(
            React.createElement(canvasMap.get("PlusOutlined").component, {
              ref: (el) => {
                refNode = el;
              },
              onClick: () => {
                clicked++;
              },
            }),
          ),
        );
        assert.ok(refNode && refNode.classList.contains("anticon-plus"));
        assert.equal(refNode.getAttribute("tabindex"), "-1");
        refNode.click();
        assert.equal(clicked, 1);
      } finally {
        ReactDOM.flushSync(() => root.unmount());
        host.remove();
      }
    } finally {
      canvasWin.close();
    }
  });
}
