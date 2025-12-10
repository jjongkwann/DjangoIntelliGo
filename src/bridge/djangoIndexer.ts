import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as path from 'path';
import * as readline from 'readline';
import * as vscode from 'vscode';
import { logDebug, logError, logInfo } from '../logger';
import { ConfigManager } from '../config/configManager';

type JsonRpcRequest = { jsonrpc: '2.0'; id: number; method: string; params?: any };
type JsonRpcSuccess = { jsonrpc: '2.0'; id: number; result: any };
type JsonRpcError = { jsonrpc: '2.0'; id: number | null; error: { code: number; message: string } };
type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

export type IndexDefinition = {
  kind: 'view' | 'template' | 'unknown';
  uri: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  target?: string;
};

export type IndexReference = {
  kind: 'url' | 'view' | 'template';
  uri: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  context?: any;
};

export type IndexCodeLens = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  command?: { title: string };
};

class DjangoIndexerClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl?: readline.Interface;
  private seq = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout }>();
  private cachedIndex: { [cwd: string]: any } = {};

  private ensureStarted() {
    if (this.proc && !this.proc.killed) return;
    // Find the python helper file relative to the compiled extension
    // __dirname is 'dist' folder, so we go up one level to extension root
    let helperPath: string;
    
    // Try to get extension path from VSCode
    const ext = vscode.extensions.getExtension('your-name.django-intelligo');
    if (ext?.extensionPath) {
      helperPath = path.join(ext.extensionPath, 'python', 'intelligo_helper.py');
    } else {
      // Fallback: assume we're in dist folder, go up one level
      helperPath = path.join(__dirname, '..', 'python', 'intelligo_helper.py');
    }
    
    // Use configured Python path or fallback to environment or default
    const config = ConfigManager.getInstance();
    const py = process.env.PYTHON || config.getDefaultPythonPath() || 'python';
    logInfo(`[Indexer] Spawning Python helper: ${py} ${helperPath}`);
    this.proc = spawn(py, [helperPath]);
    this.rl = readline.createInterface({ input: this.proc.stdout });

    this.rl.on('line', (line) => {
      try {
        logDebug(`[Indexer] Received line: ${line}`);
        const msg = JSON.parse(line) as JsonRpcResponse;
        const id = (msg as any).id;
        const entry = this.pending.get(id);
        if (!entry) {
          logDebug(`[Indexer] No pending request for id ${id}`);
          return;
        }
        this.pending.delete(id);
        if ('result' in msg) {
          entry.resolve(msg.result);
        } else {
          const errMsg = (msg as JsonRpcError).error?.message || 'Python helper error';
          logError(`[Indexer] JSON-RPC error: ${errMsg}`);
          entry.reject(new Error(errMsg));
        }
      } catch (e) {
        logError(`[Indexer] Error parsing response: ${e}`);
        logError(`[Indexer] Raw line: ${line}`);
      }
    });

    this.proc.stderr.on('data', (d: Buffer) => {
      const t = d.toString();
      if (t.trim()) logDebug(`[Indexer][stderr] ${t.trim()}`);
    });

    this.proc.on('exit', () => {
      logInfo('[Indexer] Python helper exited. Clearing pending requests.');
      for (const [id, p] of this.pending.entries()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new Error('Python helper exited'));
        this.pending.delete(id);
      }
      this.proc = null;
    });
  }

  private call<T>(method: string, params: any, timeoutMs = 30000): Promise<T> {
    this.ensureStarted();
    const id = this.seq++;
    const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
    const payload = JSON.stringify(req) + '\n';
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const msg = `Timeout calling ${method}`;
        logError(`[Indexer] ${msg}`);
        reject(new Error(msg));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        logDebug(`[Indexer] Sending request: ${payload.trim()}`);
        this.proc!.stdin.write(payload, 'utf8');
      } catch (e: any) {
        logError(`[Indexer] Failed to write to helper stdin: ${e?.message || e}`);
        reject(e);
      }
    });
  }

  indexProject(cwd: string, templateRoots?: string[], maxIncludeDepth = 8, timeoutMs?: number) {
    return this.call<{ index: any }>('indexProject', { cwd, templateRoots, maxIncludeDepth }, timeoutMs).then((r) => {
      // Cache the index for later use
      this.cachedIndex[cwd] = r.index;
      return r.index;
    });
  }

  getIndex(cwd: string): any {
    return this.cachedIndex[cwd] || null;
  }

  definitionAt(cwd: string, file: string, line1: number, character0: number, timeoutMs?: number) {
    return this.call<{ definitions: IndexDefinition[] }>(
      'definitionAt',
      { cwd, file, line: line1, character: character0 },
      timeoutMs
    ).then((r) => r.definitions || []);
  }

  referencesFor(
    cwd: string,
    opts: { symbol?: string; file?: string; line?: number; character?: number },
    timeoutMs?: number
  ) {
    return this.call<{ references: IndexReference[] }>('referencesFor', { cwd, ...opts }, timeoutMs).then((r) => r.references || []);
  }

  codeLensFor(cwd: string, file: string, timeoutMs?: number) {
    return this.call<{ codeLenses: IndexCodeLens[] }>('codeLensFor', { cwd, file }, timeoutMs).then((r) => r.codeLenses || []);
  }

  documentLinksFor(cwd: string, file: string, timeoutMs?: number) {
    return this.call<{ links: { range: IndexCodeLens['range']; target: string; tooltip?: string }[] }>('documentLinksFor', { cwd, file }, timeoutMs).then((r) => r.links || []);
  }

  dispose() {
    try {
      this.rl?.close();
      this.proc?.kill();
      this.pending.clear();
    } catch (_) {}
    this.proc = null;
  }
}

