import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as path from 'path';
import * as readline from 'readline';
import { logDebug, logError, logInfo } from '../logger';

type JsonRpcRequest = { jsonrpc: '2.0'; id: number; method: string; params?: any };
type JsonRpcSuccess = { jsonrpc: '2.0'; id: number; result: any };
type JsonRpcError = { jsonrpc: '2.0'; id: number | null; error: { code: number; message: string } };
type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

class PythonHelperClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl?: readline.Interface;
  private seq = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout }>();

  private ensureStarted() {
    if (this.proc && !this.proc.killed) return;
    const helperPath = path.resolve(__dirname, '..', 'python', 'intelligo_helper.py');
    const py = process.env.PYTHON || 'python';
    logInfo(`[PyHelper] Spawning Python helper: ${py} ${helperPath}`);
    this.proc = spawn(py, [helperPath]);
    this.rl = readline.createInterface({ input: this.proc.stdout });

    this.rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line) as JsonRpcResponse;
        const id = (msg as any).id;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if ('result' in msg) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error?.message || 'Python helper error'));
        }
      } catch (e) {
        // ignore parse errors
      }
    });

    this.proc.stderr.on('data', (d: Buffer) => {
      const t = d.toString();
      if (t.trim()) logDebug(`[PyHelper][stderr] ${t.trim()}`);
    });

    this.proc.on('exit', () => {
      // Reject all pending
      logInfo('[PyHelper] Python helper exited. Clearing pending requests.');
      for (const [id, p] of this.pending.entries()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new Error('Python helper exited'));
        this.pending.delete(id);
      }
      this.proc = null;
    });
  }

  private call<T>(method: string, params: any, timeoutMs = 5000): Promise<T> {
    this.ensureStarted();
    const id = this.seq++;
    const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
    const payload = JSON.stringify(req) + '\n';
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const msg = `Timeout calling ${method}`;
        logError(`[PyHelper] ${msg}`);
        reject(new Error(msg));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc!.stdin.write(payload, 'utf8');
      } catch (e: any) {
        logError(`[PyHelper] Failed to write to helper stdin: ${e?.message || e}`);
        reject(e);
      }
    });
  }

  getCommands(cwd: string, timeoutMs?: number): Promise<string[]> {
    return this.call<{ commands: string[] }>('getCommands', { cwd }, timeoutMs).then((r) => r.commands || []);
  }

  getCommandOptions(cwd: string, command: string, timeoutMs?: number): Promise<{ flags: string[]; help: string }[]> {
    return this.call<{ options: { flags: string[]; help: string }[] }>('getCommandOptions', { cwd, command }, timeoutMs).then((r) => r.options || []);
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

let singleton: PythonHelperClient | null = null;
function client(): PythonHelperClient {
  if (!singleton) singleton = new PythonHelperClient();
  return singleton;
}

export async function getDjangoCommands(projectRoot: string, timeoutMs?: number): Promise<string[]> {
  return client().getCommands(projectRoot, timeoutMs);
}

export async function getDjangoCommandOptions(projectRoot: string, command: string, timeoutMs?: number) {
  return client().getCommandOptions(projectRoot, command, timeoutMs);
}

export function disposePythonHelper() {
  singleton?.dispose();
  singleton = null;
}
