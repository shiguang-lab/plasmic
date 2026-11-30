const { studioFixture } = require("./fixtures/studio.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  return name === "electron"
    ? { app: { getPath: () => require("node:os").tmpdir() }, ipcMain: { on() {}, removeListener() {} } }
    : originalLoad.call(this, name, ...args);
};
const { DesktopController } = require("../src/controller.cjs");
Module._load = originalLoad;
const { currentContext } = require("../src/tool-context.cjs");
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
test("queued and parallel calls retain their caller through async work and IPC", async (t) => {
  const sent = [], first = deferred(), entered = deferred();
  const webContents = { mainFrame: {}, send: (_channel, request) => {
    sent.push(request);
    controller.receive({ sender: webContents, senderFrame: webContents.mainFrame }, request.id, { success: true, output: "{}" });
  } };
  const controller = new DesktopController(() => studioFixture({ isDestroyed: () => false, webContents }), {});
  t.after(() => controller.close());
  controller.checkContext = async () => {};
  controller.execute = async (_method, input) => {
    if (input.pause) { entered.resolve(); await first.promise; }
    await Promise.resolve();
    return controller.invoke("read", input);
  };
  const codex = { id: "codex-session", name: "Codex" }, chatgpt = { id: "chatgpt-session", name: "ChatGPT" };
  const a = controller.dispatch("execute", { pause: true }, codex);
  await entered.promise;
  const b = controller.dispatch("execute_batch", {}, chatgpt);
  await controller.dispatch("get_app_state", {}, chatgpt);
  assert.deepEqual([...controller.operations.values()].map((op) => op.caller), [codex, chatgpt]);
  first.resolve(); await Promise.all([a, b]);
  await controller.invoke("metadata");
  assert.deepEqual(sent.map((request) => request.caller), [chatgpt, codex, chatgpt, undefined]);
});
test("update preparation drains parallel and queued MCP calls, rejects new calls, then saves", async (t) => {
  const win = {isDestroyed:()=>false,webContents:{getURL:()=>"https://studio.example/projects/p"}};
  const controller = new DesktopController(() => studioFixture(win),{studioOrigin:"https://studio.example"});
  t.after(()=>controller.close());
  controller.state = async()=>({ready:true,projectId:"p",editorContext:{mode:"edit",canEdit:true}});
  const first=deferred(), second=deferred(), order=[];
  controller.execute = async method => {await (method==="list_projects"?first:second).promise; order.push(method);};
  controller.editor = async name=>{order.push(name);return {canEdit:true}};
  const resource=controller.dispatch("list_projects",{}), read=controller.dispatch("execute",{name:"read",input:{}});
  const preparing=controller.prepareUpdate();
  await assert.rejects(controller.dispatch("get_app_state",{}),/restarting to install/);
  first.resolve();await resource;
  assert.deepEqual(order,["list_projects"],"do not save while another tool is running");
  second.resolve();await read;await preparing;
  assert.deepEqual(order,["list_projects","execute","identify","save"]);
  assert.equal(controller.updating,true);
});
test("updates close Preview before saving and a failed save releases the MCP gate", async (t) => {
  const controller=new DesktopController(() => studioFixture(null),{studioOrigin:"https://studio.example"});
  t.after(()=>controller.close());
  let mode="preview";const order=[];
  controller.state=async()=>({ready:true,projectId:"p",editorContext:{mode}});
  controller.execute=async(method,input)=>{assert.equal(method,"preview");assert.equal(input.action,"close");mode="edit";order.push("close preview")};
  controller.editor=async name=>{order.push(name);if(name==="save")throw new Error("Save failed");return {canEdit:true}};
  await assert.rejects(controller.prepareUpdate(),/Save failed/);
  assert.deepEqual(order,["close preview","identify","save"]);
  assert.equal(controller.updating,false);
  controller.execute=async()=>({accepted:true});
  assert.deepEqual(await controller.dispatch("get_build_info",{}),{accepted:true});
});
test("the dispatcher intercepts quiet calls as well as queued tools, but internal state polling stays passive", async (t) => {
  const controller = new DesktopController(() => studioFixture(null), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  const gate = deferred(), started = deferred();
  controller.state = async () => ({ready:false});
  await controller.state();
  assert.equal(controller.activity.keepExpanded(), false);
  controller.execute = async () => { started.resolve(); return gate.promise; };
  let notifications = 0;
  controller.activity.subscribe(() => notifications++);
  const call = controller.dispatch("get_app_state", {});
  await started.promise;
  assert.equal(controller.activity.operations.size, 1);
  assert.equal(controller.activity.keepExpanded(), true);
  gate.resolve({ready:false}); await call;
  assert.equal(controller.activity.operations.size, 0);
  assert.equal(controller.activity.keepExpanded(), true);
  const until = controller.activity.idleUntil;
  await controller.state();
  assert.equal(controller.activity.idleUntil, until);
  assert.ok(notifications >= 2, "call arrival and completion both notify the island");
  controller.execute = async () => {throw new Error("failed metadata")};
  await assert.rejects(controller.dispatch("get_build_info", {}), /failed metadata/);
  assert.equal(controller.activity.operations.size, 0, "failures release the active call");
});
test("task reports update during a long-running MCP operation and reject unrelated page contexts", { timeout: 2000 }, async (t) => {
  const win = { isDestroyed: () => false, webContents: { getURL: () => "https://studio.example/projects/p" } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  let url = "https://studio.example/projects/p";
  controller.state = async () => ({ ready: true, projectId: "p", url, editorContext: { mode: "edit", canEdit: true, sessionId: "s" } });
  const started = deferred(), release = deferred();
  controller.execute = async () => { started.resolve(); return release.promise; };
  const operation = controller.dispatch("execute", { name: "read", input: {} });
  await started.promise;
  const task = { taskId: "t", projectId: "p", sequence: 0, title: "读取设计", stage: "读取组件", status: "running" };
  try {
    assert.deepEqual(await controller.dispatch("report_task", task), { accepted: true });
    assert.equal(controller.activity.snapshot("p", "s").task.stage, "读取组件");
    assert.equal(controller.activity.snapshot("p", "s").operation.phase, "running");
    await assert.rejects(controller.dispatch("report_task", { ...task, projectId: "other" }), /not open/);
    url = "https://studio.example/projects/p/docs";
    await assert.rejects(controller.dispatch("report_task", { ...task, sequence: 1 }), /not open/);
  } finally { release.resolve({}); await operation; }
});
test("reference tools reject Studio Preview and keep external CDP read-only", async (t) => {
  const win = { isDestroyed: () => false, webContents: { getURL: () => "https://studio.example/projects/p" } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  const calls = [];
  controller.state = async () => ({ ready: true, projectId: "p", editorContext: { mode: "edit", canEdit: true } });
  controller.browser = { state: { url: "https://example.org" }, dispose() {}, command: async (input) => { calls.push(input); return { performed: input.action }; } };
  await assert.rejects(controller.dispatch("reference_browser", { action: "load_page", url: "https://studio.example/projects/p/preview#/page#live=true" }), /authenticated preview/);
  await assert.rejects(controller.dispatch("reference_browser", { action: "load_page", url: "https://studio.example/projects/p" }), /external to Studio/);
  controller.browser.state.url = "https://studio.example/projects/p/preview#/page";
  await assert.rejects(controller.dispatch("import_reference", { action: "editable" }), /authenticated preview/);
  controller.browser.state.url = "https://example.org";
  await assert.rejects(controller.dispatch("reference_browser", { action: "cdp", method: "Input.dispatchMouseEvent", params: {} }), /read-only/);
  await controller.dispatch("reference_browser", { action: "cdp", method: "Runtime.evaluate", params: { expression: "document.title", throwOnSideEffect: false, awaitPromise: true } });
  assert.equal(calls[0].params.throwOnSideEffect, true); assert.equal(calls[0].params.awaitPromise, false);
  await controller.dispatch("import_reference", { action: "editable", target: "selection" });
  assert.equal(calls[1].action, "import_to_canvas");
});
test("reference tools reject source-free opens and unloaded sources before showing any panel", async (t) => {
  const win = { isDestroyed: () => false, webContents: { getURL: () => "https://studio.example/projects/p" } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  const calls = [];
  controller.state = async () => ({ ready: true, projectId: "p", editorContext: { mode: "edit", canEdit: true } });
  controller.browser = { state: { url: "" }, dispose() {}, command: async (input) => { calls.push(input); return {}; } };
  for (const input of [{ action: "open" }, { action: "load_page" }, { action: "get_state" }, { action: "capture" }, { action: "load_page", url: "file:///tmp/reference.html" }]) {
    await assert.rejects(controller.dispatch("reference_browser", input), /explicit external|HTTP\(S\)/);
  }
  assert.deepEqual(calls, []);
  await controller.dispatch("reference_browser", { action: "load_page", url: "https://example.org/reference" });
  assert.deepEqual(calls, [{ action: "load_page", url: "https://example.org/reference" }]);
});
test("reference UI, capture and imports require an editable project in edit mode", async (t) => {
  let url = "https://studio.example/projects/p/preview#/page";
  let state = { ready: true, projectId: "p", editorContext: { mode: "edit", canEdit: true } };
  const win = { isDestroyed: () => false, webContents: { getURL: () => url } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  const calls = [];
  controller.state = async () => state;
  controller.browser = { state: { url: "https://example.org" }, dispose() {}, command: async (input) => { calls.push(input); return {}; } };
  const editable = state;
  const contexts = [
    [url, editable],
    ["https://studio.example/d/0123456789#/page", editable],
    ["https://studio.example/workspaces/w", editable],
    ["https://studio.example/desktop/unified-login", editable],
    ["https://studio.example/projects/p/docs", editable],
    ["https://external.example/projects/p", editable],
    ["https://studio.example/projects/p", { ...editable, editorContext: { mode: "preview", canEdit: true } }],
    ["https://studio.example/projects/p", { ...editable, editorContext: { mode: "edit", canEdit: false } }],
    ["https://studio.example/projects/p", { ...editable, ready: false }],
    ["https://studio.example/projects/p", { ...editable, projectId: "other" }],
    ["https://studio.example/projects/p", { ...editable, editorContext: null }],
  ];
  for ([url, state] of contexts) {
    for (const [method, input] of [
      ["reference_browser", { action: "load_page", url: "https://example.org" }],
      ["reference_browser", { action: "get_state" }],
      ["reference_browser", { action: "capture" }],
      ["import_reference", { action: "editable" }],
      ["capture_browser", { url: "https://example.org" }],
      ["browser", { action: "open" }],
    ]) await assert.rejects(controller.dispatch(method, input), (error) => error.context.code === "CONTEXT_MISMATCH" && error.context.operationExecuted === false);
  }
  assert.deepEqual(calls, []);
  await controller.dispatch("reference_browser", { action: "close" });
  assert.deepEqual(calls, [{ action: "close" }]);
  url = "https://studio.example/projects/p/-/Chinese-arena";
  state = editable;
  await controller.dispatch("reference_browser", { action: "load_page", url: "https://example.org" });
  assert.equal(calls.at(-1).action, "load_page");
});
test("failed Preview reports the supported recovery instead of suggesting a reference browser", async (t) => {
  const win = { isDestroyed: () => false };
  const controller = new DesktopController(() => studioFixture(win), {});
  t.after(() => controller.close());
  controller.state = async () => ({ ready: true, projectId: "p", editorContext: { mode: "edit" } });
  controller.ready = async () => {};
  controller.editor = async (name) => {
    if (name === "getEditorContext") return { mode: "edit" };
    throw new Error("Native Preview did not open");
  };
  await assert.rejects(controller.dispatch("preview", { action: "open", componentUuid: "page" }), (error) => {
    assert.equal(error.message, "Native Preview did not open");
    assert.equal(error.context.runtimeAvailable, null);
    assert.equal(error.context.operationExecuted, null);
    assert.equal(error.context.preview.phase, "transition");
    assert.deepEqual(error.context.recovery, [{ tool: "preview", arguments: { action: "state" } }]);
    assert.match(error.cause.stack, /controller.editor/);
    return true;
  });
});
test("native execute aliases retain the Preview and batch context entry points", async (t) => {
  const controller = new DesktopController(() => studioFixture({ isDestroyed: () => false }), {});
  t.after(() => controller.close());
  let calls = 0;
  controller.editor = async () => { calls++; };
  for (const name of ["preview", "executeBatch"]) {
    await assert.rejects(controller.dispatch("execute", { name, input: {} }), /top-level preview/);
    await assert.rejects(controller.dispatch("execute_batch", { operations: [{ name, input: {} }] }), /top-level preview/);
  }
  assert.equal(calls, 0);
});

test("Preview tolerates completion of an existing autosave but rejects design or session changes", async (t) => {
  for (const [change, allowed] of [[{ revision: 2 }, true], [{ changeCounter: 2 }, false], [{ sessionId: "other" }, false], [{ projectId: "other" }, false]]) {
    const win = { isDestroyed: () => false, webContents: { getURL: () => "https://studio.example/projects/p" } };
    const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
    t.after(() => controller.close());
    const before = { projectId: "p", branchId: null, sessionId: "session", revision: 1, changeCounter: 1, mode: "edit" };
    let reads = 0;
    controller.state = async () => ({ ready: true, projectId: "p", editorContext: before });
    controller.editor = async (name) => name === "getEditorContext"
      ? reads++ === 0 ? before : { ...before, ...change }
      : { mode: "edit" };
    if (allowed) {
      assert.equal((await controller.dispatch("preview", { action: "close" })).context.revision, 2);
    } else {
      await assert.rejects(controller.dispatch("preview", { action: "close" }), /changed the saved design\/session/);
    }
  }
});

test("project and dashboard navigation retain save, access and target checks", async (t) => {
  let projectId = "first", url = "https://studio.example/projects/first", canEdit = true;
  const calls = [];
  const controller = new DesktopController(() => studioFixture({ isDestroyed: () => false,
    webContents: { getURL: () => url },
    loadURL: async (target) => { calls.push(["loadURL", target]); url = target; projectId = new URL(target).pathname.match(/^\/projects\/([^/]+)/)?.[1]; },
  }), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  controller.state = async () => ({ ready: !!projectId, projectId, url,
    editorContext: { projectId, sessionId: "session", mode: "edit", canEdit } });
  controller.ready = async () => {};
  controller.editor = async (name) => {
    calls.push([name]);
    return name === "identify" ? { projectId, canEdit } : { saved: true };
  };
  controller.requestStudio = async () => ({});
  await controller.dispatch("open_design", { projectId: "second" });
  assert.deepEqual(calls.map(([name]) => name), ["identify", "save", "loadURL", "identify"]);
  await controller.dispatch("execute", { name: "changeElement", input: { componentUuid: "page", elementUuid: "node", name: "Content" } });
  assert.equal(calls.at(-1)[0], "changeElement");
  canEdit = false;
  const before = calls.length;
  await assert.rejects(controller.dispatch("execute", { name: "changeElement", input: { componentUuid: "page" } }),
    (error) => error.context.required.canEdit === true && error.context.operationExecuted === false);
  assert.equal(calls.length, before);
  await controller.dispatch("open_workspace", { workspaceId: "workspace" });
  assert.equal(url, "https://studio.example/workspaces/workspace");
  assert.equal(calls.slice(before).some(([name]) => name === "save"), false);
  controller.requestStudio = async () => { throw new Error("Access denied"); };
  await assert.rejects(controller.dispatch("open_workspace", { workspaceId: "forbidden" }), /Access denied/);
  assert.equal(url, "https://studio.example/workspaces/workspace");
  await assert.rejects(controller.dispatch("open_design", { projectId: "invalid/project" }), /Invalid projectId/);
});

test("list_templates returns published templates with metadata and filters without saving or navigating", async (t) => {
  const calls = [];
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => "https://studio.example/projects/current" },
  }), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  controller.state = async () => { throw new Error("list_templates must not read or save the editor"); };
  controller.requestStudio = async (path) => {
    calls.push(path);
    return {
      templates: [
        {
          id: "pDf4kvKBxRRLAHnjbGRwGu",
          metadata: { name: "海外 O 端", description: "Overseas admin pages", kind: "page", device: "desktop", category: "Admin", thumbnailUrl: "https://example.com/1.png" },
          published: { version: "3", publishedAt: "2026-11-20T00:00:00Z", previewUrl: "https://example.com/preview", libraries: ["@shiguang-lab/plasmic-overseas", "@shiguang-lab/plasmic-antd6"] },
        },
        {
          id: "muiTemplate",
          metadata: { name: "Mobile Feed", description: "Material UI mobile card list", kind: "page", device: "mobile", category: "Consumer", thumbnailUrl: "" },
          published: { version: "1", publishedAt: "2026-11-21T00:00:00Z", previewUrl: "", libraries: ["@shiguang-lab/plasmic-material-ui"] },
        },
        {
          id: "draftTemplate",
          metadata: { name: "Unpublished Draft", description: "Should be excluded", kind: "page", device: "desktop", category: "Admin", thumbnailUrl: "" },
          published: null,
        },
      ],
    };
  };
  const all = await controller.dispatch("list_templates", {});
  assert.deepEqual(all, {
    templates: [
      {
        templateId: "pDf4kvKBxRRLAHnjbGRwGu",
        name: "海外 O 端",
        description: "Overseas admin pages",
        kind: "page",
        device: "desktop",
        category: "Admin",
        version: "3",
        publishedAt: "2026-11-20T00:00:00Z",
        libraries: ["@shiguang-lab/plasmic-overseas", "@shiguang-lab/plasmic-antd6"],
      },
      {
        templateId: "muiTemplate",
        name: "Mobile Feed",
        description: "Material UI mobile card list",
        kind: "page",
        device: "mobile",
        category: "Consumer",
        version: "1",
        publishedAt: "2026-11-21T00:00:00Z",
        libraries: ["@shiguang-lab/plasmic-material-ui"],
      },
    ],
  });
  assert.deepEqual(
    (await controller.dispatch("list_templates", { query: "material-ui", device: "mobile", kind: "page", category: "consumer" })).templates.map((t) => t.templateId),
    ["muiTemplate"],
  );
  assert.deepEqual(calls, ["/api/v1/template-center", "/api/v1/template-center"]);
});

test("template write gate blocks createComponent and insertHtml before list_templates and enforces Overseas template inspection", async (t) => {
  const origin = "https://studio.example";
  const overseasId = "pDf4kvKBxRRLAHnjbGRwGu";
  let currentProject = "biz";
  let url = origin + "/projects/" + currentProject;
  const editorCalls = [];
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => url, send: () => {} },
    loadURL: async (target) => {
      url = target;
      const match = new URL(target).pathname.match(/^\/projects\/([^/]+)/);
      if (match) currentProject = match[1];
    },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  controller.state = async () => ({
    ready: true,
    projectId: currentProject,
    url,
    editorContext: {
      projectId: currentProject,
      mode: "edit",
      canEdit: currentProject !== overseasId,
      ...(currentProject === overseasId ? { publishedTemplateVersion: "5" } : {}),
    },
  });
  controller.ready = async () => ({
    editorContext: {
      projectId: currentProject,
      projectName: "海外 O 端",
      ...(currentProject === overseasId ? { publishedTemplateVersion: "5", canEdit: false } : { canEdit: true }),
    },
  });
  controller.requestStudio = async (path) => {
    assert.equal(path, "/api/v1/template-center");
    return {
      templates: [{
        id: overseasId,
        metadata: { name: "海外 O 端", description: "Admin", kind: "page", device: "desktop", category: "Admin" },
        published: { version: "5", publishedAt: "2026-11-20T00:00:00Z", libraries: ["@shiguang-lab/plasmic-overseas"] },
      }],
    };
  };
  controller.editor = async (name, input) => {
    editorCalls.push({ name, input });
    if (name === "identify") return { projectId: currentProject, projectName: "Biz", canEdit: currentProject !== overseasId };
    if (name === "read") {
      return { results: [{ id: "biz", importedProjects: [{ __type: "ImportedProject", id: "overseas-lib", name: "Overseas", version: "1.0.0" }] }] };
    }
    return { ok: true };
  };

  const callerA = { id: "caller-a", name: "Agent A" };
  const callerB = { id: "caller-b", name: "Agent B" };
  // Unchecked session cannot create components/pages or insert markup.
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "Orders", type: "page" } }, callerA),
    (err) => err.context?.code === "TEMPLATE_CHECK_REQUIRED" && err.context?.operationExecuted === false && err.context?.recovery?.[0]?.tool === "search_templates",
  );
  await assert.rejects(
    controller.dispatch("execute_batch", { operations: [{ name: "insertHtml", input: { componentUuid: "p", html: "<div/>" } }], reviewContext: { purpose: "Add box" } }, callerA),
    (err) => err.context?.code === "TEMPLATE_CHECK_REQUIRED" && err.context?.operationExecuted === false,
  );
  // Non-creation edits such as changeElement or save remain allowed without template discovery.
  await controller.dispatch("execute", { name: "changeElement", input: { componentUuid: "p", elementUuid: "e" } }, callerA);
  await controller.dispatch("execute", { name: "save" }, callerA);

  // Caller A lists templates and reads the Overseas project.
  await controller.dispatch("list_templates", {}, callerA);
  // Another caller (Caller B) stays isolated and still blocked until it checks Template Center.
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "Orders", type: "page" } }, callerB),
    (err) => err.context?.code === "TEMPLATE_CHECK_REQUIRED",
  );

  // Non-Overseas component/html passes after list_templates alone.
  await controller.dispatch("execute", { name: "insertHtml", input: { componentUuid: "p", html: "<div/>" } }, callerA);
  // Reading an Overseas project or inserting plasmic-overseas-* requires opening the Overseas template first.
  await controller.dispatch("execute", { name: "read", input: { collection: "importedProjects" } }, callerA);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "Orders", type: "page" } }, callerA),
    (err) => err.context?.code === "OVERSEAS_TEMPLATE_REQUIRED" && err.context?.recovery?.[0]?.arguments?.templateId === overseasId,
  );
  // Omitting type defaults to creating a page in Studio and must still require opening the Overseas template.
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "OrdersDefaultType" } }, callerA),
    (err) => err.context?.code === "OVERSEAS_TEMPLATE_REQUIRED" && err.context?.recovery?.[0]?.arguments?.templateId === overseasId,
  );
  await assert.rejects(
    controller.dispatch("execute", { name: "insertHtml", input: { componentUuid: "p", html: '<plasmic-component data-plasmic-component="plasmic-overseas-app-shell"></plasmic-component>' } }, callerA),
    (err) => err.context?.code === "OVERSEAS_TEMPLATE_REQUIRED",
  );

  // Opening the Overseas template and returning to the business project unblocks Overseas authoring.
  await controller.dispatch("open_template", { templateId: overseasId }, callerA);
  await controller.dispatch("open_design", { projectId: "biz" }, callerA);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "Orders", type: "page" } }, callerA);
  await controller.dispatch("execute_batch", { operations: [{ name: "insertHtml", input: { componentUuid: "p", html: '<plasmic-component data-plasmic-component="plasmic-overseas-app-shell"></plasmic-component>' } }], reviewContext: { purpose: "Add shell" } }, callerA);
  assert.ok(editorCalls.some((call) => call.name === "createComponent"));
  assert.ok(editorCalls.some((call) => call.name === "executeBatch"));

  // Disconnecting clears Caller A's gate state.
  controller.clearCallerActivity(callerA.id);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "Other", type: "page" } }, callerA),
    (err) => err.context?.code === "TEMPLATE_CHECK_REQUIRED",
  );
});

