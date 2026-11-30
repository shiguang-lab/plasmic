import { unbundlePkgVersion } from "@/wab/server/db/DbBundleLoader";
import type { DbMgr } from "@/wab/server/db/DbMgr";
import { getPublishedTemplateVersion } from "@/wab/server/db/published-template";
import { DesignTemplate } from "@/wab/server/entities/CustomEntities";
import { Project } from "@/wab/server/entities/Entities";
import { BadRequestError } from "@/wab/shared/ApiErrors/errors";
import type { ProjectId } from "@/wab/shared/ApiSchema";
import { getArenaFrames } from "@/wab/shared/Arenas";
import { Bundler } from "@/wab/shared/bundler";
import { ensure } from "@/wab/shared/common";
import {
  getComponentDisplayName,
  isCodeComponent,
  isContextCodeComponent,
  isFrameComponent,
  isPageComponent,
} from "@/wab/shared/core/components";
import { flattenTpls } from "@/wab/shared/core/tpls";
import { tryExtractJson } from "@/wab/shared/core/exprs";
import { tryGetBaseVariantSetting } from "@/wab/shared/Variants";
import {
  type Component,
  type Site,
  isKnownRawText,
  isKnownTplComponent,
  isKnownTplTag,
} from "@/wab/shared/model/classes";
import type {
  ApiDesignTemplate,
  TemplateFrameSize,
  TemplateReferenceItem,
  TemplateReferenceResponse,
  TemplateSearchMatch,
  TemplateSearchRequest,
  TemplateSearchResponse,
} from "@/wab/shared/template-center";
import { buildComponentResource } from "@/wab/shared/web-exporter/component-exporter";

const {
  ComponentVectorCache,
  fragments,
  hash,
  terms,
} = require("../component-reuse/component-reuse.cjs");
const {
  getSharedComponentEmbedding,
  getVectorCacheDirectory,
} = require("../component-reuse/shared-embedding.cjs");

const TEMPLATE_CACHE_ACCOUNT = hash("template-center-public-v1");
const MAX_TEXT_SNIPPETS = 24;
const MAX_SNIPPET_CHARS = 600;
const MOBILE_FRAME_MAX_WIDTH = 500;
export const TEMPLATE_SEMANTIC_CUTOFF = 0.68;
export const TEMPLATE_HYBRID_SEMANTIC_CUTOFF = 0.65;
const EMBEDDING_RETRY_COOLDOWN_MS = 30_000;
const COLD_START_INLINE_BUDGET_MS = 2500;

const LABEL_PROP_KEYS = new Set([
  "title",
  "label",
  "placeholder",
  "header",
  "subTitle",
  "subtitle",
  "description",
  "text",
  "heading",
  "caption",
  "okText",
  "cancelText",
  "emptyText",
  "buttonText",
  "tab",
  "name",
]);

const ITEMS_PROP_KEYS = new Set([
  "items",
  "columns",
  "tabs",
  "steps",
  "options",
  "menus",
  "routes",
  "actions",
  "fields",
]);

export type TemplateDevice = "mobile" | "desktop" | "responsive";

export interface IndexedTemplatePiece {
  text: string;
  key: string;
  vector: number[] | null;
  overview: boolean;
}

export interface IndexedTemplateItem {
  key: string;
  templateId: ProjectId;
  templateName: string;
  templateDescription: string;
  templateVersion: string;
  category: string;
  thumbnailUrl: string;
  componentUuid: string;
  name: string;
  kind: "page" | "section";
  device: TemplateDevice;
  frameSize: TemplateFrameSize | null;
  path: string | null;
  description: string;
  usedComponents: string[];
  patterns: string[];
  libraries: string[];
  termCounts: Map<string, number>;
  termLength: number;
  pieces: IndexedTemplatePiece[];
}

interface CachedTemplateSnapshot {
  fingerprint: string;
  template: ApiDesignTemplate;
  items: IndexedTemplateItem[];
}

export interface TemplateEmbeddingProvider {
  signature: string;
  directory?: string;
  encode: (
    text: string,
    options?: { signal?: AbortSignal },
  ) => Promise<number[]>;
}

