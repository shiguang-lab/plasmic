import { types as t, traverse } from "@babel/core";

const DEFAULT_MAX_JSX_PER_COMPONENT = 250;
const DEFAULT_JSX_CHUNK_LIMIT = 120;
const HOOK_CALL_RE = /^use[A-Z0-9]/;
const SVG_TAG_RE = /^svg$/i;

function isInsideLoc(inner, outer) {
  return (
    !!inner &&
    !!outer &&
    (inner.start.line > outer.start.line ||
      (inner.start.line === outer.start.line &&
        inner.start.column >= outer.start.column)) &&
    (inner.end.line < outer.end.line ||
      (inner.end.line === outer.end.line &&
        inner.end.column <= outer.end.column))
  );
}

function isTypeOnlyIdentifier(path) {
  return !!path.findParent(
    (anc) =>
      anc.isTSType() ||
      anc.isTSTypeAnnotation() ||
      anc.isTSTypeParameterInstantiation(),
  );
}

function getCalleeName(callee) {
  let node = callee;
  while (
    t.isTSAsExpression(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  if (t.isIdentifier(node)) {
    return node.name;
  }
  if (
    t.isMemberExpression(node) &&
    !node.computed &&
    t.isIdentifier(node.property)
  ) {
    return node.property.name;
  }
  return undefined;
}

function hasUnsafeConstruct(
  paths,
  candidates,
  { forbidHooks = false, forbidStateInitializers = false } = {},
) {
  for (const rootPath of paths) {
    if (
      candidates.some((candidate) =>
        isInsideLoc(candidate.loc, rootPath.node.loc),
      )
    ) {
      return true;
    }
  }
  let unsafe = false;
  const visitor = {
    Super() {
      unsafe = true;
    },
    PrivateName() {
      unsafe = true;
    },
    ThisExpression() {
      unsafe = true;
    },
    MetaProperty() {
      unsafe = true;
    },
    Identifier(p) {
      if (unsafe || isTypeOnlyIdentifier(p)) {
        return;
      }
      if (p.node.name === "arguments" && !p.scope.getBinding("arguments")) {
        unsafe = true;
      }
      if (
        forbidStateInitializers &&
        p.node.name === "$stateInitializers" &&
        !paths.some((r) => {
          const b = p.scope.getBinding("$stateInitializers");
          return b && (r === b.path || r.isAncestor(b.path));
        })
      ) {
        unsafe = true;
      }
    },
    "CallExpression|OptionalCallExpression"(p) {
      if (unsafe) {
        return;
      }
      if (
        t.isIdentifier(p.node.callee, { name: "eval" }) &&
        !p.scope.getBinding("eval")
      ) {
        unsafe = true;
        return;
      }
      if (forbidHooks) {
        const name = getCalleeName(p.node.callee);
        if (name && HOOK_CALL_RE.test(name)) {
          unsafe = true;
        }
      }
    },
  };
  for (const rootPath of paths) {
    if (unsafe) {
      break;
    }
    if (t.isCallExpression(rootPath.node) || t.isOptionalCallExpression(rootPath.node)) {
      visitor["CallExpression|OptionalCallExpression"](rootPath);
    }
    if (!unsafe) {
      rootPath.traverse(visitor);
    }
  }
  return unsafe;
}

function collectScopeCaptures(paths) {
  const captures = new Map();
  const isWithinPaths = (bindingPath) =>
    paths.some((r) => r === bindingPath || r.isAncestor(bindingPath));
  const visitId = (p) => {
    if (isTypeOnlyIdentifier(p)) {
      return;
    }
    if (!p.isReferencedIdentifier() && !p.isBindingIdentifier()) {
      return;
    }
    const binding = p.scope.getBinding(p.node.name);
    if (!binding || binding.scope.path.isProgram() || isWithinPaths(binding.path)) {
      return;
    }
    let capture = captures.get(binding);
    if (!capture) {
      capture = {
        name: binding.identifier.name,
        paths: [],
        writable: binding.constantViolations.some((v) => isWithinPaths(v)),
      };
      captures.set(binding, capture);
    }
    if (p.isBindingIdentifier()) {
      capture.writable = true;
    }
    capture.paths.push(p);
  };
  for (const rootPath of paths) {
    if (t.isIdentifier(rootPath.node) || t.isJSXIdentifier(rootPath.node)) {
      visitId(rootPath);
    }
    rootPath.traverse({
      "Identifier|JSXIdentifier": visitId,
    });
  }
  return captures;
}

function outlinePathsToComponent({
  capturePaths,
  anchorPath,
  program,
  buildBody,
  loc,
  extraAttributes = [],
  state,
}) {
  const scope = program.scope.generateUidIdentifier("previewScope");
  const captures = collectScopeCaptures(capturePaths);
  if (state.forbidWritable && [...captures.values()].some((c) => c.writable)) {
    return null;
  }
  const params = [];
  const args = [];
  const accessors = [];
  for (const capture of captures.values()) {
    const read = program.scope.generateUidIdentifier("read");
    const key = t.identifier(capture.name);
    params.push(read);
    args.push(t.arrowFunctionExpression([], t.cloneNode(key)));
    accessors.push(
      t.objectMethod(
        "get",
        key,
        [],
        t.blockStatement([t.returnStatement(t.callExpression(read, []))]),
      ),
    );
    if (capture.writable) {
      const write = program.scope.generateUidIdentifier("write");
      const value = program.scope.generateUidIdentifier("value");
      params.push(write);
      args.push(
        t.arrowFunctionExpression(
          [value],
          t.assignmentExpression("=", t.cloneNode(key), value),
        ),
      );
      accessors.push(
        t.objectMethod(
          "set",
          t.cloneNode(key),
          [value],
          t.blockStatement([
            t.expressionStatement(t.callExpression(write, [value])),
          ]),
        ),
      );
    }
    for (const p of capture.paths) {
      if (p.isJSXIdentifier()) {
        p.replaceWith(
          t.jsxMemberExpression(
            t.jsxIdentifier(scope.name),
            t.jsxIdentifier(capture.name),
          ),
        );
        continue;
      }
      if (p.parentPath.isObjectProperty() && p.parentPath.node.shorthand) {
        p.parentPath.node.shorthand = false;
      }
      const member = t.memberExpression(scope, t.cloneNode(key));
      const unbound =
        ((p.parentPath.isCallExpression() ||
          p.parentPath.isOptionalCallExpression()) &&
          p.key === "callee") ||
        (p.parentPath.isTaggedTemplateExpression() && p.key === "tag");
      p.replaceWith(
        unbound
          ? t.sequenceExpression([t.numericLiteral(0), member])
          : member,
      );
    }
  }
  let name;
  do {
    name = "PlasmicPreviewNode" + ++state.index;
  } while (
    anchorPath.scope.hasBinding(name) ||
    program.scope.hasBinding(name) ||
    program.scope.hasGlobal(name) ||
    program.scope.hasReference(name) ||
    state.usedNames.has(name)
  );
  state.usedNames.add(name);

  const factory = program.scope.generateUidIdentifier("createPreviewScope");
  const body = buildBody();
  t.traverseFast(body, (n) => {
    n.loc ??= loc;
  });
  const component = t.functionDeclaration(
    t.identifier(name),
    [t.objectPattern([t.objectProperty(t.identifier("scope"), scope)])],
    body,
  );
  component.loc = loc;
  const declaration = t.functionDeclaration(
    factory,
    params,
    t.blockStatement([t.returnStatement(t.objectExpression(accessors))]),
  );
  t.traverseFast(declaration, (n) => {
    n.loc ??= loc;
  });
  const jsx = t.jsxElement(
    t.jsxOpeningElement(
      t.jsxIdentifier(name),
      [
        ...extraAttributes,
        t.jsxAttribute(
          t.jsxIdentifier("scope"),
          t.jsxExpressionContainer(t.callExpression(factory, args)),
        ),
      ],
      true,
    ),
    null,
    [],
    true,
  );
  t.traverseFast(jsx, (n) => {
    n.loc ??= loc;
  });
  program.pushContainer("body", [declaration, component]);
  return jsx;
}

/** Existing Preview error boundaries are independent React render owners.
 * Give each one a module-level component, so Compiler analyzes each subtree
 * once instead of analyzing all nested render closures in a giant root.
 * Getter scopes retain deferred lexical reads; component and Hook coverage
 * is collected again after outlining. Component slots are left untouched. */
export function outlinePreviewRenderBoundaries(ast, candidates) {
  const owners = [];
  traverse(ast, {
    CallExpression(p) {
      const c = p.node.callee;
      if (
        t.isMemberExpression(c) &&
        !c.computed &&
        t.isIdentifier(c.property, { name: "renderBoundary" }) &&
        t.isMemberExpression(c.object) &&
        !c.object.computed &&
        t.isIdentifier(c.object.property, { name: "__plasmicLive" }) &&
        t.isIdentifier(
          t.isTSAsExpression(c.object.object)
            ? c.object.object.expression
            : c.object.object,
          { name: "window" },
        ) &&
        !p.scope.getBinding("window")
      ) {
        const arg = p.get("arguments.0");
        if (
          arg.isArrowFunctionExpression() &&
          !arg.node.async &&
          arg.node.params.length === 0 &&
          !t.isBlockStatement(arg.node.body)
        ) {
          owners.push(arg);
        }
      }
    },
  });
  if (!owners.length) {
    return false;
  }
  const state = { index: 0, usedNames: new Set(), forbidWritable: false };
  for (const owner of owners.reverse()) {
    if (hasUnsafeConstruct([owner], candidates)) {
      continue;
    }
    const program = owner.findParent((p) => p.isProgram());
    const jsx = outlinePathsToComponent({
      capturePaths: [owner],
      anchorPath: owner,
      program,
      loc: owner.node.loc,
      state,
      buildBody: () =>
        t.blockStatement([
          t.returnStatement(
            t.jsxFragment(t.jsxOpeningFragment(), t.jsxClosingFragment(), [
              t.jsxExpressionContainer(t.cloneNode(owner.node.body, true)),
            ]),
          ),
        ]),
    });
    if (jsx) {
      owner.get("body").replaceWith(jsx);
    }
  }
  if (!state.index) {
    return false;
  }
  // Bindings remain valid while callbacks are moved inside-out. Rebuilding
  // the entire module's scope for each boundary makes this pass quadratic.
  traverse(ast, {
    Program(p) {
      p.scope.crawl();
      p.stop();
    },
  });
  return true;
}

export function countJsxElements(node) {
  let count = 0;
  t.traverseFast(node, (child) => {
    if (t.isJSXElement(child)) {
      count++;
    }
  });
  return count;
}

function isHtmlTagName(nameNode) {
  return (
    t.isJSXIdentifier(nameNode) &&
    /^[a-z]/.test(nameNode.name) &&
    !SVG_TAG_RE.test(nameNode.name)
  );
}

function isIntrinsicOrSvgTagName(nameNode) {
  return t.isJSXIdentifier(nameNode) && /^[a-z]/.test(nameNode.name);
}

function hasAttribute(elNode, attrName) {
  return elNode.openingElement.attributes.some(
    (attr) =>
      t.isJSXAttribute(attr) &&
      t.isJSXIdentifier(attr.name, { name: attrName }),
  );
}

function hasSpreadAttribute(elNode) {
  return elNode.openingElement.attributes.some((attr) =>
    t.isJSXSpreadAttribute(attr),
  );
}

function isInsideSvg(path) {
  for (let cur = path.parentPath; cur; cur = cur.parentPath) {
    if (
      cur.isJSXElement() &&
      t.isJSXIdentifier(cur.node.openingElement.name) &&
      SVG_TAG_RE.test(cur.node.openingElement.name.name)
    ) {
      return true;
    }
    if (cur.isFunction()) {
      return false;
    }
  }
  return false;
}

function isInsideComponentSlot(path) {
  for (let cur = path.parentPath; cur; cur = cur.parentPath) {
    if (cur.isJSXElement()) {
      return !isIntrinsicOrSvgTagName(cur.node.openingElement.name);
    }
    if (
      cur.isJSXAttribute() ||
      cur.isFunction() ||
      cur.isStatement() ||
      cur.isProgram()
    ) {
      return false;
    }
  }
  return false;
}

function isFunctionRootElement(elPath, fnPath) {
  let cur = elPath.parentPath;
  while (cur && cur !== fnPath) {
    if (cur.isJSXFragment()) {
      cur = cur.parentPath;
      continue;
    }
    if (cur.isReturnStatement() && cur.getFunctionParent() === fnPath) {
      return true;
    }
    if (cur === fnPath && fnPath.isArrowFunctionExpression()) {
      return true;
    }
    return false;
  }
  return false;
}

function countJsxWithWeights(node, weights) {
  if (t.isJSXElement(node) && weights.has(node)) {
    return weights.get(node);
  }
  let count = t.isJSXElement(node) ? 1 : 0;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child) {
          count += countJsxWithWeights(child, weights);
        }
      }
    } else if (value) {
      count += countJsxWithWeights(value, weights);
    }
  }
  return count;
}