test("open_template records all published templates so opening another template enforces Overseas check", async (t) => {
  const origin = "https://studio.example";
  const overseasId = "pDf4kvKBxRRLAHnjbGRwGu";
  const otherTemplateId = "otherTemplate1";
  let currentProject = "biz";
  let url = origin + "/projects/" + currentProject;
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => url, send: () => {} },
    loadURL: async (target) => {
      url = target;
      const match = new URL(target).pathname.match(/^\/projects\/([^/]+)/);
      if (match) currentProject = match[1];
    },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  controller.state = async () => ({
    ready: true,
    projectId: currentProject,
    url,
    editorContext: {
      projectId: currentProject,
      mode: "edit",
      canEdit: currentProject === "biz",
      ...(currentProject !== "biz" ? { publishedTemplateVersion: "2" } : {}),
    },
  });
  controller.ready = async () => ({
    editorContext: {
      projectId: currentProject,
      projectName: currentProject === overseasId ? "海外 O 端" : "Other",
      ...(currentProject !== "biz" ? { publishedTemplateVersion: "2", canEdit: false } : { canEdit: true }),
    },
  });
  controller.requestStudio = async () => ({
    templates: [
      { id: otherTemplateId, published: { version: "2" } },
      { id: overseasId, published: { version: "5" } },
    ],
  });
  controller.editor = async (name) => {
    if (name === "identify") return { projectId: currentProject, projectName: "Biz", canEdit: currentProject === "biz" };
    if (name === "read") {
      return { results: [{ id: "biz", importedProjects: [{ __type: "ImportedProject", id: "overseas-lib", name: "Overseas", version: "1.0.0" }] }] };
    }
    return { ok: true };
  };

  const caller = { id: "caller-open-other" };
  await controller.dispatch("open_template", { templateId: otherTemplateId }, caller);
  await controller.dispatch("open_design", { projectId: "biz" }, caller);
  await controller.dispatch("execute", { name: "read", input: { collection: "importedProjects" } }, caller);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "Orders", type: "page" } }, caller),
    (err) => err.context?.code === "OVERSEAS_TEMPLATE_REQUIRED" && err.context?.recovery?.[0]?.arguments?.templateId === overseasId,
  );
});