export interface PublishedTemplateLoader {
  listPublished: (mgr: DbMgr) => Promise<DesignTemplate[]>;
  loadSite: (
    mgr: DbMgr,
    templateId: string,
  ) => Promise<{
    record: DesignTemplate;
    version: string;
    site: Site;
  }>;
}

function cosine(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function collectFrameSizes(site: Site): Map<string, TemplateFrameSize> {
  const sizes = new Map<string, TemplateFrameSize>();
  const arenas = [
    ...(site.pageArenas ?? []),
    ...(site.componentArenas ?? []),
    ...(site.arenas ?? []),
  ];
  for (const arena of arenas) {
    for (const frame of getArenaFrames(arena)) {
      const uuid = frame.container?.component?.uuid;
      if (!uuid || sizes.has(uuid)) {
        continue;
      }
      if (
        typeof frame.width === "number" &&
        typeof frame.height === "number" &&
        frame.width > 0 &&
        frame.height > 0
      ) {
        sizes.set(uuid, { width: frame.width, height: frame.height });
      }
    }
  }
  return sizes;
}

function inferItemDevice(
  frameSize: TemplateFrameSize | null,
  fallback: TemplateDevice,
): TemplateDevice {
  if (frameSize) {
    if (frameSize.width <= MOBILE_FRAME_MAX_WIDTH) {
      return "mobile";
    }
    if (fallback === "mobile" && frameSize.width >= 960) {
      return "desktop";
    }
  }
  return fallback;
}

function extractComponentSummary(component: Component): {
  usedComponents: string[];
  textSnippets: string[];
} {
  const used = new Set<string>();
  const snippets: string[] = [];
  const seenText = new Set<string>();
  let totalChars = 0;

  const pushSnippet = (raw: string) => {
    if (snippets.length >= MAX_TEXT_SNIPPETS || totalChars >= MAX_SNIPPET_CHARS) {
      return;
    }
    const text = raw.trim().replace(/\s+/g, " ");
    if (
      text.length < 2 ||
      text.length > 40 ||
      /^https?:\/\//i.test(text) ||
      /{{|}}/.test(text) ||
      /^\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)$/i.test(text) ||
      seenText.has(text) ||
      totalChars + text.length > MAX_SNIPPET_CHARS
    ) {
      return;
    }
    seenText.add(text);
    snippets.push(text);
    totalChars += text.length;
  };

  const collectJsonCopy = (value: unknown, depth = 0) => {
    if (
      depth > 3 ||
      snippets.length >= MAX_TEXT_SNIPPETS ||
      totalChars >= MAX_SNIPPET_CHARS
    ) {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        collectJsonCopy(item, depth + 1);
      }
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (LABEL_PROP_KEYS.has(key) && typeof item === "string") {
          pushSnippet(item);
        } else if (item && typeof item === "object") {
          collectJsonCopy(item, depth + 1);
        }
      }
    }
  };

  for (const tpl of flattenTpls(component.tplTree)) {
    if (isKnownTplComponent(tpl)) {
      const displayName = getComponentDisplayName(tpl.component) || tpl.component.name;
      if (displayName) {
        used.add(displayName);
      }
      if (tpl.component.name && tpl.component.name !== displayName) {
        used.add(tpl.component.name);
      }
      const baseSetting = tryGetBaseVariantSetting(tpl);
      for (const arg of baseSetting?.args ?? []) {
        const paramName = arg.param?.variable?.name;
        if (
          !paramName ||
          (!LABEL_PROP_KEYS.has(paramName) && !ITEMS_PROP_KEYS.has(paramName))
        ) {
          continue;
        }
        const extracted = tryExtractJson(arg.expr);
        if (typeof extracted === "string") {
          pushSnippet(extracted);
        } else if (extracted && typeof extracted === "object") {
          collectJsonCopy(extracted);
        }
      }
    } else if (isKnownTplTag(tpl)) {
      for (const setting of tpl.vsettings) {
        if (isKnownRawText(setting.text)) {
          pushSnippet(setting.text.text);
        }
      }
    }
  }
  return {
    usedComponents: [...used].sort(),
    textSnippets: snippets,
  };
}

