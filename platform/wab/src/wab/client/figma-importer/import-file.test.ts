import { importFigmaFile } from "@/wab/client/figma-importer/import-file";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  convertPageLayers: vi.fn(),
  pick: vi.fn(),
  uploadImages: vi.fn(),
  uploadVectors: vi.fn(),
  createUploadCache: vi.fn(),
  denormalize: vi.fn(),
  insert: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  terminate: vi.fn(),
  release: vi.fn(),
  worker: undefined as any,
  releaseProxy: Symbol("releaseProxy"),
}));
vi.mock("@/wab/client/figma", () => ({
  denormalizeFigmaData: mocks.denormalize,
  insertFigmaPages: mocks.insert,
}));
vi.mock("@/wab/client/figma-importer/assets", () => ({
  createFigmaUploadCache: mocks.createUploadCache,
  uploadFigmaImages: mocks.uploadImages,
  uploadNodeImages: mocks.uploadVectors,
}));
vi.mock("@/wab/client/figma-importer/FigmaPagePicker", () => ({
  pickFigmaPages: mocks.pick,
}));
vi.mock("@/wab/client/i18n", () => ({ getUiLocale: () => "en" }));
vi.mock("antd", () => ({
  notification: { error: mocks.error },
  message: { success: mocks.info },
}));
vi.mock("comlink", () => ({
  wrap: () => ({
    read: mocks.read,
    convertPageLayers: mocks.convertPageLayers,
    [mocks.releaseProxy]: mocks.release,
  }),
  transfer: (value: unknown) => value,
  releaseProxy: mocks.releaseProxy,
}));