test("open_template loads the published canvas even from its own draft", async (t) => {
  const templateId = "template";
  const origin = "https://studio.example";
  let url = origin + "/projects/" + templateId;
  const loads = [];
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false, webContents: { getURL: () => url },
    loadURL: async (target) => { url = target; loads.push(target); },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  controller.state = async () => ({ ready: true, projectId: templateId, url });
  controller.requestStudio = async (path) => {
    assert.equal(path, "/api/v1/template-center");
    return { templates: [{ id: templateId, published: { version: "1" } }] };
  };
  let saves = 0;
  controller.editor = async (name) => {
    if (name === "identify") return { canEdit: true };
    assert.equal(name, "save"); saves++;
  };
  const context = { projectId: templateId, projectName: "海外 O 端", publishedTemplateVersion: "2", canEdit: false };
  controller.ready = async () => ({ editorContext: context });
  await assert.rejects(controller.dispatch("open_template", { templateId: "unpublished" }), /No published template/);
  await assert.rejects(controller.dispatch("open_template", { templateId: "../project" }), /Invalid templateId/);
  assert.equal(saves, 0);
  assert.deepEqual(await controller.dispatch("open_template", { templateId }),
    { opened: true, templateId, name: "海外 O 端", version: "2" });
  assert.deepEqual(loads, [origin + "/projects/template?publishedTemplate=true"]);
  assert.equal(saves, 1);
  context.canEdit = true;
  assert.rejects(controller.dispatch("open_template", { templateId }), /read-only template/);
});

