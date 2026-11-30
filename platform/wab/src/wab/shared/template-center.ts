import type { ProjectId } from "@/wab/shared/ApiSchema";

export interface TemplateMetadata {
  name: string;
  description: string;
  kind: "page" | "section";
  device: "mobile" | "desktop" | "responsive";
  category: string;
  thumbnailUrl: string;
}

export interface TemplatePublication {
  version: string;
  publishedAt: string;
  previewUrl: string;
  libraries: string[];
}

export interface ApiDesignTemplate {
  id: ProjectId;
  metadata: TemplateMetadata;
  published: TemplatePublication | null;
  updatedAt?: string;
}

export interface TemplateCenterResponse {
  templates: ApiDesignTemplate[];
  canManage: boolean;
}

export interface TemplateFrameSize {
  width: number;
  height: number;
}

export interface TemplateSearchRequest {
  query?: string;
  kind?: "page" | "section";
  device?: "mobile" | "desktop" | "responsive";
  category?: string;
  libraries?: string[];
  limit?: number;
}

export interface TemplateSearchMatch {
  templateId: ProjectId;
  templateName: string;
  templateDescription: string;
  templateVersion: string;
  category: string;
  thumbnailUrl: string;
  componentUuid: string;
  name: string;
  kind: "page" | "section";
  device: "mobile" | "desktop" | "responsive";
  frameSize: TemplateFrameSize | null;
  path: string | null;
  description: string;
  usedComponents: string[];
  patterns?: string[];
  libraries: string[];
  similarity: number | null;
  keywordScore: number;
  rankScore: number;
  matchedBy: Array<"keyword" | "embedding">;
}

export interface TemplateSearchResponse {
  status: "completed" | "indexing" | "lexical-only";
  indexed: number;
  total: number;
  matches: TemplateSearchMatch[];
  fallbackMatches?: TemplateSearchMatch[];
  templates: ApiDesignTemplate[];
}

export interface TemplateReferenceItem {
  uuid: string;
  name: string;
  type: "page" | "component";
  path: string | null;
  description: string;
  device: "mobile" | "desktop" | "responsive";
  frameSize: TemplateFrameSize | null;
  usedComponents: string[];
  baseVariantTplTree?: string;
  props?: unknown[];
  states?: unknown[];
  interactions?: unknown[];
  variants?: unknown[];
  variantGroups?: unknown[];
  pageMeta?: Record<string, unknown>;
}

export interface TemplateReferenceResponse {
  templateId: ProjectId;
  name: string;
  description: string;
  version: string;
  kind: "page" | "section";
  device: "mobile" | "desktop" | "responsive";
  category: string;
  thumbnailUrl: string;
  libraries: string[];
  pages: TemplateReferenceItem[];
  sections: TemplateReferenceItem[];
}
