import * as vscode from 'vscode';
import { DjangoIndexer, IndexReference } from '../bridge/djangoIndexer';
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

function refToLocation(r: IndexReference): vscode.Location {
  const start = new vscode.Position(Math.max(0, (r.range?.start?.line ?? 1) - 1), r.range?.start?.character ?? 0);
  const end = new vscode.Position(Math.max(0, (r.range?.end?.line ?? 1) - 1), r.range?.end?.character ?? 0);
  return new vscode.Location(vscode.Uri.file(r.uri), new vscode.Range(start, end));
}

export class DjangoReferenceProvider implements vscode.ReferenceProvider {
  async provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    _context: vscode.ReferenceContext,
    _token: vscode.CancellationToken
  ): Promise<vscode.Location[] | undefined> {
    const cwd = getCwdForUri(document.uri);
    if (!cwd) return undefined;
    try {
      const refs = await DjangoIndexer.referencesFor(cwd, { file: document.uri.fsPath, line: position.line + 1, character: position.character });
      if (!refs || refs.length === 0) return undefined;
      return refs.map(refToLocation);
    } catch (_e) {
      return undefined;
    }
  }
}