test("search_templates and read_template enforce mobile & match-inspection gates without saving or navigating", async (t) => {
  const origin = "https://studio.example";
  const mobileTemplateId = "mobileLoanTpl1";
  const overseasId = "pDf4kvKBxRRLAHnjbGRwGu";
  const editorCalls = [];
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => origin + "/projects/mobileBiz", send: () => {} },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  let stateCalls = 0;
  controller.state = async () => {
    stateCalls++;
    return {
      ready: true,
      projectId: "mobileBiz",
      url: origin + "/projects/mobileBiz",
      editorContext: { projectId: "mobileBiz", mode: "edit", canEdit: true },
    };
  };
  controller.requestStudio = async (path, body, _opts, method) => {
    if (path === "/api/v1/template-center/search") {
      assert.equal(method, "POST");
      const matches = body.device === "mobile"
        ? [{
            templateId: mobileTemplateId,
            templateName: "移动端金融模版",
            componentUuid: "loan-progress-uuid",
            name: "借款审批进度",
            kind: "page",
            device: "mobile",
            frameSize: { width: 390, height: 844 },
            matchedBy: ["embedding"],
            similarity: 0.89,
          }]
        : [];
      return {
        status: "completed",
        indexed: 2,
        total: 2,
        matches,
        templates: [
          {
            id: mobileTemplateId,
            metadata: { name: "移动端金融模版", description: "Mobile", kind: "page", device: "mobile", category: "Finance" },
            published: { version: "2", publishedAt: "2026-11-29T00:00:00Z", libraries: ["@shiguang-lab/plasmic-material-ui"] },
          },
          {
            id: overseasId,
            metadata: { name: "海外 O 端", description: "Admin", kind: "page", device: "desktop", category: "Admin" },
            published: { version: "5", publishedAt: "2026-11-20T00:00:00Z", libraries: ["@shiguang-lab/plasmic-overseas"] },
          },
        ],
      };
    }
    if (path.startsWith(`/api/v1/template-center/${mobileTemplateId}/reference`)) {
      return {
        templateId: mobileTemplateId,
        name: "移动端金融模版",
        version: "2",
        device: "mobile",
        pages: [{ uuid: "loan-progress-uuid", name: "借款审批进度", baseVariantTplTree: "<div/>" }],
        sections: [],
      };
    }
    if (path.startsWith(`/api/v1/template-center/${overseasId}/reference`)) {
      return {
        templateId: overseasId,
        name: "海外 O 端",
        version: "5",
        device: "desktop",
        pages: [{ uuid: "orders-uuid", name: "订单列表", baseVariantTplTree: "<div/>" }],
        sections: [],
      };
    }
    throw new Error("Unexpected studio request: " + path);
  };
  controller.editor = async (name, input) => {
    editorCalls.push({ name, input });
    if (name === "read") {
      return {
        results: [{
          id: "mobileBiz",
          importedProjects: [],
          pageFrames: [{ width: 390, height: 844 }],
        }],
      };
    }
    return { ok: true };
  };

  const caller = { id: "mobile-agent" };
  // Desktop-only search does not satisfy a mobile project when mobile templates exist.
  await controller.dispatch("search_templates", { query: "admin list", device: "desktop" }, caller);
  assert.equal(stateCalls, 0);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "LoanPage", type: "page", preset: "iPhone 14 & 15 Pro" } }, caller),
    (err) => err.context?.code === "MOBILE_TEMPLATE_CHECK_REQUIRED" && err.context?.recovery?.[0]?.tool === "search_templates",
  );

  // Mobile search returns a strong match; creation is blocked until read_template inspects it.
  const callsBeforeSearch = stateCalls;
  const searchRes = await controller.dispatch("search_templates", { query: "借款进度", device: "mobile" }, caller);
  assert.equal(stateCalls, callsBeforeSearch);
  assert.equal(searchRes.matches[0].name, "借款审批进度");
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "LoanPage", type: "page", preset: "iPhone 14 & 15 Pro" } }, caller),
    (err) => err.context?.code === "TEMPLATE_INSPECT_REQUIRED" && err.context?.recovery?.[0]?.tool === "read_template",
  );

  // Calling read_template directory-only does not yet satisfy inspection; reading the page model does.
  let callsBeforeRead = stateCalls;
  await controller.dispatch("read_template", { templateId: mobileTemplateId }, caller);
  assert.equal(stateCalls, callsBeforeRead);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "LoanPage", type: "page", preset: "iPhone 14 & 15 Pro" } }, caller),
    (err) => err.context?.code === "TEMPLATE_INSPECT_REQUIRED",
  );
  callsBeforeRead = stateCalls;
  await controller.dispatch("read_template", { templateId: mobileTemplateId, componentUuids: ["loan-progress-uuid"] }, caller);
  assert.equal(stateCalls, callsBeforeRead);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "LoanPage", type: "page", preset: "iPhone 14 & 15 Pro" } }, caller);
  assert.ok(editorCalls.some((c) => c.name === "createComponent"));

  // Zero-switch read_template on Overseas also satisfies OVERSEAS_TEMPLATE_REQUIRED.
  await assert.rejects(
    controller.dispatch("execute", { name: "insertHtml", input: { componentUuid: "p", html: '<plasmic-component data-plasmic-component="plasmic-overseas-app-shell"></plasmic-component>' } }, caller),
    (err) => err.context?.code === "OVERSEAS_TEMPLATE_REQUIRED",
  );
  await controller.dispatch("read_template", { templateId: overseasId, componentUuids: ["orders-uuid"] }, caller);
  await controller.dispatch("execute", { name: "insertHtml", input: { componentUuid: "p", html: '<plasmic-component data-plasmic-component="plasmic-overseas-app-shell"></plasmic-component>' } }, caller);
});