export function deriveStructuralPatterns(
  usedComponents: string[],
  device: TemplateDevice,
  _kind: "page" | "section",
): string[] {
  const tokens = usedComponents.map((name) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, ""),
  );
  const has = (...patterns: string[]) =>
    tokens.some((token) => patterns.some((p) => token.includes(p)));

  const hasSearchForm = has("searchform");
  const hasTable = has("table");
  const hasTabs = has("tabs");
  const hasTree = has("tree");
  const hasMenu = has("menu");
  const hasSteps = has("steps", "stepper");
  const hasNonSearchForm = tokens.some(
    (token) => token.includes("form") && !token.includes("searchform"),
  );
  const hasOverlay = has("drawer", "modal", "dialog");
  const hasDescriptions = has("descriptions");
  const hasMetrics = has("statistic", "chart", "progress");
  const hasFeedback = has("result", "empty");
  const hasMobileNav = has("bottomnavigation", "tabbar", "navbar", "appbar");
  const hasCardOrList = has("card", "list");
  const hasAppShell = has("appshell");

  const derived: string[] = [];
  if (hasSearchForm && hasTable) {
    derived.push("条件筛选分页列表页 / search filter table list");
  }
  if (hasTabs && hasTable) {
    derived.push("多标签分类列表页 / tabbed table list");
  }
  if (hasTree || (hasMenu && (hasTable || hasTabs))) {
    derived.push("左侧目录右侧工作区 / catalog workspace master-detail");
  }
  if (hasSteps && hasNonSearchForm) {
    derived.push("分步流程表单 / step wizard form");
  }
  if (hasNonSearchForm && hasOverlay) {
    derived.push("抽屉弹窗表单 / drawer modal form");
  }
  if (hasNonSearchForm) {
    derived.push("信息录入编辑表单 / create edit form");
  }
  if (hasDescriptions) {
    derived.push("只读详情信息页 / record detail descriptions");
  }
  if (hasMetrics) {
    derived.push("数据概览指标看板 / dashboard overview metrics");
  }
  if (hasFeedback) {
    derived.push("结果状态反馈页 / result status feedback");
  }
  if (hasMobileNav) {
    derived.push("移动端导航页面 / mobile navigation bar");
  }
  if (device === "mobile" && hasCardOrList) {
    derived.push("移动端卡片列表页 / mobile card list");
  }
  if (hasAppShell) {
    derived.push("后台管理外壳页面 / admin app shell");
  }
  return derived;
}

function componentDescription(component: Component): string {
  const desc = isPageComponent(component)
    ? component.pageMeta?.description
    : component.codeComponentMeta?.description;
  return typeof desc === "string" ? desc.trim() : "";
}

function serializeTemplateRecord(record: DesignTemplate): ApiDesignTemplate {
  return {
    id: record.projectId,
    metadata: record.metadata,
    published: record.published,
  };
}

