const esbuild = require("esbuild");
const alias = require("esbuild-plugin-alias");
const { externalGlobalPlugin } = require("esbuild-plugin-external-global");
const fs = require("fs");
const path = require("path");
const sha256 = require("sha256");
const hostlessPkgNames = require("./hostlessList.json");
const { reactCompilerPlugin } = require("./react-compiler.cjs");

// PNPM does not install dependences from the linked internal-react-slick, so resolve
// them from the locked react-slick installation from @plasmicpkgs/react-slick.
const registeredReactSlickDir = path.dirname(
  require.resolve("@plasmicpkgs/react-slick/package.json"),
);
const installedReactSlickDir = path.dirname(
  require.resolve("react-slick/package.json", {
    paths: [registeredReactSlickDir],
  }),
);
const reactSlickDependencyAliases = Object.fromEntries(
  ["json2mq", "lodash.debounce"].map((dependency) => [
    dependency,
    require.resolve(dependency, {
      paths: [installedReactSlickDir, __dirname],
    }),
  ]),
);

const inlineCssPlugin = () => {
  return {
    name: "esbuild-plugin-inline-css",
    setup(build) {
      build.onLoad({ filter: /\.(css)$/ }, async (args) => {
        const sourcePath = path.resolve(args.resolveDir, args.path);
        const sourceJS = await generateInjectCSS(sourcePath);
        return {
          contents: sourceJS,
          loader: "js",
        };
      });
    },
  };
};

async function generateInjectCSS(sourcePath) {
  const styleID = sha256(sourcePath);
  const sourceCSS = fs.readFileSync(sourcePath);

  return `(function(){
        if (!document.getElementById('${styleID}')) {
            var e = document.createElement('style');
            e.id = '${styleID}';
            e.textContent = ${JSON.stringify(sourceCSS.toString())};
            document.head.appendChild(e);
        }
    })();`;
}

const isProd = process.env.NODE_ENV === "production";
const maybeBuildIndex = parseInt(process.env.BUILD_INDEX);
const watchMode = !!process.env.ESBUILD_WATCH;

// @react/ui imports Antd's ESM component entry points. They must use the same
// ConfigProvider and CSS-in-JS cache as the ordinary `antd` imports.
const antd6Modules = {
  antd: "(__Sub.Antd6 ?? __CanvasPkgs.Antd6)",
  ...Object.fromEntries(
    [
      ["button", "Button"],
      ["config-provider", "ConfigProvider"],
      ["divider", "Divider"],
      ["dropdown", "Dropdown"],
      ["message", "message"],
      ["modal", "Modal"],
      ["notification", "notification"],
      ["tooltip", "Tooltip"],
    ].map(([entry, exported]) => [
      `antd/es/${entry}/index.js`,
      `(__Sub.Antd6 ?? __CanvasPkgs.Antd6).${exported}`,
    ]),
  ),
  "antd/es/locale/zh_CN": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeZhCN",
  "antd/es/locale/zh_CN.js": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeZhCN",
  "antd/lib/locale/zh_CN.js": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeZhCN",
  "antd/lib/locale/en_US.js": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeEnUS",
  "antd/es/locale/en_US": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeEnUS",
  "antd/es/locale/en_US.js": "(__Sub.Antd6 ?? __CanvasPkgs.Antd6).localeEnUS",
};

const stripCanvasBloatPlugin = () => ({
  name: "esbuild-plugin-strip-canvas-bloat",
  setup(build) {
    build.onLoad({ filter: /thumbnails\.plasmic\.json$/ }, () => ({
      contents: "{}",
      loader: "json",
    }));
    build.onLoad({ filter: /dayjs[\\/]locale[\\/][^\\/]+\.js$/ }, (args) => {
      if (/[\\/](zh-cn|en)\.js$/.test(args.path)) {
        return undefined;
      }
      return { contents: "", loader: "js" };
    });
    build.onLoad({ filter: /antd[\\/](lib|es)[\\/]locale[\\/][^\\/]+\.js$/ }, (args) => {
      if (/[\\/](zh_CN|en_US)\.js$/.test(args.path)) {
        return undefined;
      }
      const match = args.path.match(/([^\\/]+)\.js$/);
      const name = match ? match[1] : "";
      return {
        contents: `module.exports = { locale: ${JSON.stringify(name)} };`,
        loader: "js",
      };
    });
  },
});

