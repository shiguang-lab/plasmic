import {
  extractTemplateDocuments,
  loadPublishedTemplateSite,
  TEMPLATE_HYBRID_SEMANTIC_CUTOFF,
  TEMPLATE_SEMANTIC_CUTOFF,
  TemplateSearchService,
} from "@/wab/server/template-center/template-search";
import { getLastBundleVersion } from "@/wab/server/db/BundleMigrator";
import * as publishedTemplate from "@/wab/server/db/published-template";
import { Bundler } from "@/wab/shared/bundler";
import { ComponentType } from "@/wab/shared/core/components";
import { mkParam } from "@/wab/shared/core/lang";
import { createSite } from "@/wab/shared/core/sites";
import { TplMgr } from "@/wab/shared/TplMgr";
import { getArenaFrames } from "@/wab/shared/Arenas";
import { mkTplComponent, mkTplTag, TplTagType } from "@/wab/shared/core/tpls";
import { ensureVariantSetting, getBaseVariant } from "@/wab/shared/Variants";
import { typeFactory } from "@/wab/shared/model/model-util";
import {
  CustomCode,
  ProjectDependency,
  RawText,
  TemplatedString,
} from "@/wab/shared/model/classes";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "template-search-test-"));
  tempDirs.push(dir);
  return dir;
}

function buildMockTemplates() {
  const pcSite = createSite();
  const pcTplMgr = new TplMgr({ site: pcSite });
  const listPage = pcTplMgr.addComponent({
    type: ComponentType.Page,
    name: "订单查询列表",
    pageMeta: {
      path: "/orders",
      description: "订单条件筛选查询与分页表格列表，支持状态标签切换与导出",
    },
  });
  const listText = mkTplTag("div", [], { type: TplTagType.Text });
  ensureVariantSetting(listText, [getBaseVariant(listPage)]).text = new RawText({
    text: "订单编号",
    markers: [],
  });
  (listPage.tplTree as any).children.push(listText);

  const detailPage = pcTplMgr.addComponent({
    type: ComponentType.Page,
    name: "客户详情页",
    pageMeta: {
      path: "/customers/[id]",
      description: "展示客户基础资料、风控评分卡及关联借款记录",
    },
  });

  const filterSection = pcTplMgr.addComponent({
    type: ComponentType.Plain,
    name: "SearchTableSection",
  });
  filterSection.codeComponentMeta = {
    description: "筛选表单与分页表格区块",
  } as any;

  for (const arena of pcSite.pageArenas) {
    for (const frame of getArenaFrames(arena)) {
      frame.width = 1440;
      frame.height = 1024;
    }
  }

  const mobileSite = createSite();
  const mobileTplMgr = new TplMgr({ site: mobileSite });
  const loanProgressPage = mobileTplMgr.addComponent({
    type: ComponentType.Page,
    name: "借款审批进度",
    pageMeta: {
      path: "/loan-progress",
      description: "移动端借款申请进度步骤条、放款金额卡片与还款计划入口",
    },
  });
  const stepText = mkTplTag("div", [], { type: TplTagType.Text });
  ensureVariantSetting(stepText, [getBaseVariant(loanProgressPage)]).text =
    new RawText({ text: "放款进度", markers: [] });
  (loanProgressPage.tplTree as any).children.push(stepText);

  for (const arena of mobileSite.pageArenas) {
    for (const frame of getArenaFrames(arena)) {
      frame.width = 390;
      frame.height = 844;
    }
  }

  const pcRecord: any = {
    projectId: "pDf4kvKBxRRLAHnjbGRwGu",
    metadata: {
      name: "海外 O 端",
      description: "Overseas admin PC pages",
      kind: "page",
      device: "desktop",
      category: "Admin",
      thumbnailUrl: "https://example.com/pc.png",
    },
    published: {
      version: "1.0.0",
      publishedAt: "2026-11-28T00:00:00Z",
      previewUrl: "https://example.com/pc",
      libraries: ["@shiguang-lab/plasmic-overseas", "@shiguang-lab/plasmic-antd6"],
    },
    updatedAt: new Date(1000),
  };

  const mobileRecord: any = {
    projectId: "mobileFinanceTpl1",
    metadata: {
      name: "移动端金融组件模版",
      description: "Mobile loan and repayment pages",
      kind: "page",
      device: "mobile",
      category: "Consumer",
      thumbnailUrl: "https://example.com/mobile.png",
    },
    published: {
      version: "2.0.0",
      publishedAt: "2026-11-29T00:00:00Z",
      previewUrl: "https://example.com/mobile",
      libraries: ["@shiguang-lab/plasmic-material-ui"],
    },
    updatedAt: new Date(2000),
  };

  const sites = new Map([
    [pcRecord.projectId, { record: pcRecord, version: "1.0.0", site: pcSite }],
    [mobileRecord.projectId, { record: mobileRecord, version: "2.0.0", site: mobileSite }],
  ]);

  const records = [pcRecord, mobileRecord];

  return {
    listPage,
    detailPage,
    filterSection,
    loanProgressPage,
    loader: {
      listPublished: async () => records,
      loadSite: async (_mgr: any, id: string) => {
        const entry = sites.get(id);
        if (!entry) throw new Error("Not found: " + id);
        return entry;
      },
    },
    records,
    sites,
  };
}