/** Outline large JSX subtrees and wide sibling lists inside oversized React
 * components so Babel + React Compiler stay well below call-stack limits. */
export function outlineLargePreviewTrees(
  ast,
  candidates,
  {
    threshold = DEFAULT_MAX_JSX_PER_COMPONENT,
    chunkLimit = DEFAULT_JSX_CHUNK_LIMIT,
  } = {},
) {
  const usedNames = new Set();
  const state = { index: 0, usedNames, forbidWritable: true };
  traverse(ast, {
    Identifier(p) {
      if (p.node.name.startsWith("PlasmicPreviewNode")) {
        usedNames.add(p.node.name);
      }
    },
  });

  const oversizedFns = [];
  traverse(ast, {
    Function(p) {
      if (
        p.parentPath?.isProgram() ||
        candidates.some(
          (c) =>
            c.loc &&
            p.node.loc &&
            c.loc.start.line === p.node.loc.start.line &&
            c.loc.start.column === p.node.loc.start.column,
        )
      ) {
        if (countJsxElements(p.node) > threshold) {
          oversizedFns.push(p);
        }
      }
    },
  });

  if (!oversizedFns.length) {
    return false;
  }

  for (const fnPath of oversizedFns.reverse()) {
    const program = fnPath.findParent((p) => p.isProgram());
    const weights = new WeakMap();
    const childSafetyOpts = {
      forbidHooks: true,
      forbidStateInitializers: true,
    };

    const chunkContainerChildren = (elPath) => {
      const childPaths = elPath.get("children");
      if (childPaths.length < 2) {
        return;
      }
      const isChunkable = (cp) => {
        if (cp.isJSXText()) {
          return true;
        }
        if (cp.isJSXElement()) {
          return (
            !hasAttribute(cp.node, "data-plasmic-root") &&
            !hasAttribute(cp.node, "key") &&
            !hasSpreadAttribute(cp.node) &&
            !hasUnsafeConstruct([cp], candidates, childSafetyOpts)
          );
        }
        if (cp.isJSXExpressionContainer()) {
          return (
            !t.isJSXEmptyExpression(cp.node.expression) &&
            !hasUnsafeConstruct([cp], candidates, childSafetyOpts)
          );
        }
        return false;
      };

      const replacements = [];
      let run = [];
      let runWeight = 0;
      let runNonText = 0;
      const flushRun = (force) => {
        if (
          runNonText >= 2 &&
          (runWeight >= chunkLimit || (force && runWeight >= Math.ceil(chunkLimit / 2)))
        ) {
          replacements.push({ slice: run });
        }
        run = [];
        runWeight = 0;
        runNonText = 0;
      };

      for (const cp of childPaths) {
        if (!isChunkable(cp)) {
          flushRun(false);
          continue;
        }
        const w = cp.isJSXText() ? 0 : countJsxWithWeights(cp.node, weights);
        if (runNonText >= 2 && runWeight + w > chunkLimit && runWeight >= Math.ceil(chunkLimit / 2)) {
          flushRun(true);
        }
        run.push(cp);
        runWeight += w;
        if (!cp.isJSXText()) {
          runNonText++;
        }
        if (runWeight >= chunkLimit && runNonText >= 2) {
          flushRun(true);
        }
      }
      flushRun(true);

      for (const { slice } of replacements.reverse()) {
        const firstNonText = slice.find((cp) => !cp.isJSXText()) ?? slice[0];
        const loc = firstNonText.node.loc ?? elPath.node.loc;
        const capturePaths = slice.filter((cp) => !cp.isJSXText());
        const jsx = outlinePathsToComponent({
          capturePaths,
          anchorPath: elPath,
          program,
          loc,
          state,
          buildBody: () =>
            t.blockStatement([
              t.returnStatement(
                t.jsxFragment(
                  t.jsxOpeningFragment(),
                  t.jsxClosingFragment(),
                  slice.map((cp) => t.cloneNode(cp.node, true)),
                ),
              ),
            ]),
        });
        if (jsx) {
          weights.set(jsx, 1);
          slice[0].replaceWith(jsx);
          for (let i = 1; i < slice.length; i++) {
            slice[i].remove();
          }
        }
      }
    };

    fnPath.traverse({
      JSXElement: {
        exit(elPath) {
          if (isInsideSvg(elPath)) {
            return;
          }
          let total = countJsxWithWeights(elPath.node, weights);
          if (
            total > chunkLimit &&
            isHtmlTagName(elPath.node.openingElement.name)
          ) {
            chunkContainerChildren(elPath);
            total = countJsxWithWeights(elPath.node, weights);
          }
          if (
            total >= chunkLimit &&
            isIntrinsicOrSvgTagName(elPath.node.openingElement.name) &&
            !isFunctionRootElement(elPath, fnPath) &&
            !isInsideComponentSlot(elPath) &&
            !hasAttribute(elPath.node, "data-plasmic-root") &&
            !hasSpreadAttribute(elPath.node) &&
            !hasUnsafeConstruct([elPath], candidates, childSafetyOpts)
          ) {
            const attrs = elPath.node.openingElement.attributes;
            const keyIndex = attrs.findIndex(
              (attr) =>
                t.isJSXAttribute(attr) &&
                t.isJSXIdentifier(attr.name, { name: "key" }),
            );
            const [liftedKey] =
              keyIndex >= 0 ? attrs.splice(keyIndex, 1) : [];
            const jsx = outlinePathsToComponent({
              capturePaths: [elPath],
              anchorPath: elPath,
              program,
              loc: elPath.node.loc,
              extraAttributes: liftedKey ? [liftedKey] : [],
              state,
              buildBody: () =>
                t.blockStatement([
                  t.returnStatement(t.cloneNode(elPath.node, true)),
                ]),
            });
            if (jsx) {
              weights.set(jsx, 1);
              elPath.replaceWith(jsx);
              return;
            }
            if (liftedKey) {
              attrs.splice(keyIndex, 0, liftedKey);
            }
          }
          weights.set(elPath.node, total);
        },
      },
    });
  }

  if (!state.index) {
    return false;
  }
  traverse(ast, {
    Program(p) {
      p.scope.crawl();
      p.stop();
    },
  });
  return true;
}
