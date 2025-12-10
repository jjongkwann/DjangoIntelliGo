import * as vscode from 'vscode';
import { DjangoIndexer } from '../bridge/djangoIndexer';
import { ConfigManager } from '../config/configManager';

function getCwdForUri(uri: vscode.Uri): string | null {
  const config = ConfigManager.getInstance();
  const project = config.getProjectForFile(uri);
  
  if (project) {
    return project.rootPath;
  }
  
  // Fallback to workspace folder
  const wf = vscode.workspace.getWorkspaceFolder(uri);
  return wf?.uri.fsPath || null;
}

export class DjangoDocumentLinkProvider implements vscode.DocumentLinkProvider {
  async provideDocumentLinks(document: vscode.TextDocument, _token: vscode.CancellationToken): Promise<vscode.DocumentLink[] | undefined> {
    const cwd = getCwdForUri(document.uri);
    if (!cwd) return undefined;
    try {
      const resp = await DjangoIndexer.documentLinksFor(cwd, document.uri.fsPath);
      if (!resp || resp.length === 0) return undefined;
      const links: vscode.DocumentLink[] = [];
      for (const l of resp) {
        const range = new vscode.Range(
          new vscode.Position(Math.max(0, (l.range?.start?.line ?? 1) - 1), l.range?.start?.character ?? 0),
          new vscode.Position(Math.max(0, (l.range?.end?.line ?? 1) - 1), l.range?.end?.character ?? 0),
        );
        const target = vscode.Uri.file(l.target);
        const link = new vscode.DocumentLink(range, target);
        if (l.tooltip) link.tooltip = l.tooltip;
        links.push(link);
      }
      return links;
    } catch (_e) {
      return undefined;
    }
  }
}