test("multi-page template gate enforces per-page inspection, canvas mobile detection, search gate, and 404 fallback", async (t) => {
  const origin = "https://studio.example";
  const overseasId = "pDf4kvKBxRRLAHnjbGRwGu";
  const mobileTemplateId = "mobileTpl2";
  let searchMode = "live";
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => origin + "/projects/biz2", send: () => {} },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  controller.state = async () => ({
    ready: true,
    projectId: "biz2",
    url: origin + "/projects/biz2",
    editorContext: { projectId: "biz2", mode: "edit", canEdit: true },
  });
  const templates = [
    {
      id: overseasId,
      metadata: { name: "海外 O 端", description: "Admin", kind: "page", device: "desktop", category: "Admin" },
      published: { version: "5", publishedAt: "2026-11-20T00:00:00Z", libraries: ["@shiguang-lab/plasmic-overseas"] },
    },
    {
      id: mobileTemplateId,
      metadata: { name: "移动端基础模板", description: "Mobile pages", kind: "page", device: "mobile", category: "Consumer" },
      published: { version: "1", publishedAt: "2026-11-25T00:00:00Z", libraries: ["@shiguang-lab/plasmic-material-ui"] },
    },
  ];
  controller.requestStudio = async (path, body) => {
    if (path === "/api/v1/template-center/search") {
      if (searchMode === "404") {
        throw Object.assign(new Error("NAS request failed: HTTP 404"), { status: 404 });
      }
      const match = /form|表单/.test(String(body?.query || ""))
        ? { templateId: overseasId, componentUuid: "form-uuid", name: "新增表单页", kind: "page", device: "desktop", matchedBy: ["keyword"], similarity: 0.85 }
        : { templateId: overseasId, componentUuid: "orders-uuid", name: "订单列表页", kind: "page", device: "desktop", matchedBy: ["keyword"], similarity: 0.85 };
      return { status: "completed", indexed: 2, total: 2, matches: body?.device === "mobile" ? [] : [match], templates };
    }
    if (path === "/api/v1/template-center") {
      return { templates };
    }
    if (path.startsWith(`/api/v1/template-center/${overseasId}/reference`)) {
      const isForm = path.includes("form-uuid");
      return {
        templateId: overseasId,
        version: "5",
        device: "desktop",
        pages: [{ uuid: isForm ? "form-uuid" : "orders-uuid", name: isForm ? "新增表单页" : "订单列表页", baseVariantTplTree: "<div/>" }],
        sections: [],
      };
    }
    throw new Error("Unexpected path: " + path);
  };
  controller.editor = async (name) => {
    if (name === "read") {
      // Mobile frame detected via canvases rather than pageFrames.
      return { results: [{ id: "biz2", canvases: [{ name: "MobileFlow", frames: [{ width: 390, height: 844 }] }] }] };
    }
    return { ok: true };
  };

  // Blind list_templates({}) blocks createComponent(type:"page") when published templates exist.
  const blindCaller = { id: "blind-caller" };
  await controller.dispatch("list_templates", {}, blindCaller);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "NewPage", type: "page" } }, blindCaller),
    (err) => err.context?.code === "TEMPLATE_SEARCH_REQUIRED" && err.context?.recovery?.[0]?.tool === "search_templates",
  );

  // Mobile project detected from canvases triggers MOBILE_TEMPLATE_CHECK_REQUIRED when searching desktop only.
  const multiCaller = { id: "multi-page-caller" };
  await controller.dispatch("execute", { name: "read", input: { collection: "canvases" } }, multiCaller);
  await controller.dispatch("search_templates", { query: "订单列表", device: "desktop" }, multiCaller);
  await assert.rejects(
    controller.dispatch("execute", { name: "insertHtml", input: { componentUuid: "p", html: "<div/>" } }, multiCaller),
    (err) => err.context?.code === "MOBILE_TEMPLATE_CHECK_REQUIRED",
  );
  // Searching mobile satisfies the mobile check (returns [] matches here).
  await controller.dispatch("search_templates", { query: "移动端自定义", device: "mobile" }, multiCaller);

  // Page 1 inspection does not bypass Page 2 inspection in the same multi-page template.
  await controller.dispatch("search_templates", { query: "订单列表", device: "desktop" }, multiCaller);
  await controller.dispatch("read_template", { templateId: overseasId, componentUuids: ["orders-uuid"] }, multiCaller);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "OrdersList", type: "page" } }, multiCaller);

  await controller.dispatch("search_templates", { query: "新增表单", device: "desktop" }, multiCaller);
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "OrdersForm", type: "page" } }, multiCaller),
    (err) => err.context?.code === "TEMPLATE_INSPECT_REQUIRED" && err.context?.recovery?.[0]?.arguments?.componentUuids?.[0] === "form-uuid",
  );
  await controller.dispatch("read_template", { templateId: overseasId, componentUuids: ["form-uuid"] }, multiCaller);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "OrdersForm", type: "page" } }, multiCaller);

  // Rollout fallback: 404 from /template-center/search falls back to GET /template-center.
  searchMode = "404";
  const fallbackRes = await controller.dispatch("search_templates", { query: "mobile", device: "mobile" }, { id: "fallback-caller" });
  assert.equal(fallbackRes.status, "fallback-catalog");
  assert.deepEqual(fallbackRes.matches, []);
  assert.deepEqual(fallbackRes.templates.map((item) => item.templateId), [mobileTemplateId]);

  // Empty matches with fallbackMatches forwards hints without forcing TEMPLATE_INSPECT_REQUIRED.
  searchMode = "live";
  controller.requestStudio = async (path) => {
    if (path === "/api/v1/template-center/search") {
      return {
        status: "completed",
        indexed: 1,
        total: 1,
        matches: [],
        fallbackMatches: [{ templateId: mobileTemplateId, componentUuid: "loan-uuid", name: "借款进度", device: "mobile", matchedBy: [] }],
        templates: [templates[1]],
      };
    }
    throw new Error("Unexpected path: " + path);
  };
  const weakCaller = { id: "weak-fallback-caller" };
  const weakRes = await controller.dispatch("search_templates", { query: "完全不匹配", device: "mobile" }, weakCaller);
  assert.equal(weakRes.matches.length, 0);
  assert.equal(weakRes.fallbackMatches.length, 1);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "CustomMobile", type: "page", preset: "iPhone 14 & 15 Pro" } }, weakCaller);
});

test("cross-device search_templates calls isolate recommended matches per target device", async (t) => {
  const origin = "https://studio.example";
  const overseasId = "pDf4kvKBxRRLAHnjbGRwGu";
  const mobileTemplateId = "41BhAspXGVYUH1MVpybnow";
  const controller = new DesktopController(() => studioFixture({
    isDestroyed: () => false,
    webContents: { getURL: () => origin + "/projects/dual", send: () => {} },
  }), { studioOrigin: origin });
  t.after(() => controller.close());
  controller.state = async () => ({
    ready: true,
    projectId: "dual",
    url: origin + "/projects/dual",
    editorContext: { projectId: "dual", mode: "edit", canEdit: true },
  });
  const templates = [
    {
      id: overseasId,
      metadata: { name: "海外 O 端", description: "Admin", kind: "page", device: "desktop", category: "后台管理" },
      published: { version: "4.0.1", publishedAt: "2026-11-20T00:00:00Z", libraries: ["@shiguang-lab/plasmic-overseas"] },
    },
    {
      id: mobileTemplateId,
      metadata: { name: "Material UI", description: "Mobile", kind: "page", device: "mobile", category: "移动端" },
      published: { version: "2.1.1", publishedAt: "2026-11-30T00:00:00Z", libraries: ["@shiguang-lab/plasmic-material-ui"] },
    },
  ];
  controller.requestStudio = async (path, body) => {
    if (path === "/api/v1/template-center/search") {
      const match = body?.device === "mobile"
        ? { templateId: mobileTemplateId, componentUuid: "loan-uuid", name: "信贷-首页", kind: "page", device: "mobile", matchedBy: ["keyword"], similarity: 0.85 }
        : { templateId: overseasId, componentUuid: "list-uuid", name: "资源查询列表", kind: "page", device: "desktop", matchedBy: ["keyword"], similarity: 0.85 };
      return { status: "completed", indexed: 2, total: 2, matches: [match], templates };
    }
    if (path.startsWith(`/api/v1/template-center/${mobileTemplateId}/reference`)) {
      return {
        templateId: mobileTemplateId,
        version: "2.1.1",
        device: "mobile",
        pages: [{ uuid: "loan-uuid", name: "信贷-首页", baseVariantTplTree: "<div/>" }],
        sections: [],
      };
    }
    throw new Error("Unexpected path: " + path);
  };
  controller.editor = async () => ({ ok: true });

  const caller = { id: "dual-caller" };
  await controller.dispatch("search_templates", { query: "信贷首页", device: "mobile" }, caller);
  await controller.dispatch("read_template", { templateId: mobileTemplateId, componentUuids: ["loan-uuid"] }, caller);

  // An intervening desktop search must not overwrite the satisfied mobile bucket.
  await controller.dispatch("search_templates", { query: "列表", device: "desktop" }, caller);
  await controller.dispatch("execute", { name: "createComponent", input: { name: "MobileLoan", type: "page", preset: "iPhone 14 & 15 Pro" } }, caller);

  // Desktop page creation still enforces reading the uninspected desktop match.
  await assert.rejects(
    controller.dispatch("execute", { name: "createComponent", input: { name: "DesktopList", type: "page" } }, caller),
    (err) => err.context?.code === "TEMPLATE_INSPECT_REQUIRED" && err.context?.recovery?.[0]?.arguments?.componentUuids?.[0] === "list-uuid",
  );
});