const stripMaterialUiIconsPlugin = () => ({
  name: "esbuild-plugin-strip-material-ui-icons",
  setup(build) {
    build.onLoad({ filter: /material-ui[\\/]dist[\\/]index\.esm\.js$/ }, (args) => {
      const source = fs.readFileSync(args.path, "utf8");
      const iconImport = /import\s+\*\s+as\s+icons\s+from\s+["']@mui\/icons-material["'];/;
      const iconNamesDecl = /var\s+iconNames\s*=\s*Object\.keys\(icons\)\.filter\(\(name\)\s*=>\s*name\s*!==\s*["']default["']\)\.sort\(\);/;
      const availableDecl = /var\s+availableIcons\s*=\s*new\s+Set\(iconNames\);/;
      const mIconDecl = /var\s+MIcon\s*=\s*React\.forwardRef\(function\s+MIcon2\(\{\s*name\s*=\s*["']Search["'],\s*\.\.\.props\s*\},\s*ref\)\s*\{[\s\S]*?\}\);/;
      if (
        !iconImport.test(source) ||
        !iconNamesDecl.test(source) ||
        !availableDecl.test(source) ||
        !mIconDecl.test(source)
      ) {
        throw new Error(
          `stripMaterialUiIconsPlugin could not match MIcon block in ${args.path}`,
        );
      }
      const runtimeBlock = `
var __muiIconDefs = new Map();
var __muiIconCache = new Map();
var __muiListeners = new Set();
var __muiIsFull = false;
var iconNames = [];
var __muiBuildNode = function(node, key) {
  if (typeof node === "string") {
    return React.createElement("path", key !== undefined ? { key: key, d: node } : { d: node });
  }
  if (Array.isArray(node)) {
    if (node[0] === "$") {
      var tag = node[1];
      var props = node[2] || {};
      var nodeKey = node[3] !== undefined ? node[3] : key;
      var nextProps = {};
      for (var k in props) {
        if (k !== "children") nextProps[k] = props[k];
      }
      if (nodeKey !== undefined) nextProps.key = nodeKey;
      var children = props.children !== undefined ? __muiBuildNode(props.children) : undefined;
      return React.createElement(tag === "Fragment" ? React.Fragment : tag, nextProps, children);
    }
    return node.map(function(child, i) { return __muiBuildNode(child, i); });
  }
  return node;
};
var __muiGetIcon = function(name) {
  if (__muiIconCache.has(name)) return __muiIconCache.get(name);
  var def = __muiIconDefs.get(name);
  if (!def) return void 0;
  var node = __muiBuildNode(def);
  var comp = React.memo(React.forwardRef(function(props, ref) {
    return jsx(SvgIcon, Object.assign({
      "data-testid": process.env.NODE_ENV !== "production" ? name + "Icon" : void 0,
      ref: ref,
      children: node
    }, props));
  }));
  __muiIconCache.set(name, comp);
  return comp;
};
(typeof window !== "undefined" ? window : globalThis).__PlasmicMuiIconsRuntime = {
  has: function(name) { return __muiIconDefs.has(name); },
  isFull: function() { return __muiIsFull; },
  getRegisteredNames: function() { return Array.from(__muiIconDefs.keys()); },
  register: function(defs, opts) {
    var added = 0;
    for (var name in defs) {
      if (!__muiIconDefs.has(name) && defs[name] !== undefined) {
        __muiIconDefs.set(name, defs[name]);
        added++;
      }
    }
    if (opts && opts.updateMeta) {
      __muiIsFull = true;
      var allNames = Array.from(__muiIconDefs.keys()).sort();
      iconNames.length = 0;
      for (var i = 0; i < allNames.length; i++) iconNames.push(allNames[i]);
      var reg = (typeof window !== "undefined" ? window : globalThis).__PlasmicComponentRegistry;
      if (Array.isArray(reg)) {
        for (var j = 0; j < reg.length; j++) {
          var entry = reg[j];
          if (entry && entry.meta && entry.meta.name === "plasmic-material-ui-m-icon" && entry.meta.props && entry.meta.props.name) {
            entry.meta.props.name.options = allNames;
          }
        }
      }
    }
    if (added > 0) {
      __muiListeners.forEach(function(fn) { fn(); });
    }
    return added;
  }
};
var MIcon = React.forwardRef(function MIcon2(_ref, ref) {
  var name = _ref.name === void 0 ? "Search" : _ref.name;
  var props = {};
  for (var k in _ref) {
    if (k !== "name") props[k] = _ref[k];
  }
  var _state = React.useState(0);
  var setVer = _state[1];
  React.useEffect(function() {
    if (__muiIconDefs.has(name)) return;
    var listener = function() { setVer(function(v) { return v + 1; }); };
    __muiListeners.add(listener);
    return function() { __muiListeners.delete(listener); };
  }, [name]);
  var Icon = __muiGetIcon(name);
  return Icon ? jsx(Icon, Object.assign({}, props, { ref: ref })) : null;
});
`;
      const contents = source
        .replace(iconImport, 'import SvgIcon from "@mui/material/SvgIcon";')
        .replace(iconNamesDecl, "")
        .replace(availableDecl, "")
        .replace(mIconDecl, runtimeBlock);
      return { contents, loader: "js" };
    });
  },
});

// All supported canvas hosts provide __Sub.jsxRuntime and __Sub.jsxDevRuntime,
// so browser packages emit only the -v2 bundles (reusing the host JSX runtime
// instead of duplicating react/jsx-runtime in every package bundle).
//
// Use the same versioning for every code component bundle.
const clientEntries = [
  {
    pkg: "index",
  },
  { pkg: "antd6-runtime" },
  { pkg: "antd6", useSubJSXRuntime: true, canvasSlim: true },
  { pkg: "material-ui", useSubJSXRuntime: true, canvasSlim: true },
  { pkg: "antd-icons-canvas", useSubJSXRuntime: true },
  ...hostlessPkgNames
    // Browser builds use antd-icons-canvas + antd-icons-data.json and
    // material-ui-canvas + material-ui-icons-data.json; serverConfigs still
    // emits the full CJS bundles in build-server/ for package installation.
    .filter((pkg) => pkg !== "antd-icons" && pkg !== "material-ui")
    .map((pkg) => ({
      pkg,
      useSubJSXRuntime: true,
    })),
];

const clientConfigs = clientEntries.map(({ pkg, useSubJSXRuntime, canvasSlim }) => ({
  entryPoints: [`./src/${pkg}.ts`],
  outfile: `./build/${pkg === "index" ? "client" : canvasSlim ? `${pkg}-canvas` : pkg}${
    useSubJSXRuntime ? "-v2" : ""
  }.js`,
  plugins: [
    ...(canvasSlim && pkg === "antd6" ? [stripCanvasBloatPlugin()] : []),
    ...(canvasSlim && pkg === "material-ui" ? [stripMaterialUiIconsPlugin()] : []),
    reactCompilerPlugin(),
    externalGlobalPlugin({
      react: "__Sub.React",
      "react-dom": "__Sub.ReactDOM",
      "react-dom/client": "__Sub.ReactDOMClient",
      "@plasmicapp/host": "__Sub",
      "@plasmicapp/query": "__Sub.PlasmicQuery",
      ...(["antd", "antd5", "antd6", "overseas", "react-ui"].includes(pkg) ? antd6Modules : {}),
      ...(pkg.startsWith("commerce-")
        ? { "@plasmicpkgs/commerce": "__PlasmicCommerceCommon" }
        : {}),
      ...(useSubJSXRuntime
        ? {
            "react/jsx-runtime": "__Sub.jsxRuntime",
            "react/jsx-dev-runtime": "__Sub.jsxDevRuntime",
          }
        : {}),
    }),
    alias({
      // Bundle the public runtime while its React import resolves to __Sub.React.
      // The bare "react" external also covers subpaths unless resolved here.
      "react/compiler-runtime": require.resolve("react/compiler-runtime"),
      ...reactSlickDependencyAliases,
      "react-slick": path.join(
        process.cwd(),
        "node_modules/internal-react-slick/lib/index.js",
      ),
      "@ant-design/react-slick": path.join(
        process.cwd(),
        "node_modules/internal-react-slick/lib/index.js",
      ),
      "@plasmicapp/host/registerComponent": path.join(
        process.cwd(),
        "node_modules/@plasmicapp/host/registerComponent/dist/index.esm.js",
      ),
      "@plasmicapp/host/registerGlobalContext": path.join(
        process.cwd(),
        "node_modules/@plasmicapp/host/registerGlobalContext/dist/index.esm.js",
      ),
      "@plasmicapp/host/registerToken": path.join(
        process.cwd(),
        "node_modules/@plasmicapp/host/registerToken/dist/index.esm.js",
      ),
      "@plasmicapp/host/registerFunction": path.join(
        process.cwd(),
        "node_modules/@plasmicapp/host/registerFunction/dist/index.esm.js",
      ),
      ...(useSubJSXRuntime
        ? {}
        : {
            "react/jsx-runtime": path.join(
              process.cwd(),
              "node_modules/react/jsx-runtime.js",
            ),
            "react/jsx-dev-runtime": path.join(
              process.cwd(),
              "node_modules/react/jsx-dev-runtime.js",
            ),
          }),
    }),
    inlineCssPlugin(),
  ],
  external: [
    "react",
    "react-dom",
    "react-dom/client",
    "@plasmicapp/host",
    ...(["antd", "antd5", "antd6", "overseas", "react-ui"].includes(pkg)
      // The exact root import is provided by externalGlobalPlugin. Marking
      // "antd" external here also excludes every subpath, leaving unmapped
      // locale packs as require() calls in the browser bundle.
      ? Object.keys(antd6Modules).filter((name) => name !== "antd")
      : []),
    ...(pkg.startsWith("commerce-") ? ["@plasmicpkgs/commerce"] : []),
    ...(useSubJSXRuntime ? ["react/jsx-runtime", "react/jsx-dev-runtime"] : []),
  ],
  platform: "browser",
  target: "es2020",
  format: "iife",
  bundle: true,
  sourcemap: true,
  minify: isProd,
  watch: watchMode && {
    onRebuild(error) {
      if (error) {
        console.error("watch build failed:", error);
      } else {
        console.log("watch build succeeded");
      }
    },
  },
}));

// We also use esbuild to build server-side packages, which are used for upgrading
// hostless packages via PublishHostless or for creating new hostless packages
// for Playwright tests. All we need to do is to be able to run the
// registerAll() call to see and update component metadata -- we do not need to
// actually use or render the components! So we can just bundle them enough to
// do so, and don't have to worry about all the plugin package-swapping we have
// to do above for client packages.
const serverConfigs = hostlessPkgNames.map((pkg) => ({
  entryPoints: [`./src/${pkg}.ts`],
  outfile: `./build-server/${pkg}.js`,
  format: "cjs",
  platform: "node",
  target: "node14",
  bundle: true,
  minify: isProd,
}));

function writeAntdIconsDataJson() {
  const catalogPath = path.resolve(
    __dirname,
    "../../plasmicpkgs/antd-icons/src/catalog.json",
  );
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const iconsDir = path.dirname(
    require.resolve("@ant-design/icons/package.json", { paths: [__dirname] }),
  );
  const svgDir = path.dirname(
    require.resolve("@ant-design/icons-svg/package.json", { paths: [iconsDir] }),
  );
  const data = {};
  const checkTwoTone = (node, iconName) => {
    for (const [key, value] of Object.entries(node.attrs || {})) {
      if (typeof value === "string") {
        if (value === "$p" || value === "$s") {
          throw new Error(`Icon ${iconName} collides with placeholder ${value}`);
        }
        if (
          (value.includes("__PLASMIC_P__") && value !== "__PLASMIC_P__") ||
          (value.includes("__PLASMIC_S__") && value !== "__PLASMIC_S__")
        ) {
          throw new Error(
            `Icon ${iconName} has unexpected two-tone attribute ${key}: ${value}`,
          );
        }
      }
    }
    for (const child of node.children || []) {
      checkTwoTone(child, iconName);
    }
  };
  for (const { name, theme } of catalog) {
    const mod = require(path.join(svgDir, "lib/asn", `${name}.js`)).default;
    if (!mod || mod.theme !== theme) {
      throw new Error(`Icon metadata mismatch for ${name}`);
    }
    const rawIcon =
      typeof mod.icon === "function"
        ? mod.icon("__PLASMIC_P__", "__PLASMIC_S__")
        : mod.icon;
    checkTwoTone(rawIcon, name);
    data[name] = [mod.name, mod.theme, rawIcon];
  }
  if (Object.keys(data).length !== catalog.length) {
    throw new Error("antd-icons-data.json count mismatch");
  }
  const outDir = path.join(__dirname, "build");
  fs.mkdirSync(outDir, { recursive: true });
  const json = JSON.stringify(data)
    .replaceAll('"__PLASMIC_P__"', '"$p"')
    .replaceAll('"__PLASMIC_S__"', '"$s"');
  fs.writeFileSync(path.join(outDir, "antd-icons-data.json"), json);
}

function writeMaterialUiIconsDataJson() {
  const Module = require("module");
  const muiDir = path.dirname(
    require.resolve("@mui/icons-material/package.json", {
      paths: [path.resolve(__dirname, "../../plasmicpkgs/material-ui"), __dirname],
    }),
  );
  const files = fs
    .readdirSync(muiDir)
    .filter((f) => f.endsWith(".js") && f !== "index.js")
    .sort();
  const data = {};
  const serialize = (val) => {
    if (Array.isArray(val)) return val.map(serialize);
    return val;
  };
  const mockJsx = (tag, props, key) => {
    const tagName = typeof tag === "symbol" ? "Fragment" : tag;
    if (typeof tagName !== "string") {
      throw new Error(`Unexpected MUI icon tag: ${String(tag)}`);
    }
    const cleanProps = {};
    for (const [k, v] of Object.entries(props || {})) {
      cleanProps[k] = k === "children" ? serialize(v) : v;
    }
    return key !== undefined ? ["$", tagName, cleanProps, key] : ["$", tagName, cleanProps];
  };
  const origLoad = Module._load;
  let captured;
  Module._load = function (req, parent, isMain) {
    if (req === "./utils/createSvgIcon") {
      return {
        __esModule: true,
        default: (el, name) => {
          captured = { el, name };
          return el;
        },
      };
    }
    if (req === "react/jsx-runtime") {
      return { jsx: mockJsx, jsxs: mockJsx, Fragment: "Fragment" };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    for (const f of files) {
      const name = f.slice(0, -3);
      const fullPath = path.join(muiDir, f);
      delete require.cache[fullPath];
      captured = undefined;
      require(fullPath);
      if (!captured || captured.name !== name) {
        throw new Error(`Failed to extract MUI icon ${f}`);
      }
      const el = captured.el;
      if (
        Array.isArray(el) &&
        el[0] === "$" &&
        el[1] === "path" &&
        Object.keys(el[2]).length === 1 &&
        typeof el[2].d === "string" &&
        el.length === 3
      ) {
        data[name] = el[2].d;
      } else {
        data[name] = el;
      }
    }
  } finally {
    Module._load = origLoad;
  }
  const outDir = path.join(__dirname, "build");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "material-ui-icons-data.json"), JSON.stringify(data));
}

module.exports = {
  clientConfigs,
  serverConfigs,
  writeAntdIconsDataJson,
  writeMaterialUiIconsDataJson,
};

if (require.main === module) {
  writeAntdIconsDataJson();
  writeMaterialUiIconsDataJson();
  const configs = [
    ...(isNaN(maybeBuildIndex) ? clientConfigs : [clientConfigs[maybeBuildIndex]]),
    ...serverConfigs,
  ];
  Promise.allSettled(configs.map((config) => esbuild.build(config))).then((results) => {
    if (results.some((result) => result.status === "rejected")) {
      process.exitCode = 1;
    } else if (watchMode) {
      console.log("watching...");
    }
  });
}

