/**
 * Django IntelliGo Type Definitions
 * Merged from DjangoIntelliGo2
 */

export interface DjangoApp {
  name: string;
  path: string;
  urlsPath?: string;
  modelsPath?: string;
  viewsPath?: string;
  templatesPath?: string;
  staticPath?: string;
}

export interface UrlPattern {
  pattern: string;
  name?: string;
  view?: string;
  namespace?: string;
  include?: string;
  filePath: string;
  lineNumber: number;
  app?: string;
}

export interface DjangoModel {
  name: string;
  app: string;
  filePath: string;
  fields: ModelField[];
  methods: ModelMethod[];
  meta?: ModelMeta;
}

export interface ModelField {
  name: string;
  type: string;
  options: Record<string, any>;
  relatedModel?: string;
  lineNumber: number;
}

export interface ModelMethod {
  name: string;
  lineNumber: number;
  isProperty: boolean;
}

export interface ModelMeta {
  ordering?: string[];
  verboseName?: string;
  verboseNamePlural?: string;
}

export interface StaticFile {
  path: string;
  url: string;
  app?: string;
}

export interface TemplateFile {
  path: string;
  name: string;
  app?: string;
}

export interface NavigationTarget {
  filePath: string;
  lineNumber: number;
  columnNumber?: number;
  description?: string;
}

export interface HoverInfo {
  contents: string[];
  range?: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

// Parser result types
export interface ParsedInclude {
  module: string;
  namespace?: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface ParsedReverse {
  viewName: string;
  namespace?: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface ParsedStatic {
  path: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface ParsedUrl {
  name: string;
  namespace?: string;
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

// Index types (from Python bridge)
export interface DjangoIndex {
  views: Record<string, ViewInfo>;
  templates: Record<string, TemplateInfo>;
  url_patterns: UrlPatternInfo[];
  apps?: DjangoApp[];
}

export interface ViewInfo {
  filepath: string;
  lineno: number;
  templates?: string[];
  kind?: string;
}

export interface TemplateInfo {
  files: string[];
}

export interface UrlPatternInfo {
  route?: string;
  name?: string;
  view?: string;
  view_resolved?: string;
  include?: string;
  namespace?: string;
  filepath: string;
  lineno: number;
}