test("reference navigation checks editor context after a queued Preview transition", async (t) => {
  const win = { isDestroyed: () => false, webContents: { getURL: () => "https://studio.example/projects/p" } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  let mode = "edit";
  const calls = [];
  const entered = deferred(), gate = deferred();
  controller.state = async () => ({ ready: true, projectId: "p", editorContext: { mode, canEdit: true } });
  controller.browser = { state: { url: "" }, dispose() {}, command: async (input) => { calls.push(input); return {}; } };
  const execute = controller.execute.bind(controller);
  controller.execute = async (method, input) => {
    if (method !== "preview") return execute(method, input);
    entered.resolve();
    await gate.promise;
    mode = "preview";
    return {};
  };
  const preview = controller.dispatch("preview", { action: "open" });
  await entered.promise;
  const reference = assert.rejects(controller.dispatch("reference_browser", { action: "load_page", url: "https://example.org" }), (error) => error.context.actual.mode === "preview");
  const internalBrowser = assert.rejects(controller.dispatch("browser", { action: "open" }), (error) => error.context.actual.mode === "preview");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  gate.resolve();
  await Promise.all([preview, reference, internalBrowser]);
  assert.deepEqual(calls, []);
});
test("schema discovery preserves full contracts while status polling omits their repeated bodies", async (t) => {
  const controller = new DesktopController(() => studioFixture(null), {});
  t.after(() => controller.close());
  const read = { inputSchema: { type: "object" }, outputSchema: { definitions: { node: { type: "object" } }, $ref: "#/definitions/node" } };
  const batch = { inputSchema: { largeUnion: "native mutation contract" }, outputSchema: {} };
  const state = { ready: true, projectId: "project", build: { sourceHash: "build", builtAt: "diagnostic" },
    browser: { appearance: "dark" }, imageService: { configured: false },
    editorContext: { sessionId: "session", changeCounter: 2, editorView: { scroll: { x: 100, y: 200 } } }, operations: [{ phase: "running" }],
    editorTools: { read, save: { inputSchema: { type: "object" } }, executeBatch: batch }, availableEditorTools: ["read", "save", "executeBatch", "executeLocalEdit"] };
  const scopes = [];
  controller.state = async (toolNames) => { scopes.push(toolNames); return state; };
  assert.equal((await controller.dispatch("get_app_state", {})).editorTools, undefined);
  const status = await controller.dispatch("get_app_state", { toolNames: [] });
  assert.deepEqual(status, { ready: true, projectId: "project", buildId: status.buildId, context: currentContext(state),
    editorContext: { sessionId: "session", changeCounter: 2 }, operations: state.operations });
  const selected = await controller.dispatch("get_app_state", { toolNames: ["read"] });
  assert.deepEqual(selected.editorTools, { read: { inputSchema: read.inputSchema } });
  assert.deepEqual(selected.editorContext, { sessionId: "session" });
  assert.ok(selected.runtimeCapabilities.preview.includes("assert"));
  assert.equal(status.runtimeCapabilities, undefined);
  assert.equal(selected.operations, undefined);
  assert.equal(selected.availableEditorTools, undefined);
  assert.deepEqual(scopes, [[], [], ["read"]]);
  assert.deepEqual((await controller.dispatch("get_app_state", { toolNames: ["read"], schemaView: "full" })).editorTools.read, read);
  assert.match(status.buildId, /^[a-f0-9]{64}$/);
  await assert.rejects(controller.dispatch("get_app_state", { view: "full" }), /Invalid app state view/);
  assert.deepEqual((await controller.dispatch("get_app_state", { view: "tools" })).availableEditorTools, ["read", "save", "executeBatch"]);
  assert.deepEqual((await controller.dispatch("get_app_state", { toolNames: ["executeBatch"] })).editorTools, { executeBatch: { mcpTool: "execute_batch" } });
  assert.deepEqual(scopes.at(-1), []);
  assert.deepEqual((await controller.dispatch("get_app_state", { toolNames: ["executeBatch"], schemaView: "full" })).editorTools.executeBatch, batch);
  assert.deepEqual(state.editorTools, { read, save: { inputSchema: { type: "object" } }, executeBatch: batch });
  for (const toolNames of [["missing"], ["read", "read"], [""], [0], "read", null]) {
    await assert.rejects(controller.dispatch("get_app_state", { toolNames }), /toolNames|schema unavailable/);
  }
  controller.state = async () => ({ ready: false, projectId: null });
  assert.deepEqual(await controller.dispatch("get_app_state", { toolNames: [] }), {
    ready: false, projectId: null, context: currentContext({ ready: false, projectId: null }),
  });
});
test("readiness polling requests context without schemas", async (t) => {
  const win = { isDestroyed: () => false, webContents: {
    isLoadingMainFrame: () => false, getURL: () => "https://studio.example/projects/project",
  } };
  const controller = new DesktopController(() => studioFixture(win), { studioOrigin: "https://studio.example" });
  t.after(() => controller.close());
  controller.invoke = async (method, input) => {
    assert.equal(method, "metadata");
    assert.deepEqual(input, { toolNames: [] });
    return { ready: true, tools: {}, editorContext: { sessionId: "session" } };
  };
  assert.equal((await controller.ready()).ready, true);
});
test("state and independent media remain responsive while editor operations serialize", async () => {
  const controller = new DesktopController(() => studioFixture(null), {});
  controller.checkContext = async () => {};
  const gate = deferred();
  const entered = deferred();
  const calls = [];
  controller.execute = async (method) => {
    calls.push(method);
    if (method === "execute") {
      entered.resolve();
      await gate.promise;
    }
    return method;
  };
  const first = controller.dispatch("execute", {});
  await entered.promise;
  const second = controller.dispatch("execute_batch", {});
  assert.equal(await controller.dispatch("get_app_state", {}), "get_app_state");
  assert.equal(
    await controller.dispatch("generate_image", {}),
    "generate_image",
  );
  assert.deepEqual(calls, ["execute", "get_app_state", "generate_image"]);
  assert.deepEqual(
    [...controller.operations.values()].map((operation) => operation.phase),
    ["running", "queued"],
  );
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(controller.operations.size, 0);
  controller.close();
});
test("a lost metadata response expires, releases the queue and ignores a late IPC reply", async () => {
  const sent = [];
  const dispatched = deferred();
  const webContents = {
    mainFrame: {},
    send: (_channel, request) => {
      sent.push(request);
      dispatched.resolve();
    },
  };
  const logs = [];
  const win = { isDestroyed: () => false, isVisible: () => false, webContents };
  const controller = new DesktopController(() => studioFixture(win), {}, undefined, undefined,
    (_event, trace) => logs.push(trace));
  controller.checkContext = async () => {};
  controller.execute = (method) =>
    method === "snapshot_layout"
      ? controller.invoke("metadata", {}, 10)
      : Promise.resolve({ resumed: true });
  const failed = assert.rejects(
    controller.dispatch("snapshot_layout", {}),
    /Editor command timed out: metadata/,
  );
  const next = controller.dispatch("execute", {});
  await dispatched.promise;
  const mark = (stage, frame) => controller.recordMetadataStage(webContents, {
    frame, message: "[Desktop metadata] " + sent[0].id + " " + stage,
  });
  mark("page-received", {});
  mark("context-requested", webContents.mainFrame);
  await failed;
  assert.equal(logs[0].outcome, "timeout");
  assert.equal(logs[0].visible, false);
  assert.deepEqual(Object.keys(logs[0].stages), ["context-requested"]);
  assert.deepEqual(await next, { resumed: true });
  assert.equal(controller.pending.size, 0);
  assert.equal(controller.operations.size, 0);
  controller.receive(
    { sender: webContents, senderFrame: webContents.mainFrame },
    sent[0].id,
    { ready: true },
  );
  assert.equal(controller.pending.size, 0);
  const healthy = controller.invoke("metadata", {}, 1000);
  assert.equal(sent[1].id, sent[0].id, "timeout sends cleanup for the expired invocation");
  controller.receive(
    { sender: webContents, senderFrame: webContents.mainFrame },
    sent[2].id,
    { ready: true },
  );
  assert.deepEqual(await healthy, { ready: true });
  assert.deepEqual(logs.map(trace => trace.outcome), ["timeout", "received"]);
  controller.close();
});
test("opening a project waits for initial loadURL to finish", async () => {
  const startup = deferred();
  const urls = [];
  const win = {
    isDestroyed: () => false,
    loadURL: async (url) => urls.push(url),
  };
  const controller = new DesktopController(
    () => studioFixture(win),
    { studioOrigin: "https://studio.example" },
    () => startup.promise,
  );
  controller.state = async () => ({ ready: false, projectId: null });
  controller.ready = async () => {};
  controller.editor = async () => ({ projectId: "project" });
  const opening = controller.dispatch("open_design", { projectId: "project" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(urls, []);
  startup.resolve();
  assert.equal((await opening).opened, true);
  assert.deepEqual(urls, ["https://studio.example/projects/project"]);
  controller.close();
});
test("background inspection releases its frame after a failed read without navigating", async () => {
  const controller = new DesktopController(() => studioFixture(null), {});
  const calls = [];
  controller.editor = async (method, input) => {
    calls.push({ method, input });
    return { inspectionId: "lease" };
  };
  await assert.rejects(
    controller.inspectCanvas({ componentUuid: "page" }, async (name) => {
      assert.equal(name, "lease");
      throw new Error("Capture failed");
    }),
    /Capture failed/,
  );
  assert.deepEqual(calls, [
    { method: "beginCanvasInspection", input: { componentUuid: "page" } },
    { method: "endCanvasInspection", input: { inspectionId: "lease" } },
  ]);
  await assert.rejects(
    controller.inspectCanvas(
      { mode: "workspace", componentUuid: "page" },
      () => {},
    ),
    /current canvas/,
  );
  controller.close();
});

test("exports pin the exact requested frame and release business rendering after failure", async () => {
  const controller = new DesktopController(() => studioFixture(null), {});
  const calls = [];
  controller.editor = async (method, input) => {
    calls.push({ method, input });
    return { inspectionId: "export-lease" };
  };
  await assert.rejects(
    controller.inspectCanvas(
      { frameUuid: "selected-frame" },
      async () => {
        throw new Error("Capture failed");
      },
      true,
    ),
    /Capture failed/,
  );
  assert.deepEqual(calls, [
    {
      method: "beginCanvasInspection",
      input: { frameUuid: "selected-frame", forExport: true },
    },
    { method: "endCanvasInspection", input: { inspectionId: "export-lease" } },
  ]);
  controller.close();
});

test("static reads pin explicit offscreen frames, including a frame on a supplied component", async (t) => {
  const controller = new DesktopController(() => studioFixture(null), {});
  t.after(() => controller.close());
  const calls = [];
  controller.editor = async (method, input) => {
    calls.push({ method, input });
    return { inspectionId: "frame-lease" };
  };
  for (const target of [{ frameUuid: "page-frame" }, { componentUuid: "page", frameUuid: "page-frame" }]) {
    calls.length = 0;
    await assert.rejects(controller.inspectCanvas(target, async (inspectionId) => {
      assert.equal(inspectionId, "frame-lease");
      throw new Error("Read failed");
    }), /Read failed/);
    assert.deepEqual(calls, [
      { method: "beginCanvasInspection", input: target },
      { method: "endCanvasInspection", input: { inspectionId: "frame-lease" } },
    ]);
  }
  calls.length = 0;
  await assert.rejects(controller.inspectCanvas({ mode: "workspace", frameUuid: "page-frame" }, () => {}), /current canvas/);
  for (const input of [
    { liveCanvas: true },
    { liveCanvas: true, frameUuid: "page-frame", componentUuid: "page" },
    { liveCanvas: true, frameUuid: "page-frame", mode: "workspace" },
  ]) {
    await assert.rejects(controller.inspectCanvas(input, () => assert.fail("Unexpected canvas read")), /liveCanvas requires frameUuid/);
  }
  assert.deepEqual(calls, []);
});

test("workspace screenshots capture the editor when a project uses a custom host", async () => {
  const calls = [];
  const sharp = require("sharp");
  const png = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: "white" } }).png().toBuffer();
  const win = {
    isDestroyed: () => false,
    webContents: {
      capturePage: async () => {
        calls.push("capture");
        return {
          toPNG: () => png,
          getSize: () => ({ width: 1600, height: 1000 }),
        };
      },
    },
  };
  const controller = new DesktopController(() => studioFixture(win), {});
  controller.state = async () => ({ ready: true, projectId: "p", editorContext: { mode: "edit", frameUuid: "frame" } });
  controller.ready = async () => calls.push("ready");
  controller.invoke = async (method) => calls.push(method);
  const result = await controller.dispatch("get_screenshot", {
    mode: "workspace",
  });
  assert.equal(result.width, 1600);
  assert.equal(result.height, 1000);
  assert.equal(result.mimeType, "image/webp");
  assert.equal(result.encoding, "lossy");
  assert.equal((await sharp(Buffer.from(result.data, "base64")).metadata()).format, "webp");
  assert.deepEqual(calls, ["renderReady", "capture"]);
  const full = await controller.dispatch("get_screenshot", { mode: "workspace", fullResolution: true });
  assert.equal(full.encoding, "lossless");
  assert.equal(full.width, 1600);
  calls.length = 0;
  await assert.rejects(controller.dispatch("get_screenshot", { mode: "workspace", fullContent: true }), /fullContent requires artboard mode/);
  assert.deepEqual(calls, []);
  controller.close();
});

