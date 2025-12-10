/**
 * Django Hover Provider
 * Provides hover information for Django patterns
 * Merged from DjangoIntelliGo2
 */

import * as vscode from 'vscode';
import { DjangoIndexer } from '../bridge/djangoIndexer';
import { ConfigManager } from '../config/configManager';
import { PythonParser } from '../utils/pythonParser';
import { DjangoIndex, UrlPatternInfo, ViewInfo } from '../types/django';

export class DjangoHoverProvider implements vscode.HoverProvider {
  private pythonParser = new PythonParser();

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    _token: vscode.CancellationToken
  ): Promise<vscode.Hover | undefined> {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    if (!config.get<boolean>('enableHover', true)) {
      return undefined;
    }

    const cwd = this.getCwdForUri(document.uri);
    if (!cwd) return undefined;

    const line = document.lineAt(position.line).text;
    const wordRange = document.getWordRangeAtPosition(position, /[a-zA-Z_][a-zA-Z0-9_:.-]*/);
    if (!wordRange) return undefined;

    const word = document.getText(wordRange);
    const content = document.getText();

    // 1. Hover for reverse() call
    const reverseHover = this.getReverseHover(cwd, content, position.line, word);
    if (reverseHover) return reverseHover;

    // 2. Hover for {% url %} template tag
    const urlTagHover = this.getUrlTagHover(cwd, content, position.line, word);
    if (urlTagHover) return urlTagHover;

    // 3. Hover for include() call
    const includeHover = this.getIncludeHover(cwd, content, position.line, word);
    if (includeHover) return includeHover;

    // 4. Hover for view name in urls.py
    const viewHover = this.getViewHover(cwd, word, document.uri.fsPath);
    if (viewHover) return viewHover;

    return undefined;
  }

  private getCwdForUri(uri: vscode.Uri): string | null {
    const config = ConfigManager.getInstance();
    const project = config.getProjectForFile(uri);
    if (project?.rootPath) {
      return project.rootPath;
    }
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder?.uri.fsPath || null;
  }

  /**
   * Get hover for reverse() function call
   */
  private getReverseHover(cwd: string, content: string, lineNumber: number, word: string): vscode.Hover | undefined {
    const reverses = this.pythonParser.parseReverse(content);
    const relevantReverse = reverses.find(r =>
      r.range.start.line === lineNumber &&
      (r.viewName === word || (r.namespace && `${r.namespace}:${r.viewName}` === word))
    );

    if (!relevantReverse) return undefined;

    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index || !index.url_patterns) return undefined;

    const fullName = relevantReverse.namespace
      ? `${relevantReverse.namespace}:${relevantReverse.viewName}`
      : relevantReverse.viewName;

    const pattern = this.findUrlPattern(index.url_patterns, fullName);
    if (!pattern) return undefined;

    return new vscode.Hover(this.buildUrlPatternMarkdown(pattern, 'reverse()'));
  }

  /**
   * Get hover for {% url %} template tag
   */
  private getUrlTagHover(cwd: string, content: string, lineNumber: number, word: string): vscode.Hover | undefined {
    const urlTags = this.pythonParser.parseUrlTags(content);
    const relevantTag = urlTags.find(t =>
      t.range.start.line === lineNumber &&
      (t.name === word || (t.namespace && `${t.namespace}:${t.name}` === word))
    );

    if (!relevantTag) return undefined;

    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index || !index.url_patterns) return undefined;

    const fullName = relevantTag.namespace
      ? `${relevantTag.namespace}:${relevantTag.name}`
      : relevantTag.name;

    const pattern = this.findUrlPattern(index.url_patterns, fullName);
    if (!pattern) return undefined;

    return new vscode.Hover(this.buildUrlPatternMarkdown(pattern, '{% url %}'));
  }

  /**
   * Get hover for include() function call
   */
  private getIncludeHover(cwd: string, content: string, lineNumber: number, word: string): vscode.Hover | undefined {
    const includes = this.pythonParser.parseIncludes(content);
    const relevantInclude = includes.find(i =>
      i.range.start.line === lineNumber && i.module.includes(word)
    );

    if (!relevantInclude) return undefined;

    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.appendMarkdown(`### include()\n\n`);
    md.appendMarkdown(`**Module:** \`${relevantInclude.module}\`\n\n`);
    if (relevantInclude.namespace) {
      md.appendMarkdown(`**Namespace:** \`${relevantInclude.namespace}\`\n\n`);
    }
    md.appendMarkdown(`Includes URL patterns from the specified module.`);

    return new vscode.Hover(md);
  }

  /**
   * Get hover for view name in urls.py
   */
  private getViewHover(cwd: string, word: string, filePath: string): vscode.Hover | undefined {
    // Only show view hover in urls.py files
    if (!filePath.endsWith('urls.py')) return undefined;

    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index || !index.views) return undefined;

    // Try to find the view
    const viewKey = Object.keys(index.views).find(key => {
      const viewName = key.split('.').pop();
      return viewName === word || key.endsWith(`.${word}`);
    });

    if (!viewKey) return undefined;

    const view = index.views[viewKey] as ViewInfo;
    return new vscode.Hover(this.buildViewMarkdown(viewKey, view));
  }

  /**
   * Find URL pattern by name (with or without namespace)
   */
  private findUrlPattern(patterns: UrlPatternInfo[], name: string): UrlPatternInfo | undefined {
    // First try exact match with namespace
    let pattern = patterns.find(p => {
      const fullName = p.namespace ? `${p.namespace}:${p.name}` : p.name;
      return fullName === name;
    });

    // If not found, try matching just the name
    if (!pattern) {
      pattern = patterns.find(p => p.name === name);
    }

    return pattern;
  }

  /**
   * Build markdown for URL pattern hover
   */
  private buildUrlPatternMarkdown(pattern: UrlPatternInfo, context: string): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.isTrusted = true;

    md.appendMarkdown(`### ${context} URL Pattern\n\n`);

    if (pattern.name) {
      md.appendMarkdown(`**Name:** \`${pattern.name}\`\n\n`);
    }
    if (pattern.namespace) {
      md.appendMarkdown(`**Namespace:** \`${pattern.namespace}\`\n\n`);
    }
    if (pattern.route) {
      md.appendMarkdown(`**Route:** \`${pattern.route}\`\n\n`);
    }
    if (pattern.view_resolved) {
      md.appendMarkdown(`**View:** \`${pattern.view_resolved}\`\n\n`);
    } else if (pattern.view) {
      md.appendMarkdown(`**View:** \`${pattern.view}\`\n\n`);
    }
    if (pattern.include) {
      md.appendMarkdown(`**Include:** \`${pattern.include}\`\n\n`);
    }
    if (pattern.filepath) {
      md.appendMarkdown(`---\n\n`);
      md.appendMarkdown(`*Defined in* \`${pattern.filepath}:${pattern.lineno}\``);
    }

    return md;
  }

  /**
   * Build markdown for view hover
   */
  private buildViewMarkdown(viewKey: string, view: ViewInfo): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.isTrusted = true;

    md.appendMarkdown(`### Django View\n\n`);
    md.appendMarkdown(`**Name:** \`${viewKey}\`\n\n`);

    if (view.kind) {
      md.appendMarkdown(`**Type:** \`${view.kind}\`\n\n`);
    }
    if (view.templates && view.templates.length > 0) {
      md.appendMarkdown(`**Templates:**\n`);
      for (const template of view.templates) {
        md.appendMarkdown(`- \`${template}\`\n`);
      }
      md.appendMarkdown(`\n`);
    }
    if (view.filepath) {
      md.appendMarkdown(`---\n\n`);
      md.appendMarkdown(`*Defined in* \`${view.filepath}:${view.lineno}\``);
    }

    return md;
  }
}