function makeFakeEmbedding() {
  // Deterministic 768D unit vectors encoding semantic topics in the first 4 dims:
  // dim 0: mobile/loan/progress, dim 1: pc/order/table, dim 2: customer/detail, dim 3: generic
  const encodeVec = (text: string) => {
    const t = text.replace(/^task:\s*search result\s*\|\s*query:\s*/i, "").toLowerCase();
    const v = new Array(768).fill(0);
    v[0] = /mobile|loan|借款|进度|放款|还款|390/.test(t) ? 1 : 0.05;
    v[1] = /order|table|订单|筛选|分页|列表|search/.test(t) ? 1 : 0.05;
    v[2] = /customer|detail|客户|详情|风控/.test(t) ? 1 : 0.05;
    v[3] = 0.1;
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  };
  return {
    signature: "test-embed-v1",
    encode: async (text: string) => encodeVec(text),
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("TemplateSearchService", () => {
  it("indexes page and section level items and performs hybrid vector + lexical search across mobile and desktop", async () => {
    const dir = await makeTempDir();
    const mock = buildMockTemplates();
    const service = new TemplateSearchService(dir, makeFakeEmbedding(), mock.loader);
    try {
      await service.sync({} as any);
      await service.flushEmbeddings();

      const mobileRes = await service.search({} as any, {
        query: "mobile loan application status",
        device: "mobile",
      });
      expect(mobileRes.matches.length).toBe(1);
      expect(mobileRes.matches[0]).toMatchObject({
        templateId: "mobileFinanceTpl1",
        componentUuid: mock.loanProgressPage.uuid,
        name: "借款审批进度",
        kind: "page",
        device: "mobile",
        frameSize: { width: 390, height: 844 },
      });
      expect(mobileRes.matches[0].similarity).toBeGreaterThan(0.8);

      const desktopRes = await service.search({} as any, {
        query: "订单筛选表格列表",
        device: "desktop",
        libraries: ["antd6"],
      });
      expect(desktopRes.matches[0]).toMatchObject({
        templateId: "pDf4kvKBxRRLAHnjbGRwGu",
        componentUuid: mock.listPage.uuid,
        name: "订单查询列表",
        device: "desktop",
        frameSize: { width: 1440, height: 1024 },
      });
      expect(desktopRes.matches[0].matchedBy).toContain("keyword");

      const sectionRes = await service.search({} as any, {
        query: "筛选表单",
        kind: "section",
      });
      expect(sectionRes.matches).toHaveLength(1);
      expect(sectionRes.matches[0].componentUuid).toBe(mock.filterSection.uuid);
    } finally {
      service.close();
    }
  });

  it("gracefully degrades to lexical-only search when embedding runtime is unavailable", async () => {
    const dir = await makeTempDir();
    const mock = buildMockTemplates();
    const failingEmbedding = {
      signature: "broken-embed",
      encode: async () => {
        throw new Error("Model binary missing");
      },
    };
    const service = new TemplateSearchService(dir, failingEmbedding, mock.loader);
    try {
      await service.sync({} as any);
      await service.flushEmbeddings();

      const res = await service.search({} as any, {
        query: "借款进度",
        device: "mobile",
      });
      expect(res.status).toBe("lexical-only");
      expect(res.matches[0].name).toBe("借款审批进度");
      expect(res.matches[0].similarity).toBeNull();
      expect(res.matches[0].matchedBy).toEqual(["keyword"]);
    } finally {
      service.close();
    }
  });

  it("reads template directory and full page models without studio navigation", async () => {
    const dir = await makeTempDir();
    const mock = buildMockTemplates();
    const service = new TemplateSearchService(dir, null, mock.loader);
    try {
      const directory = await service.readReference(
        {} as any,
        "pDf4kvKBxRRLAHnjbGRwGu",
      );
      expect(directory.templateId).toBe("pDf4kvKBxRRLAHnjbGRwGu");
      expect(directory.version).toBe("1.0.0");
      expect(directory.pages.map((p) => p.name)).toEqual([
        "订单查询列表",
        "客户详情页",
      ]);
      expect(directory.pages[0].baseVariantTplTree).toBeUndefined();
      expect(directory.sections.map((s) => s.name)).toEqual(["SearchTableSection"]);

      const full = await service.readReference(
        {} as any,
        "pDf4kvKBxRRLAHnjbGRwGu",
        { componentUuids: [mock.listPage.uuid] },
      );
      expect(full.pages).toHaveLength(1);
      expect(full.pages[0].baseVariantTplTree).toContain("订单编号");
      expect(full.pages[0].frameSize).toEqual({ width: 1440, height: 1024 });
      expect(full.sections).toHaveLength(0);

      await expect(
        service.readReference({} as any, "pDf4kvKBxRRLAHnjbGRwGu", {
          names: ["不存在的页面"],
        }),
      ).rejects.toThrow(/not found/);
    } finally {
      service.close();
    }
  });

  it("unbundles real PkgVersion ProjectDependency bundles via loadPublishedTemplateSite", async () => {
    const site = createSite();
    const tplMgr = new TplMgr({ site });
    tplMgr.addComponent({
      type: ComponentType.Page,
      name: "移动端首页",
      pageMeta: { path: "/home", description: "真实 PkgVersion 解包测试页" },
    });
    const dep = new ProjectDependency({
      uuid: "dep-uuid-1",
      pkgId: "pkg-1",
      projectId: "tpl-real-1",
      version: "1.0.0",
      name: "移动端模版",
      site,
    });
    const bundler = new Bundler();
    const bundle = bundler.bundle(
      dep,
      "tpl-real-1",
      await getLastBundleVersion(),
    );
    const record: any = {
      projectId: "tpl-real-1",
      metadata: {
        name: "移动端模版",
        description: "Mobile template",
        kind: "page",
        device: "mobile",
        category: "Consumer",
        thumbnailUrl: "",
      },
      published: {
        version: "1.0.0",
        publishedAt: "2026-11-30T00:00:00Z",
        previewUrl: "",
        libraries: [],
      },
    };
    const spy = vi
      .spyOn(publishedTemplate, "getPublishedTemplateVersion")
      .mockResolvedValue({
        record,
        published: record.published,
        version: {
          id: "pkg-ver-1",
          pkgId: "pkg-1",
          version: "1.0.0",
          model: JSON.stringify(bundle),
          branchId: null,
        } as any,
      });
    try {
      const loaded = await loadPublishedTemplateSite({} as any, "tpl-real-1");
      expect(loaded.version).toBe("1.0.0");
      expect(loaded.site.components.some((c) => c.name === "移动端首页")).toBe(
        true,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("enforces 0.68/0.65 semantic cutoffs, warms cold-start searches inline, and retries after cooldown", async () => {
    const dir = await makeTempDir();
    const mock = buildMockTemplates();
    const unit = (x: number, y: number) => {
      const v = new Array(768).fill(0);
      v[0] = x;
      v[1] = y;
      return v;
    };
    // Build vectors with exact cosine similarities relative to query = unit(1, 0):
    // - 0.55 (< 0.68) for unrelated items
    // - 0.66 (>= 0.65 hybrid, < 0.68 pure semantic) for customer detail
    // - 0.75 (>= 0.68) for order list
    let shouldFail = false;
    const controlledEmbedding = {
      signature: "cutoff-embed-v1",
      encode: async (text: string) => {
        if (shouldFail) {
          throw new Error("Temporary runtime timeout");
        }
        const t = text.replace(/^task:\s*search result\s*\|\s*query:\s*/i, "");
        if (/unrelated-probe/.test(t)) return unit(1, 0);
        if (/客户详情/.test(t)) return unit(0.66, Math.sqrt(1 - 0.66 * 0.66));
        if (/订单查询/.test(t)) return unit(0.75, Math.sqrt(1 - 0.75 * 0.75));
        return unit(0.55, Math.sqrt(1 - 0.55 * 0.55));
      },
    };
    const service = new TemplateSearchService(
      dir,
      controlledEmbedding,
      mock.loader,
      20,
    );
    try {
      // Cold-start search without prior sync/flush warms embeddings inline.
      const probe = await service.search({} as any, {
        query: "unrelated-probe",
      });
      expect(probe.status).toBe("completed");
      // 0.75 passes 0.68 cutoff; 0.66 without lexical overlap and 0.55 are excluded.
      expect(probe.matches.map((m) => m.name)).toEqual(["订单查询列表"]);
      expect(TEMPLATE_SEMANTIC_CUTOFF).toBe(0.68);
      expect(TEMPLATE_HYBRID_SEMANTIC_CUTOFF).toBe(0.65);

      // With lexical overlap ("客户详情"), 0.66 passes the 0.65 hybrid cutoff.
      const hybrid = await service.search({} as any, { query: "客户详情" });
      expect(hybrid.matches[0].name).toBe("客户详情页");
      expect(hybrid.matches[0].matchedBy).toEqual(["keyword", "embedding"]);

      // Transient failure puts service in lexical-only during cooldown, then recovers.
      shouldFail = true;
      const degraded = await service.search({} as any, { query: "订单" });
      expect(degraded.status).toBe("lexical-only");

      shouldFail = false;
      await new Promise((r) => setTimeout(r, 30));
      const recovered = await service.search({} as any, {
        query: "unrelated-probe-2",
      });
      expect(recovered.status).toBe("completed");
    } finally {
      service.close();
    }
  });

  it("extracts TplComponent prop copy, derives bilingual structural patterns, and returns fallbackMatches on empty hits", async () => {
    const dir = await makeTempDir();
    const site = createSite();
    const tplMgr = new TplMgr({ site });

    const searchFormComp = tplMgr.addComponent({
      type: ComponentType.Plain,
      name: "plasmic-overseas-search-form",
    });
    const tableComp = tplMgr.addComponent({
      type: ComponentType.Plain,
      name: "plasmic-antd6-table",
    });
    tableComp.params.push(
      mkParam({
        name: "columns",
        type: typeFactory.any(),
        paramType: "prop",
      }),
    );
    const formItemComp = tplMgr.addComponent({
      type: ComponentType.Plain,
      name: "plasmic-antd6-form-item",
    });
    formItemComp.params.push(
      mkParam({
        name: "label",
        type: typeFactory.text(),
        paramType: "prop",
      }),
    );

    const genericPage = tplMgr.addComponent({
      type: ComponentType.Page,
      name: "Page1",
      pageMeta: { path: "/generic", description: "" },
    });
    const baseVar = getBaseVariant(genericPage);
    const searchFormTpl = mkTplComponent(searchFormComp, baseVar);
    const tableTpl = mkTplComponent(tableComp, baseVar, {
      columns: new CustomCode({
        code: JSON.stringify([
          { title: "订单编号", dataIndex: "orderNo" },
          { title: "审批状态", dataIndex: "status" },
        ]),
        fallback: null,
      }),
    });
    const formItemTpl = mkTplComponent(formItemComp, baseVar, {
      label: new TemplatedString({ text: ["借款金额"] }),
    });
    (genericPage.tplTree as any).children.push(
      searchFormTpl,
      tableTpl,
      formItemTpl,
    );

    const record: any = {
      projectId: "tpl-props-1",
      metadata: {
        name: "通用模板",
        description: "",
        kind: "page",
        device: "desktop",
        category: "Admin",
        thumbnailUrl: "",
      },
      published: {
        version: "1.0.0",
        publishedAt: "2026-11-30T00:00:00Z",
        previewUrl: "",
        libraries: ["@shiguang-lab/plasmic-overseas"],
      },
    };

    const docs = extractTemplateDocuments(
      record,
      "1.0.0",
      site,
      (t) => t,
    );
    const pageDoc = docs.find((d) => d.componentUuid === genericPage.uuid)!;
    expect(pageDoc.patterns).toContain(
      "条件筛选分页列表页 / search filter table list",
    );
    expect(pageDoc.pieces.map((p) => p.text).join("\n")).toContain("订单编号");
    expect(pageDoc.pieces.map((p) => p.text).join("\n")).toContain("审批状态");
    expect(pageDoc.pieces.map((p) => p.text).join("\n")).toContain("借款金额");

    const mobileMock = buildMockTemplates();
    const service = new TemplateSearchService(
      dir,
      null,
      {
        listPublished: async () => [record, mobileMock.records[1]],
        loadSite: async (_mgr, id) =>
          id === "tpl-props-1"
            ? { record, version: "1.0.0", site }
            : mobileMock.loader.loadSite(_mgr, id),
      },
    );
    try {
      const byColumn = await service.search({} as any, {
        query: "订单编号",
        device: "desktop",
      });
      expect(byColumn.matches[0].componentUuid).toBe(genericPage.uuid);
      expect(byColumn.matches[0].patterns).toContain(
        "条件筛选分页列表页 / search filter table list",
      );

      const byPattern = await service.search({} as any, {
        query: "筛选列表",
        device: "desktop",
      });
      expect(byPattern.matches[0].componentUuid).toBe(genericPage.uuid);

      // Query with zero matches under mobile still returns fallbackMatches for mobile templates.
      const mobileMiss = await service.search({} as any, {
        query: "完全不匹配的冷门词汇",
        device: "mobile",
      });
      expect(mobileMiss.matches).toEqual([]);
      expect(mobileMiss.fallbackMatches).toHaveLength(1);
      expect(mobileMiss.fallbackMatches![0]).toMatchObject({
        templateId: "mobileFinanceTpl1",
        name: "借款审批进度",
        device: "mobile",
        matchedBy: [],
      });
    } finally {
      service.close();
    }
  });

  it("does not leak multi-domain project description into pages that have their own description", async () => {
    const dir = await makeTempDir();
    const site = createSite();
    const tplMgr = new TplMgr({ site });
    const loanPage = tplMgr.addComponent({
      type: ComponentType.Page,
      name: "信贷-借款试算",
      pageMeta: {
        path: "/calculator",
        description: "移动端借款试算与分期计算器页，包含额度滑块与3/6/12期分期切换。",
      },
    });
    const bankPage = tplMgr.addComponent({
      type: ComponentType.Page,
      name: "金融-轻盈·交易回单",
      pageMeta: {
        path: "/finance/receipt",
        description: "移动端银行转账交易回单详情页，展示收款人与付款方式明细。",
      },
    });
    const blankPage = tplMgr.addComponent({
      type: ComponentType.Page,
      name: "未命名概览页",
      pageMeta: {
        path: "/overview",
        description: "",
      },
    });
    for (const arena of site.pageArenas) {
      for (const frame of getArenaFrames(arena)) {
        frame.width = 390;
        frame.height = 844;
      }
    }

    const record: any = {
      projectId: "multi-domain-mui",
      metadata: {
        name: "Material UI",
        description: "综合模板库，涵盖消费信贷借款试算以及数字银行钱包转账、交易回单与预算分析。",
        kind: "page",
        device: "mobile",
        category: "移动端",
        thumbnailUrl: "",
      },
      published: {
        version: "2.1.1",
        publishedAt: "2026-11-30T00:00:00Z",
        previewUrl: "",
        libraries: ["material-ui"],
      },
    };

    const docs = extractTemplateDocuments(record, "2.1.1", site, (t) => t);
    const loanDoc = docs.find((d) => d.componentUuid === loanPage.uuid)!;
    const bankDoc = docs.find((d) => d.componentUuid === bankPage.uuid)!;
    const blankDoc = docs.find((d) => d.componentUuid === blankPage.uuid)!;

    expect(loanDoc.pieces[0].text).not.toContain("银行钱包转账");
    expect(loanDoc.termCounts.get("转账")).toBeUndefined();
    expect(loanDoc.termCounts.get("回单")).toBeUndefined();
    expect(bankDoc.pieces[0].text).toContain("交易回单");
    // Pages lacking their own description still fall back to project-level metadata.description.
    expect(blankDoc.pieces[0].text).toContain("数字银行钱包");

    const service = new TemplateSearchService(dir, null, {
      listPublished: async () => [record],
      loadSite: async () => ({ record, version: "2.1.1", site }),
    });
    try {
      const bankSearch = await service.search({} as any, {
        query: "银行 转账 交易回单",
        device: "mobile",
      });
      const uuids = bankSearch.matches.map((m) => m.componentUuid);
      expect(uuids[0]).toBe(bankPage.uuid);
      expect(uuids).not.toContain(loanPage.uuid);
    } finally {
      service.close();
    }
  });
});