test("exports transitive library CSS through authenticated codegen requests without refetching cyclic dependencies", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "plasmic-controller-export-"),
  );
  const css = (id) =>
    `@import "../${id}/plasmic.css"; /* plasmic-import: ${id}/projectcss */`;
  const bundles = {
    root: {
      components: [
        {
          id: "page",
          componentName: "Page",
          skeletonModuleFileName: "Page.tsx",
          skeletonModule: 'import "./plasmic.css"; export const page = "Page";',
        },
      ],
      projectConfig: {
        projectId: "root",
        cssFileName: "plasmic.css",
        cssRules: css("library"),
      },
    },
    library: {
      components: [],
      projectConfig: {
        projectId: "library",
        cssFileName: "plasmic.css",
        cssRules: css("root") + css("shared"),
      },
    },
    shared: {
      components: [],
      projectConfig: {
        projectId: "shared",
        cssFileName: "plasmic.css",
        cssRules: ":root{--theme:red}",
      },
    },
  };
  const requests = [];
  const controller = new DesktopController(
    () => studioFixture({
      isDestroyed: () => false,
      webContents: {
        session: {
          fetch: async (url, options) => {
            if (url.endsWith("/resolve-sync")) {
              return {
                ok: true,
                json: async () => ({
                  projects: [
                    { projectId: "root", componentIds: ["page", "reusable"] },
                  ],
                }),
              };
            }
            const projectId = new URL(url).pathname.split("/")[4];
            assert.equal(new URL(url).search, "");
            requests.push({ projectId, body: JSON.parse(options.body) });
            assert.equal(JSON.parse(options.body).imageOpts.scheme, "files");
            assert.equal(options.credentials, "include");
            assert.equal(options.bypassCustomProtocolHandlers, true);
            return { ok: true, json: async () => bundles[projectId] };
          },
        },
      },
    }),
    { studioOrigin: "https://studio.example" },
  );
  controller.ready = async () => {};
  controller.editor = async () => ({ projectId: "root" });
  controller.state = async () => ({ ready: true, projectId: "root", editorContext: { mode: "edit", canEdit: true } });
  try {
    const result = await controller.dispatch("export_code", {
      outputPath: path.join(root, "export"),
      componentUuids: ["page"],
    });
    assert.deepEqual(
      requests.map((request) => request.projectId),
      ["root", "library", "shared"],
    );
    assert.deepEqual(
      requests.map((request) => request.body.componentIdOrNames),
      [["page", "reusable"], [], []],
    );
    assert.ok(result.files.includes("dependencies/shared/plasmic.css"));
  } finally {
    controller.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("downloads self-hosted pictures and includes their bytes in an export", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "plasmic-export-image-"),
  );
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const requests = [];
  const controller = new DesktopController(
    () => studioFixture({
      isDestroyed: () => false,
      webContents: {
        session: {
          fetch: async (url, options) => {
            if (url.endsWith("/resolve-sync")) {
              return {
                ok: true,
                json: async () => ({
                  projects: [{ projectId: "project", componentIds: ["page"] }],
                }),
              };
            }
            requests.push({ url, credentials: options.credentials });
            if (options.method === "POST") {
              assert.equal(JSON.parse(options.body).imageOpts.scheme, "files");
              return {
                ok: true,
                json: async () => ({
                  components: [
                    {
                      id: "page",
                      componentName: "Page",
                      skeletonModuleFileName: "Page.tsx",
                      skeletonModule:
                        'import image from "./image.null"; // plasmic-import: image/picture\nexport default image;',
                    },
                  ],
                  imageAssets: [
                    {
                      id: "image",
                      fileName: "image.jpg",
                      blob: "https://studio.example/assets/image.jpg",
                    },
                    {
                      id: "external",
                      fileName: "external.jpg",
                      blob: "https://assets.example/external.jpg",
                    },
                  ],
                }),
              };
            }
            return { ok: true, arrayBuffer: async () => bytes };
          },
        },
      },
    }),
    { studioOrigin: "https://studio.example" },
  );
  controller.ready = async () => {};
  controller.editor = async () => ({ projectId: "project" });
  controller.state = async () => ({ ready: true, projectId: "project", editorContext: { mode: "edit", canEdit: true } });
  try {
    const result = await controller.dispatch("export_code", {
      componentUuids: ["page"],
      outputPath: path.join(root, "export"),
    });
    assert.deepEqual(
      requests.map((r) => r.credentials),
      ["include", "include", "omit"],
    );
    assert.ok(result.files.includes("image.jpg"));
    assert.deepEqual(
      await fs.readFile(path.join(result.path, "image.jpg")),
      bytes,
    );
  } finally {
    controller.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("native API operations wait for device session restoration, while local state polling does not renew login", async () => {
  const gate = deferred();
  let restores = 0;
  let requests = 0;
  const win = {
    isDestroyed: () => false,
    webContents: {
      session: {
        fetch: async () => {
          requests++;
          return Response.json({ team: { id: "org" } });
        },
      },
    },
  };
  const controller = new DesktopController(
    () => studioFixture(win),
    { studioOrigin: "https://studio.example" },
    async () => {},
    () => {
      restores++;
      return gate.promise;
    },
  );
  controller.state = async () => ({ ready: true });
  await controller.dispatch("get_app_state", {});
  assert.equal(restores, 0);
  const operation = controller.dispatch("get_org", { orgId: "org" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restores, 1);
  assert.equal(requests, 0);
  gate.resolve();
  assert.deepEqual(await operation, { team: { id: "org" } });
  assert.equal(requests, 1);
  controller.close();
});

test("cancellation clears only its IPC activity and keeps the transaction queue locked", async (t) => {
  const sent = [], entered = deferred();
  const webContents = { mainFrame: {}, send: (channel, request) => {
    sent.push({ channel, request });
    if (channel === "desktop:invoke") entered.resolve();
  } };
  const controller = new DesktopController(() => studioFixture({ isDestroyed: () => false, webContents }), {});
  t.after(() => controller.close());
  controller.checkContext = async () => {};
  controller.execute = () => controller.invoke("read", {});
  const abort = new AbortController();
  const first = controller.dispatch("execute", {}, undefined, abort.signal);
  await entered.promise;
  const second = controller.dispatch("execute", {});
  abort.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.map(s => s.channel), ["desktop:invoke", "desktop:cancel"]);
  assert.equal(sent[0].request.id, sent[1].request.id);
  assert.equal(controller.pending.size, 1);
  controller.receive({ sender: webContents, senderFrame: webContents.mainFrame }, sent[0].request.id, { success: true });
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent[2].channel, "desktop:invoke");
  controller.receive({ sender: webContents, senderFrame: webContents.mainFrame }, sent[2].request.id, { success: true });
  await second;
  assert.equal(controller.pending.size, 0);
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(controller.dispatch("execute", {}, undefined, stopped.signal), { name: "AbortError" });
  assert.equal(sent.length, 3);
});