let singleton: DjangoIndexerClient | null = null;
function client(): DjangoIndexerClient {
  if (!singleton) singleton = new DjangoIndexerClient();
  return singleton;
}

export function disposeDjangoIndexer() {
  singleton?.dispose();
  singleton = null;
}

export const DjangoIndexer = {
  indexProject: (cwd: string, templateRoots?: string[], maxIncludeDepth?: number, timeoutMs?: number) =>
    client().indexProject(cwd, templateRoots, maxIncludeDepth, timeoutMs),
  getIndex: (cwd: string) => client().getIndex(cwd),
  definitionAt: (cwd: string, file: string, line1: number, ch0: number, timeoutMs?: number) =>
    client().definitionAt(cwd, file, line1, ch0, timeoutMs),
  referencesFor: (
    cwd: string,
    opts: { symbol?: string; file?: string; line?: number; character?: number },
    timeoutMs?: number
  ) => client().referencesFor(cwd, opts, timeoutMs),
  codeLensFor: (cwd: string, file: string, timeoutMs?: number) => client().codeLensFor(cwd, file, timeoutMs),
  documentLinksFor: (cwd: string, file: string, timeoutMs?: number) => client().documentLinksFor(cwd, file, timeoutMs),

  // Convenience methods for accessing index data
  getUrlPatterns: (cwd: string): any[] => {
    const index = client().getIndex(cwd);
    return index?.url_patterns || [];
  },

  getViews: (cwd: string): Record<string, any> => {
    const index = client().getIndex(cwd);
    return index?.views || {};
  },

  getTemplates: (cwd: string): Record<string, any> => {
    const index = client().getIndex(cwd);
    return index?.templates || {};
  },

  getUrlPatternByName: (cwd: string, name: string, namespace?: string): any | undefined => {
    const patterns = DjangoIndexer.getUrlPatterns(cwd);
    const fullName = namespace ? `${namespace}:${name}` : name;
    return patterns.find((p: any) => {
      const patternFullName = p.namespace ? `${p.namespace}:${p.name}` : p.name;
      return patternFullName === fullName || p.name === name;
    });
  },

  getViewByKey: (cwd: string, key: string): any | undefined => {
    const views = DjangoIndexer.getViews(cwd);
    return views[key];
  },

  findViewByName: (cwd: string, name: string): { key: string; view: any } | undefined => {
    const views = DjangoIndexer.getViews(cwd);
    for (const [key, view] of Object.entries(views)) {
      const viewName = key.split('.').pop();
      if (viewName === name || key.endsWith(`.${name}`)) {
        return { key, view };
      }
    }
    return undefined;
  }
};