export function extractTemplateDocuments(
  record: DesignTemplate,
  version: string,
  site: Site,
  cacheKey: (text: string) => string,
): IndexedTemplateItem[] {
  const frameSizes = collectFrameSizes(site);
  const libraries =
    record.published?.libraries?.length
      ? record.published.libraries
      : [...new Set((site.projectDependencies ?? []).map((dep) => dep.name))];
  const items: IndexedTemplateItem[] = [];

  for (const component of site.components) {
    if (
      isFrameComponent(component) ||
      isContextCodeComponent(component) ||
      isCodeComponent(component)
    ) {
      continue;
    }
    const isPage = isPageComponent(component);
    const kind: "page" | "section" = isPage ? "page" : "section";
    const frameSize = frameSizes.get(component.uuid) ?? null;
    const device = inferItemDevice(frameSize, record.metadata.device);
    const description = componentDescription(component);
    const path = isPage ? component.pageMeta?.path ?? "/" : null;
    const { usedComponents, textSnippets } = extractComponentSummary(component);
    const patterns = deriveStructuralPatterns(usedComponents, device, kind);

    const overviewSection = [
      record.metadata.name,
      // Only fall back to project-level metadata description when the page/section lacks its own;
      // embedding a multi-domain library summary into every page leaks unrelated keywords and vectors.
      description ? "" : record.metadata.description,
      record.metadata.category,
      component.name,
      description,
      patterns.length ? `Patterns: ${patterns.join("; ")}` : "",
      `device: ${device}`,
      `kind: ${kind}`,
      libraries.length ? `libraries: ${libraries.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const structureSection = [
      usedComponents.length ? `Components: ${usedComponents.join(", ")}` : "",
      textSnippets.length ? `UI labels: ${textSnippets.join(" / ")}` : "",
      path ? `Route: ${path}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const sections = [overviewSection, structureSection].filter(Boolean);
    const lexicalText = [
      record.metadata.name,
      record.metadata.category,
      component.name,
      component.name,
      description,
      description,
      ...patterns,
      ...sections,
    ].join(" ");

    const termCounts = new Map<string, number>();
    let termLength = 0;
    for (const term of terms(lexicalText) as string[]) {
      termCounts.set(term, (termCounts.get(term) ?? 0) + 1);
      termLength++;
    }

    const pieceInputs = sections.flatMap((section, index) =>
      (fragments({ name: component.name, sections: [section] }, [section]) as string[]).map(
        (text) => ({
          text,
          key: cacheKey(text),
          vector: null,
          overview: index === 0,
        }),
      ),
    );

    items.push({
      key: `${record.projectId}:${component.uuid}`,
      templateId: record.projectId,
      templateName: record.metadata.name,
      templateDescription: record.metadata.description,
      templateVersion: version,
      category: record.metadata.category,
      thumbnailUrl: record.metadata.thumbnailUrl,
      componentUuid: component.uuid,
      name: component.name,
      kind,
      device,
      frameSize,
      path,
      description,
      usedComponents,
      patterns,
      libraries,
      termCounts,
      termLength,
      pieces: pieceInputs,
    });
  }

  return items;
}

export async function loadPublishedTemplateSite(mgr: DbMgr, templateId: string) {
  const { record, published, version } = await getPublishedTemplateVersion(
    mgr,
    templateId,
  );
  const projectDep = await unbundlePkgVersion(mgr, new Bundler(), version);
  const site = ensure(
    projectDep?.site,
    `Published template ${templateId}@${published.version} is missing a site`,
  );
  return { record, version: published.version, site };
}

const defaultLoader: PublishedTemplateLoader = {
  async listPublished(mgr) {
    return mgr
      .getEntMgr()
      .getRepository(DesignTemplate)
      .createQueryBuilder("template")
      .innerJoin(Project, "project", 'project.id = template."projectId"')
      .where('project."deletedAt" IS NULL AND project."isTemplate" = true')
      .andWhere("template.published IS NOT NULL")
      .orderBy('template."updatedAt"', "DESC")
      .getMany();
  },
  loadSite: loadPublishedTemplateSite,
};

export class TemplateSearchService {
  private readonly cache: InstanceType<typeof ComponentVectorCache>;
  private readonly snapshots = new Map<ProjectId, CachedTemplateSnapshot>();
  private readonly queryCache = new Map<string, number[]>();
  private readonly pendingPieces = new Map<
    string,
    { text: string; key: string }
  >();
  private items: IndexedTemplateItem[] = [];
  private templates: ApiDesignTemplate[] = [];
  private frequency = new Map<string, number>();
  private averageLength = 1;
  private syncPromise: Promise<void> | null = null;
  private backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  private embeddingRetryAfterMs = 0;
  private closed = false;

  constructor(
    private readonly directory: string = getVectorCacheDirectory(),
    private readonly embedding: TemplateEmbeddingProvider | null = getSharedComponentEmbedding(),
    private readonly loader: PublishedTemplateLoader = defaultLoader,
    private readonly retryCooldownMs: number = EMBEDDING_RETRY_COOLDOWN_MS,
  ) {
    const signature = embedding?.signature ?? "lexical-only-v1";
    this.cache = new ComponentVectorCache(directory, signature);
  }

  private canUseEmbedding(): boolean {
    return Boolean(this.embedding) && Date.now() >= this.embeddingRetryAfterMs;
  }

  private markEmbeddingFailure() {
    this.embeddingRetryAfterMs = Date.now() + this.retryCooldownMs;
  }

  private clearEmbeddingFailure() {
    this.embeddingRetryAfterMs = 0;
  }

  invalidate(templateId: string) {
    this.snapshots.delete(templateId as ProjectId);
  }

  private rebuildStats() {
    this.frequency = new Map();
    const allItems = [...this.snapshots.values()].flatMap((s) => s.items);
    this.items = allItems;
    this.averageLength =
      allItems.reduce((sum, item) => sum + item.termLength, 0) /
      Math.max(1, allItems.length);
    for (const item of allItems) {
      for (const term of item.termCounts.keys()) {
        this.frequency.set(term, (this.frequency.get(term) ?? 0) + 1);
      }
    }
  }

  private scheduleBackground() {
    if (
      this.closed ||
      this.backgroundTimer ||
      !this.canUseEmbedding() ||
      !this.pendingPieces.size
    ) {
      return;
    }
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = null;
      void this.encodePendingBatch();
    }, 5);
    this.backgroundTimer.unref?.();
  }

  async flushEmbeddings(deadlineMs?: number): Promise<void> {
    if (this.backgroundTimer) {
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = null;
    }
    while (
      !this.closed &&
      this.canUseEmbedding() &&
      this.pendingPieces.size > 0 &&
      (deadlineMs === undefined || Date.now() < deadlineMs)
    ) {
      await this.encodePendingBatch(false);
    }
    if (this.pendingPieces.size > 0) {
      this.scheduleBackground();
    }
  }

  private async encodePendingBatch(reschedule = true) {
    if (this.closed || !this.canUseEmbedding() || !this.embedding) {
      return;
    }
    const next = this.pendingPieces.entries().next().value as
      | [string, { text: string; key: string }]
      | undefined;
    if (!next) {
      return;
    }
    const [key, job] = next;
    this.pendingPieces.delete(key);
    try {
      const vector = await this.embedding.encode(job.text, {
        signal: AbortSignal.timeout(15000),
      });
      this.clearEmbeddingFailure();
      const stored = await this.cache.put(TEMPLATE_CACHE_ACCOUNT, key, vector);
      for (const item of this.items) {
        for (const piece of item.pieces) {
          if (piece.key === key) {
            piece.vector = stored;
          }
        }
      }
    } catch {
      this.markEmbeddingFailure();
      this.pendingPieces.set(key, job);
      return;
    }
    if (reschedule) {
      this.scheduleBackground();
    }
  }

  async sync(mgr: DbMgr): Promise<void> {
    if (this.syncPromise) {
      return this.syncPromise;
    }
    this.syncPromise = this.doSync(mgr).finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  private async doSync(mgr: DbMgr): Promise<void> {
    const records = await this.loader.listPublished(mgr);
    const activeIds = new Set(records.map((r) => r.projectId));
    let changed = false;

    for (const existingId of [...this.snapshots.keys()]) {
      if (!activeIds.has(existingId)) {
        this.snapshots.delete(existingId);
        changed = true;
      }
    }

    const orderedTemplates: ApiDesignTemplate[] = [];
    for (const record of records) {
      if (!record.published) {
        continue;
      }
      orderedTemplates.push(serializeTemplateRecord(record));
      const fingerprint = hash(
        JSON.stringify([
          record.projectId,
          record.published.version,
          record.metadata,
        ]),
      );
      const cached = this.snapshots.get(record.projectId);
      if (cached && cached.fingerprint === fingerprint) {
        continue;
      }
      const loaded = await this.loader.loadSite(mgr, record.projectId);
      const items = extractTemplateDocuments(
        loaded.record,
        loaded.version,
        loaded.site,
        (text: string) => this.cache.key(text),
      );
      for (const item of items) {
        for (const piece of item.pieces) {
          const vector = await this.cache.get(TEMPLATE_CACHE_ACCOUNT, piece.key);
          if (vector) {
            piece.vector = vector;
          } else if (this.embedding) {
            this.pendingPieces.set(piece.key, {
              text: piece.text,
              key: piece.key,
            });
          }
        }
      }
      this.snapshots.set(record.projectId, {
        fingerprint,
        template: serializeTemplateRecord(loaded.record),
        items,
      });
      changed = true;
    }

    this.templates = orderedTemplates;
    if (changed || this.items.length === 0) {
      this.rebuildStats();
    }
    this.scheduleBackground();
  }

  private matchesFilters(
    item: IndexedTemplateItem,
    input: TemplateSearchRequest,
  ): boolean {
    if (input.kind && item.kind !== input.kind) {
      return false;
    }
    if (input.device) {
      if (input.device === "mobile") {
        if (item.device !== "mobile" && item.device !== "responsive") {
          return false;
        }
      } else if (input.device === "desktop") {
        if (item.device !== "desktop" && item.device !== "responsive") {
          return false;
        }
      } else if (item.device !== "responsive") {
        return false;
      }
    }
    if (
      input.category !== undefined &&
      item.category.toLowerCase() !== input.category.trim().toLowerCase()
    ) {
      return false;
    }
    return true;
  }

  private templateMatchesFilters(
    template: ApiDesignTemplate,
    input: TemplateSearchRequest,
  ): boolean {
    if (input.kind && template.metadata.kind !== input.kind) {
      return false;
    }
    if (input.device) {
      if (input.device === "mobile") {
        if (
          template.metadata.device !== "mobile" &&
          template.metadata.device !== "responsive"
        ) {
          return false;
        }
      } else if (input.device === "desktop") {
        if (
          template.metadata.device !== "desktop" &&
          template.metadata.device !== "responsive"
        ) {
          return false;
        }
      } else if (template.metadata.device !== "responsive") {
        return false;
      }
    }
    if (
      input.category !== undefined &&
      template.metadata.category.toLowerCase() !== input.category.trim().toLowerCase()
    ) {
      return false;
    }
    return true;
  }

  async search(
    mgr: DbMgr,
    input: TemplateSearchRequest,
    signal?: AbortSignal,
  ): Promise<TemplateSearchResponse> {
    await this.sync(mgr);
    const queryText = input.query?.trim() ?? "";
    const limit = Math.min(Math.max(input.limit ?? 12, 1), 30);
    const requestedLibs = (input.libraries ?? [])
      .map((lib) => lib.trim().toLowerCase())
      .filter(Boolean);

    let indexedCount = this.items.filter(
      (item) => item.pieces.length > 0 && item.pieces.every((p) => p.vector !== null),
    ).length;

    if (
      queryText &&
      this.canUseEmbedding() &&
      this.pendingPieces.size > 0 &&
      indexedCount === 0
    ) {
      await this.flushEmbeddings(Date.now() + COLD_START_INLINE_BUDGET_MS);
      indexedCount = this.items.filter(
        (item) => item.pieces.length > 0 && item.pieces.every((p) => p.vector !== null),
      ).length;
    }

    let queryVector: number[] | undefined;
    if (queryText && this.embedding && this.canUseEmbedding() && indexedCount > 0) {
      if (this.queryCache.has(queryText)) {
        queryVector = this.queryCache.get(queryText);
      } else {
        try {
          queryVector = await this.embedding.encode(
            `task: search result | query: ${queryText}`,
            { signal: signal ?? AbortSignal.timeout(5000) },
          );
          this.clearEmbeddingFailure();
          this.queryCache.set(queryText, queryVector);
          if (this.queryCache.size > 128) {
            const oldest = this.queryCache.keys().next().value;
            if (oldest !== undefined) {
              this.queryCache.delete(oldest);
            }
          }
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
          this.markEmbeddingFailure();
        }
      }
    }

    const candidates = this.items.filter((item) =>
      this.matchesFilters(item, input),
    );
    const queryTerms = queryText
      ? ([...new Set(terms(queryText))] as string[])
      : [];

    const scored = candidates.map((item) => {
      let keywordScore = 0;
      if (queryTerms.length) {
        for (const term of queryTerms) {
          const count = item.termCounts.get(term) ?? 0;
          if (!count) {
            continue;
          }
          const freq = this.frequency.get(term) ?? 0;
          const idf = Math.log(
            1 + (this.items.length - freq + 0.5) / (freq + 0.5),
          );
          keywordScore +=
            (idf * count * 2.2) /
            (count + 1.2 * (0.25 + (0.75 * item.termLength) / (this.averageLength || 1)));
        }
        // Boost exact substring match on Chinese/English names or descriptions
        const lowerQuery = queryText.toLowerCase();
        const hay = `${item.templateName}\n${item.name}\n${item.description}`.toLowerCase();
        if (hay.includes(lowerQuery)) {
          keywordScore += 2.0;
        }
      }

      let similarity: number | null = null;
      if (queryVector) {
        for (const piece of item.pieces) {
          if (!piece.vector) {
            continue;
          }
          const score = cosine(queryVector, piece.vector);
          if (similarity === null || score > similarity) {
            similarity = score;
          }
        }
      }

      const libMatches = requestedLibs.length
        ? item.libraries.filter((lib) =>
            requestedLibs.some((req) => lib.toLowerCase().includes(req)),
          ).length
        : 0;
      const exactDeviceBoost =
        input.device && item.device === input.device ? 0.002 : 0;
      const libraryBoost = libMatches > 0 ? 0.003 * libMatches : 0;

      return {
        item,
        keywordScore,
        similarity,
        exactDeviceBoost,
        libraryBoost,
      };
    });

    const lexicalRanked = scored
      .filter((r) => r.keywordScore > 0)
      .sort((a, b) => b.keywordScore - a.keywordScore);
    const semanticRanked = scored
      .filter((r) => r.similarity !== null)
      .sort((a, b) => (b.similarity ?? -1) - (a.similarity ?? -1));

    const toMatch = (
      item: IndexedTemplateItem,
      similarity: number | null,
      keywordScore: number,
      rankScore: number,
      matchedBy: Array<"keyword" | "embedding">,
    ): TemplateSearchMatch => ({
      templateId: item.templateId,
      templateName: item.templateName,
      templateDescription: item.templateDescription,
      templateVersion: item.templateVersion,
      category: item.category,
      thumbnailUrl: item.thumbnailUrl,
      componentUuid: item.componentUuid,
      name: item.name,
      kind: item.kind,
      device: item.device,
      frameSize: item.frameSize,
      path: item.path,
      description: item.description,
      usedComponents: item.usedComponents,
      ...(item.patterns.length ? { patterns: item.patterns } : {}),
      libraries: item.libraries,
      similarity,
      keywordScore,
      rankScore,
      matchedBy,
    });

    const matches: TemplateSearchMatch[] = scored
      .map((row) => {
        const lexIdx = lexicalRanked.indexOf(row);
        const semIdx = semanticRanked.indexOf(row);
        const hasLexical = row.keywordScore > 0;
        const semanticThreshold = hasLexical
          ? TEMPLATE_HYBRID_SEMANTIC_CUTOFF
          : TEMPLATE_SEMANTIC_CUTOFF;
        const hasSemantic =
          row.similarity !== null && row.similarity >= semanticThreshold;
        let rankScore = row.exactDeviceBoost + row.libraryBoost;
        if (queryText) {
          if (lexIdx !== -1) {
            rankScore += 1 / (60 + lexIdx + 1);
          }
          if (semIdx !== -1 && hasSemantic) {
            rankScore += 1 / (60 + semIdx + 1);
          }
        } else {
          rankScore += row.item.kind === "page" ? 0.001 : 0;
        }
        const matchedBy: Array<"keyword" | "embedding"> = [];
        if (hasLexical) {
          matchedBy.push("keyword");
        }
        if (hasSemantic) {
          matchedBy.push("embedding");
        }
        return {
          row,
          rankScore,
          matchedBy,
        };
      })
      .filter(({ matchedBy }) => {
        if (!queryText) {
          return true;
        }
        return matchedBy.length > 0;
      })
      .sort((a, b) => b.rankScore - a.rankScore)
      .slice(0, limit)
      .map(({ row, rankScore, matchedBy }) =>
        toMatch(
          row.item,
          row.similarity,
          row.keywordScore,
          rankScore,
          matchedBy,
        ),
      );

    const fallbackMatches: TemplateSearchMatch[] =
      queryText && matches.length === 0 && scored.length > 0
        ? [...scored]
            .sort(
              (a, b) =>
                (b.similarity ?? -1) - (a.similarity ?? -1) ||
                b.exactDeviceBoost +
                  b.libraryBoost -
                  (a.exactDeviceBoost + a.libraryBoost) ||
                (a.item.kind === "page" ? -1 : 1) -
                  (b.item.kind === "page" ? -1 : 1),
            )
            .slice(0, Math.min(limit, 5))
            .map((row) =>
              toMatch(
                row.item,
                row.similarity,
                row.keywordScore,
                row.exactDeviceBoost + row.libraryBoost,
                [],
              ),
            )
        : [];

    const filteredTemplates = this.templates.filter((t) =>
      this.templateMatchesFilters(t, input),
    );
    const status: TemplateSearchResponse["status"] =
      !this.canUseEmbedding()
        ? "lexical-only"
        : indexedCount < this.items.length
          ? "indexing"
          : "completed";

    return {
      status,
      indexed: indexedCount,
      total: this.items.length,
      matches,
      ...(fallbackMatches.length ? { fallbackMatches } : {}),
      templates: filteredTemplates,
    };
  }

  async readReference(
    mgr: DbMgr,
    templateId: string,
    opts: { componentUuids?: string[]; names?: string[] } = {},
  ): Promise<TemplateReferenceResponse> {
    const { record, version, site } = await this.loader.loadSite(
      mgr,
      templateId,
    );
    const frameSizes = collectFrameSizes(site);
    const libraries =
      record.published?.libraries?.length
        ? record.published.libraries
        : [...new Set((site.projectDependencies ?? []).map((dep) => dep.name))];
    const requestedUuids = new Set(
      (opts.componentUuids ?? []).map((s) => s.trim()).filter(Boolean),
    );
    const requestedNames = new Set(
      (opts.names ?? []).map((s) => s.trim()).filter(Boolean),
    );
    const includeFullModels = requestedUuids.size > 0 || requestedNames.size > 0;

    if (includeFullModels) {
      const available = site.components.filter(
        (c) =>
          !isFrameComponent(c) &&
          !isContextCodeComponent(c) &&
          !isCodeComponent(c),
      );
      const matched = available.filter(
        (c) => requestedUuids.has(c.uuid) || requestedNames.has(c.name),
      );
      if (!matched.length) {
        throw new BadRequestError(
          `Requested template page/section not found in ${templateId}`,
        );
      }
    }

    const pages: TemplateReferenceItem[] = [];
    const sections: TemplateReferenceItem[] = [];

    for (const component of site.components) {
      if (
        isFrameComponent(component) ||
        isContextCodeComponent(component) ||
        isCodeComponent(component)
      ) {
        continue;
      }
      const isSelected =
        !includeFullModels ||
        requestedUuids.has(component.uuid) ||
        requestedNames.has(component.name);
      if (includeFullModels && !isSelected) {
        continue;
      }
      const isPage = isPageComponent(component);
      const frameSize = frameSizes.get(component.uuid) ?? null;
      const device = inferItemDevice(frameSize, record.metadata.device);
      const { usedComponents } = extractComponentSummary(component);

      const base: TemplateReferenceItem = {
        uuid: component.uuid,
        name: component.name,
        type: isPage ? "page" : "component",
        path: isPage ? component.pageMeta?.path ?? "/" : null,
        description: componentDescription(component),
        device,
        frameSize,
        usedComponents,
      };

      if (includeFullModels) {
        const exported = buildComponentResource(component, {
          site,
          depth: Infinity,
          omitTree: false,
        });
        base.baseVariantTplTree = exported.baseVariantTplTree;
        base.props = exported.props;
        base.states = exported.states;
        base.interactions = exported.interactions;
        base.variants = exported.variants;
        base.variantGroups = exported.variantGroups;
        if (exported.pageMeta) {
          base.pageMeta = exported.pageMeta as Record<string, unknown>;
        }
      }

      if (isPage) {
        pages.push(base);
      } else {
        sections.push(base);
      }
    }

    return {
      templateId: record.projectId,
      name: record.metadata.name,
      description: record.metadata.description,
      version: ensure(version, "Published template version required"),
      kind: record.metadata.kind,
      device: record.metadata.device,
      category: record.metadata.category,
      thumbnailUrl: record.metadata.thumbnailUrl,
      libraries,
      pages,
      sections,
    };
  }

  close() {
    this.closed = true;
    if (this.backgroundTimer) {
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = null;
    }
  }
}