test("an MCP caller can cancel its own active inspection and release the next operation", async t => {
  const controller = new DesktopController(() => studioFixture(null), {});
  t.after(() => controller.close());
  controller.checkContext = async () => {};
  const started = deferred();
  controller.execute = async method => {
    if (method !== "get_screenshot") return method;
    const signal = controller.signalContext.getStore();
    started.resolve();
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    signal.throwIfAborted();
  };
  const owner = { id: "owner" }, other = { id: "other" };
  const capture = controller.dispatch("get_screenshot", {}, owner);
  await started.promise;
  const operationId = [...controller.operations.keys()][0];
  const next = controller.dispatch("execute", { name: "read" }, owner);
  await assert.rejects(controller.dispatch("cancel_operation", { operationId }, other), /No cancellable/);
  await controller.dispatch("cancel_operation", { operationId }, owner);
  await assert.rejects(capture, { name: "AbortError" });
  assert.equal(await next, "execute");
  assert.equal(controller.cancellableReads.size, 0);
});

test("cancelled inspection still releases its background canvas", async (t) => {
  const controller = new DesktopController(() => studioFixture(null), {});
  t.after(() => controller.close());
  const abort = new AbortController(), calls = [];
  controller.editor = async (method) => {
    controller.signalContext.getStore()?.throwIfAborted();
    calls.push(method);
    return { inspectionId: "lease" };
  };
  await assert.rejects(controller.signalContext.run(abort.signal, () =>
    controller.inspectCanvas({ componentUuid: "page" }, async () => {
      abort.abort(); throw new Error("Cancelled read");
    })), /Cancelled read/);
  assert.deepEqual(calls, ["beginCanvasInspection", "endCanvasInspection"]);
});

test("caller disconnect is forwarded without a pending editor invocation", (t) => {
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, input) => sent.push({ channel, input }) } };
  const controller = new DesktopController(() => studioFixture(win), {});
  t.after(() => controller.close());
  controller.clearCallerActivity("session");
  assert.deepEqual(sent, [{ channel: "desktop:caller-disconnected", input: { callerId: "session" } }]);
});

test("renderer replacement cancels only retired requests and rejects replies from a different session", async t => {
  const makeContents = () => ({ mainFrame: {}, isDestroyed: () => false, send() {} });
  const old = makeContents(), current = makeContents();
  const native = { isDestroyed: () => false, webContents: old };
  const studio = studioFixture(native);
  const controller = new DesktopController(() => studio, {});
  t.after(() => controller.close());
  const oldCall = assert.rejects(controller.invoke("metadata"), /Session closed/);
  native.webContents = current;
  let settled = false;
  const newCall = controller.invoke("metadata").then(result => { settled = true; return result; });
  const newId = [...controller.pending.keys()].at(-1);
  controller.cancelPending(old, "Session closed");
  await oldCall;
  controller.receive({ sender: old, senderFrame: old.mainFrame }, newId, { stale: true });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(controller.pending.size, 1);
  controller.receive({ sender: current, senderFrame: current.mainFrame }, newId, { ready: true });
  assert.deepEqual(await newCall, { ready: true });
});
