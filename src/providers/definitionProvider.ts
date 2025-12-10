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

export class DjangoDefinitionProvider implements vscode.DefinitionProvider {
  async provideDefinition(document: vscode.TextDocument, position: vscode.Position, _token: vscode.CancellationToken): Promise<vscode.Definition | undefined> {
    const cwd = getCwdForUri(document.uri);
    if (!cwd) return undefined;

    try {
      // Try original position first
      let defs = await DjangoIndexer.definitionAt(cwd, document.uri.fsPath, position.line + 1, position.character);
      // If no matches, try a smarter position within string literals or dotted names
      if (!defs || defs.length === 0) {
        const smart = smartPosition(document, position);
        if (smart) {
          defs = await DjangoIndexer.definitionAt(cwd, document.uri.fsPath, smart.line + 1, smart.character);
        }
      }
      if (!defs || defs.length === 0) return undefined;
      const locs = defs.map((d) => new vscode.Location(vscode.Uri.file(d.uri), new vscode.Range(
        new vscode.Position(Math.max(0, (d.range?.start?.line ?? 1) - 1), d.range?.start?.character ?? 0),
        new vscode.Position(Math.max(0, (d.range?.end?.line ?? 1) - 1), d.range?.end?.character ?? 0),
      )));
      return locs;
    } catch (_e) {
      return undefined;
    }
  }
}

function smartPosition(document: vscode.TextDocument, position: vscode.Position): { line: number; character: number } | null {
  const lineText = document.lineAt(position.line).text;
  const ch = position.character;
  // If inside quotes, move inside the quotes to the first character
  const quoteChars = ['"', '\''];
  for (const q of quoteChars) {
    const left = lineText.lastIndexOf(q, ch);
    const right = lineText.indexOf(q, ch + (lineText[ch] === q ? 1 : 0));
    if (left >= 0 && right > left && ch >= left && ch <= right) {
      const inner = Math.min(right - 1, left + 1);
      if (inner > left) return { line: position.line, character: inner };
    }
  }
  // Otherwise, find a dotted identifier around the cursor
  const re = /[A-Za-z0-9_.]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (ch >= start && ch <= end) {
      return { line: position.line, character: Math.min(end - 1, start + 1) };
    }
  }
  return null;
}
