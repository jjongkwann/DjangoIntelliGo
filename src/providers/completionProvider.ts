/**
 * Django Completion Provider
 * Provides intelligent auto-completion for Django patterns
 * Merged from DjangoIntelliGo2
 */

import * as vscode from 'vscode';
import { DjangoIndexer } from '../bridge/djangoIndexer';
import { ConfigManager } from '../config/configManager';
import { PythonParser } from '../utils/pythonParser';
import { DjangoIndex, UrlPatternInfo } from '../types/django';

export class DjangoCompletionProvider implements vscode.CompletionItemProvider {
  private pythonParser = new PythonParser();

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
    _token: vscode.CancellationToken,
    _context: vscode.CompletionContext
  ): Promise<vscode.CompletionItem[] | undefined> {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    if (!config.get<boolean>('enableCompletion', true)) {
      return undefined;
    }

    const cwd = this.getCwdForUri(document.uri);
    if (!cwd) return undefined;

    const line = document.lineAt(position.line).text;
    const beforeCursor = line.substring(0, position.character);

    // 1. reverse() auto-completion
    if (this.pythonParser.isInReverseCall(line, position.character)) {
      return this.getReverseCompletions(cwd, beforeCursor);
    }

    // 2. {% url %} template tag auto-completion
    if (this.pythonParser.isInUrlTag(line, position.character)) {
      return this.getUrlTemplateCompletions(cwd, beforeCursor);
    }

    // 3. include() auto-completion
    if (this.pythonParser.isInIncludeCall(line, position.character)) {
      return this.getIncludeCompletions(cwd, beforeCursor);
    }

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
   * Get completions for reverse() function
   */
  private async getReverseCompletions(cwd: string, beforeCursor: string): Promise<vscode.CompletionItem[]> {
    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index || !index.url_patterns) return [];

    const partial = this.pythonParser.getPartialUrlName(beforeCursor + '"', beforeCursor.length) || '';
    const completions: vscode.CompletionItem[] = [];

    for (const pattern of index.url_patterns) {
      if (!pattern.name) continue;

      // Build full name with namespace if present
      const fullName = pattern.namespace ? `${pattern.namespace}:${pattern.name}` : pattern.name;

      // Filter by partial input
      if (partial && !fullName.toLowerCase().includes(partial.toLowerCase())) continue;

      const item = new vscode.CompletionItem(fullName, vscode.CompletionItemKind.Function);
      item.detail = pattern.view_resolved || pattern.view || 'URL Pattern';
      item.documentation = this.buildUrlPatternDoc(pattern);
      item.sortText = `0_${fullName}`; // Prioritize URL patterns

      completions.push(item);
    }

    return completions;
  }

  /**
   * Get completions for {% url %} template tag
   */
  private async getUrlTemplateCompletions(cwd: string, beforeCursor: string): Promise<vscode.CompletionItem[]> {
    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index || !index.url_patterns) return [];

    const partial = this.pythonParser.getPartialUrlName(beforeCursor + '"', beforeCursor.length) || '';
    const completions: vscode.CompletionItem[] = [];

    for (const pattern of index.url_patterns) {
      if (!pattern.name) continue;

      const fullName = pattern.namespace ? `${pattern.namespace}:${pattern.name}` : pattern.name;

      if (partial && !fullName.toLowerCase().includes(partial.toLowerCase())) continue;

      const item = new vscode.CompletionItem(fullName, vscode.CompletionItemKind.Reference);
      item.detail = pattern.route || pattern.view_resolved || 'URL Pattern';
      item.documentation = this.buildUrlPatternDoc(pattern);
      item.sortText = `0_${fullName}`;

      completions.push(item);
    }

    return completions;
  }

  /**
   * Get completions for include() function
   */
  private async getIncludeCompletions(cwd: string, beforeCursor: string): Promise<vscode.CompletionItem[]> {
    const index = DjangoIndexer.getIndex(cwd) as DjangoIndex | null;
    if (!index) return [];

    const partial = this.pythonParser.getPartialIncludeModule(beforeCursor + '"', beforeCursor.length) || '';
    const completions: vscode.CompletionItem[] = [];

    // Collect unique include modules from URL patterns
    const includeModules = new Set<string>();
    for (const pattern of index.url_patterns || []) {
      if (pattern.include) {
        includeModules.add(pattern.include);
      }
    }

    // Also add app.urls patterns from apps
    if (index.apps) {
      for (const app of index.apps) {
        if (app.urlsPath) {
          includeModules.add(`${app.name}.urls`);
        }
      }
    }

    for (const module of includeModules) {
      if (partial && !module.toLowerCase().includes(partial.toLowerCase())) continue;

      const item = new vscode.CompletionItem(module, vscode.CompletionItemKind.Module);
      item.detail = 'Django URL module';
      item.documentation = new vscode.MarkdownString(`Include URL patterns from \`${module}\``);
      item.sortText = `0_${module}`;

      completions.push(item);
    }

    return completions;
  }

  /**
   * Build markdown documentation for URL pattern
   */
  private buildUrlPatternDoc(pattern: UrlPatternInfo): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.isTrusted = true;

    if (pattern.route) {
      md.appendMarkdown(`**Route:** \`${pattern.route}\`\n\n`);
    }
    if (pattern.view_resolved) {
      md.appendMarkdown(`**View:** \`${pattern.view_resolved}\`\n\n`);
    }
    if (pattern.namespace) {
      md.appendMarkdown(`**Namespace:** \`${pattern.namespace}\`\n\n`);
    }
    if (pattern.filepath) {
      md.appendMarkdown(`**File:** \`${pattern.filepath}:${pattern.lineno}\``);
    }

    return md;
  }
}