const ctx = {
  isAtTip: true,
  currentArena: null,
  switchToArena: vi.fn(),
  canEditProject: vi.fn(() => true),
  canEditBranch: vi.fn(() => true),
  app: { withSpinner: <T>(promise: Promise<T>) => promise },
  appCtx: {},
} as unknown as StudioCtx;
const file = () => {
  const value = new File(["fig-kiwi"], "Design.fig");
  Object.defineProperty(value, "arrayBuffer", {
    value: () => Promise.resolve(new ArrayBuffer(12)),
  });
  return value;
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "Worker",
    class {
      onerror?: (event: unknown) => void;
      onmessageerror?: () => void;
      terminate = mocks.terminate;
      constructor() {
        mocks.worker = this;
      }
    },
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  ctx.isAtTip = true;
  vi.mocked(ctx.canEditProject).mockReturnValue(true);
  vi.mocked(ctx.canEditBranch).mockReturnValue(true);
  mocks.read.mockResolvedValue([{ id: "0:1", name: "Desktop", layerCount: 1 }]);
  mocks.convertPageLayers.mockResolvedValue([
    {
      id: "0:2",
      name: "Home",
      x: 100,
      y: 200,
      width: 1440,
      height: 900,
      data: { n: [{}] },
    },
  ]);
  mocks.denormalize.mockReturnValue({
    nodes: [{ type: "FRAME" }],
    imagesToRename: new Map(),
  });
  const sharedCache = { tag: "shared-cache" };
  mocks.createUploadCache.mockReturnValue(sharedCache);
  mocks.uploadImages.mockResolvedValue(new Map());
  mocks.uploadVectors.mockResolvedValue(new Map());
  mocks.insert.mockImplementation(async (_ctx, arenas) =>
    arenas.flatMap((arena: { layers: { pageName: string }[] }) =>
      arena.layers.map((layer) => layer.pageName),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("imports a single Figma page as a canvas whose top-level layers become pages", async () => {
  await importFigmaFile(ctx, file());
  expect(mocks.pick).not.toHaveBeenCalled();
  expect(mocks.convertPageLayers).toHaveBeenCalledWith("0:1");
  expect(mocks.insert).toHaveBeenCalledWith(ctx, [
    {
      arenaName: "Desktop",
      layers: [
        expect.objectContaining({
          pageName: "Home",
          x: 100,
          y: 200,
          width: 1440,
          height: 900,
          figmaData: expect.objectContaining({ nodes: [{ type: "FRAME" }] }),
        }),
      ],
    },
  ]);
  expect(mocks.info).toHaveBeenCalledWith({
    content: 'Imported "Home" page from Figma',
  });
  expect(mocks.terminate).toHaveBeenCalledOnce();
  expect(mocks.release).toHaveBeenCalledOnce();
});

it("offers Figma pages once and creates one canvas per selected page with its top-level layers as pages", async () => {
  const pages = [
    { id: "0:1", name: "中文页面", layerCount: 1 },
    { id: "0:2", name: "Mobile", layerCount: 1 },
    { id: "0:3", name: "Tablet", layerCount: 2 },
  ];
  mocks.read.mockResolvedValue(pages);
  mocks.pick.mockResolvedValue(["0:2"]);
  await importFigmaFile(ctx, file());
  expect(mocks.pick).toHaveBeenCalledExactlyOnceWith(pages);
  expect(mocks.convertPageLayers).toHaveBeenCalledExactlyOnceWith("0:2");
  expect(mocks.insert).toHaveBeenCalledWith(ctx, [
    {
      arenaName: "Mobile",
      layers: [expect.objectContaining({ pageName: "Home" })],
    },
  ]);

  vi.clearAllMocks();
  mocks.read.mockResolvedValue(pages);
  mocks.pick.mockResolvedValue(["0:1", "0:3"]);
  mocks.convertPageLayers
    .mockResolvedValueOnce([
      {
        id: "0:10",
        name: "封面",
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        data: { n: [{}] },
      },
    ])
    .mockResolvedValueOnce([
      {
        id: "0:20",
        name: "Overview",
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        data: { n: [{}] },
      },
      {
        id: "0:21",
        name: "Details",
        x: 900,
        y: 0,
        width: 800,
        height: 600,
        data: { n: [{}] },
      },
    ]);
  mocks.insert.mockImplementation(async (_ctx, arenas) =>
    arenas.flatMap((arena: { layers: { pageName: string }[] }) =>
      arena.layers.map((layer) => layer.pageName),
    ),
  );
  await importFigmaFile(ctx, file());
  expect(mocks.convertPageLayers).toHaveBeenNthCalledWith(1, "0:1");
  expect(mocks.convertPageLayers).toHaveBeenNthCalledWith(2, "0:3");
  expect(mocks.createUploadCache).toHaveBeenCalledOnce();
  expect(mocks.uploadImages).toHaveBeenNthCalledWith(
    1,
    { n: [{}] },
    ctx.appCtx,
    expect.objectContaining({ tag: "shared-cache" }),
  );
  expect(mocks.uploadVectors).toHaveBeenNthCalledWith(
    2,
    [{ type: "FRAME" }],
    ctx.appCtx,
    expect.objectContaining({ tag: "shared-cache" }),
  );
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledWith(ctx, [
    {
      arenaName: "中文页面",
      layers: [expect.objectContaining({ pageName: "封面" })],
    },
    {
      arenaName: "Tablet",
      layers: [
        expect.objectContaining({ pageName: "Overview" }),
        expect.objectContaining({ pageName: "Details" }),
      ],
    },
  ]);
  expect(mocks.info).toHaveBeenCalledWith({
    content: "Imported 3 pages from Figma",
  });
});

it("cancels before uploading any resource or changing the Studio model", async () => {
  mocks.read.mockResolvedValue([
    { id: "0:1", name: "One", layerCount: 1 },
    { id: "0:2", name: "Two", layerCount: 1 },
  ]);
  mocks.pick.mockResolvedValue(undefined);
  await importFigmaFile(ctx, file());
  expect(mocks.convertPageLayers).not.toHaveBeenCalled();
  expect(mocks.uploadImages).not.toHaveBeenCalled();
  expect(mocks.uploadVectors).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
  expect(mocks.terminate).toHaveBeenCalledOnce();
});

it.each(["read", "convertPageLayers", "uploadImages"] as const)(
  "does not write a partial project when %s fails",
  async (step) => {
    mocks[step].mockRejectedValueOnce(new Error("fixture failure"));
    await importFigmaFile(ctx, file());
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.terminate).toHaveBeenCalledOnce();
    expect(mocks.info).not.toHaveBeenCalled();
  },
);

it("reports a worker startup failure without leaving the loading operation pending", async () => {
  mocks.read.mockImplementationOnce(() => {
    queueMicrotask(() =>
      mocks.worker.onerror({
        message: "Worker could not load",
        preventDefault: vi.fn(),
      }),
    );
    return new Promise(() => undefined);
  });
  await importFigmaFile(ctx, file());
  expect(mocks.error).toHaveBeenCalledOnce();
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(mocks.terminate).toHaveBeenCalledOnce();
});

it("reports a synchronous worker construction failure", async () => {
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw new Error("Worker blocked");
      }
    },
  );
  await importFigmaFile(ctx, file());
  expect(mocks.error).toHaveBeenCalledOnce();
  expect(mocks.insert).not.toHaveBeenCalled();
});

it("rejects empty documents and empty selected pages before uploading", async () => {
  mocks.read.mockResolvedValueOnce([]);
  await importFigmaFile(ctx, file());
  expect(mocks.error).toHaveBeenLastCalledWith(
    expect.objectContaining({
      description: "The Figma file has no visible pages.",
    }),
  );
  mocks.denormalize.mockReturnValueOnce({
    nodes: [],
    imagesToRename: new Map(),
  });
  await importFigmaFile(ctx, file());
  expect(mocks.error).toHaveBeenLastCalledWith(
    expect.objectContaining({
      description: "The selected Figma page has no supported layers.",
    }),
  );
  expect(mocks.uploadImages).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
});

it("does not import into a read-only or protected project", async () => {
  vi.mocked(ctx.canEditProject).mockReturnValueOnce(false);
  await importFigmaFile(ctx, file());
  vi.mocked(ctx.canEditBranch).mockReturnValueOnce(false);
  await importFigmaFile(ctx, file());
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
});

it("does not import into a historical revision", async () => {
  ctx.isAtTip = false;
  await importFigmaFile(ctx, file());
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
});

it("restores canvas navigation when insertion rolls back", async () => {
  mocks.insert.mockImplementationOnce(async () => {
    Object.defineProperty(ctx, "currentArena", {
      value: {},
      configurable: true,
    });
    throw new Error("Could not convert layer");
  });
  const previous = ctx.currentArena;
  await importFigmaFile(ctx, file());
  expect(ctx.switchToArena).toHaveBeenCalledWith(previous);
  expect(mocks.error).toHaveBeenCalledOnce();
  expect(mocks.info).not.toHaveBeenCalled();
  Object.defineProperty(ctx, "currentArena", {
    value: null,
    configurable: true,
  });
});

it("bootstraps cross-origin fig-file workers through a same-origin blob and revokes it", async () => {
  const createObjectURL = vi.fn(() => "blob:http://localhost/fig-worker");
  const revokeObjectURL = vi.fn();
  const BaseURL = URL;
  vi.stubGlobal(
    "URL",
    class extends BaseURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
      constructor(input: string | URL, base?: string | URL) {
        super(
          input,
          typeof input === "string" && input.endsWith(".worker.ts")
            ? "https://studio.example/"
            : base,
        );
      }
    },
  );
  const workerCalls: unknown[][] = [];
  vi.stubGlobal(
    "Worker",
    class {
      onerror?: (event: unknown) => void;
      onmessageerror?: () => void;
      terminate = mocks.terminate;
      constructor(...args: unknown[]) {
        workerCalls.push(args);
        mocks.worker = this;
      }
    },
  );
  await importFigmaFile(ctx, file());
  expect(mocks.error).not.toHaveBeenCalled();
  expect(workerCalls).toEqual([
    ["blob:http://localhost/fig-worker", { type: "classic" }],
  ]);
  expect(revokeObjectURL).toHaveBeenCalledWith(
    "blob:http://localhost/fig-worker",
  );
});
