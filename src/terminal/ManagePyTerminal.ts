import * as vscode from 'vscode';
import { spawn } from 'child_process';
import * as fs from 'fs';
import { DJANGO_COMMANDS } from '../completion/staticCommands';
import { DJANGO_COMMAND_OPTIONS } from '../completion/staticOptions';
import { getDjangoCommands, getDjangoCommandOptions } from '../bridge/pythonHelper';
import { MemoryCache } from '../cache/memoryCache';
import { parseManagePy } from '../parsers/lineTokenizer';

export class ManagePyTerminal implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>();
  onDidWrite: vscode.Event<string> = this.writeEmitter.event;

  private closeEmitter = new vscode.EventEmitter<void>();
  onDidClose?: vscode.Event<void> = this.closeEmitter.event;

  private disposed = false;
  private promptText = 'intelligo> ';
  private venvInfo: { venvDir: string | null; pythonPath: string | null; binDir: string | null } = { venvDir: null, pythonPath: null, binDir: null };

  private buffer = '';
  private cursor = 0; // offset in buffer

  private history: string[] = [];
  private historyIndex = -1; // -1 means new entry

  // Completion state
  private showingCompletions = false;
  private completionItems: string[] = [];
  private completionIndex = 0;
  // We keep UI simple: suggestions are printed above; cancel doesn't erase them.
  private dynamicCommands: string[] | null = null;
  private fetching = false;
  private commandsCache = new MemoryCache<string[]>(5 * 60 * 1000);
  private optionsCache = new MemoryCache<string[]>(5 * 60 * 1000);
  private dynamicOptions: Record<string, string[]> = {};
  private fetchingOptions = new Set<string>();

  open(): void {
    this.detectVenv();
    const banner = ['\u001b[1mDjango IntelliGo\u001b[0m'];
    if (this.venvInfo.pythonPath) {
      banner.push(`Using venv: ${this.venvInfo.pythonPath}`);
    }
    this.writeLine(banner.join('  '));
    this.renderPrompt();
  }

  close(): void {
    this.disposed = true;
    this.closeEmitter.fire();
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    // Data may contain escape sequences; process incrementally
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]!;
      if (ch === '\u0003') { // Ctrl+C
        this.cancelCompletion();
        this.writeLine('');
        this.resetLine();
        this.renderPrompt();
        continue;
      }
      if (ch === '\r') { // Enter
        if (this.showingCompletions) {
          this.acceptCompletion();
        } else {
          this.writeLine('');
          this.executeCurrentLine();
        }
        continue;
      }
      if (ch === '\t') { // Tab
        this.triggerOrCycleCompletion();
        continue;
      }
      if (ch === '\u007f') { // Backspace
        if (this.buffer.length > 0 && this.cursor > 0) {
          this.buffer = this.buffer.slice(0, this.cursor - 1) + this.buffer.slice(this.cursor);
          this.cursor--;
          this.redrawLine();
          if (this.showingCompletions) this.updateCompletions();
        }
        continue;
      }
      if (ch === '\u001b') { // ESC sequence
        const rest = data.slice(i);
        // Handle known arrow keys
        if (rest.startsWith('\u001b[A')) { // Up
          i += 2;
          if (this.showingCompletions) {
            this.moveCompletion(-1);
          } else {
            this.navigateHistory(-1);
          }
          continue;
        }
        if (rest.startsWith('\u001b[B')) { // Down
          i += 2;
          if (this.showingCompletions) {
            this.moveCompletion(1);
          } else {
            this.navigateHistory(1);
          }
          continue;
        }
        if (rest.startsWith('\u001b[C')) { // Right
          i += 2;
          if (this.cursor < this.buffer.length) {
            this.cursor++;
            this.redrawLine();
          }
          continue;
        }
        if (rest.startsWith('\u001b[D')) { // Left
          i += 2;
          if (this.cursor > 0) {
            this.cursor--;
            this.redrawLine();
          }
          continue;
        }
        // Any other ESC cancels completion if showing
        this.cancelCompletion();
        continue;
      }
      // Printable characters
      if (ch >= ' ') {
        this.buffer = this.buffer.slice(0, this.cursor) + ch + this.buffer.slice(this.cursor);
        this.cursor++;
        this.redrawLine();
        if (this.showingCompletions) this.updateCompletions();
        continue;
      }
    }
  }

  private executeCurrentLine() {
    const line = this.buffer.trimEnd();
    this.history.push(line);
    this.historyIndex = -1;

    if (line === '') {
      this.resetLine();
      this.renderPrompt();
      return;
    }

    if (line === 'clear') {
      this.clearScreen();
      this.resetLine();
      this.renderPrompt();
      return;
    }

    this.runShell(line).finally(() => {
      if (!this.disposed) {
        this.resetLine();
        this.renderPrompt();
      }
    });
  }

  private runShell(cmd: string): Promise<void> {
    return new Promise((resolve) => {
      // Use POSIX sh; run through shell to support basic syntax
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const env = { ...process.env } as NodeJS.ProcessEnv;
      if (this.venvInfo.venvDir && this.venvInfo.binDir) {
        const bin = this.venvInfo.binDir;
        env.VIRTUAL_ENV = this.venvInfo.venvDir;
        env.PATH = `${bin}:${env.PATH || ''}`;
        if (this.venvInfo.pythonPath) env.PYTHON = this.venvInfo.pythonPath;
      }
      const child = spawn('/bin/sh', ['-lc', cmd], { cwd, env });
      child.stdout.on('data', (d: Buffer) => this.write(d.toString().replace(/\n/g, '\r\n')));
      child.stderr.on('data', (d: Buffer) => this.write(d.toString().replace(/\n/g, '\r\n')));
      child.on('close', (code: number) => {
        this.writeLine(`[exit ${code}]`);
        resolve();
      });
      child.on('error', (err: Error) => {
        this.writeLine(`Error: ${err.message}`);
        resolve();
      });
    });
  }

  private detectVenv() {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    const candidates = [
      '.venv', 'venv', '.env', 'env'
    ];
    const sep = process.platform === 'win32' ? '\\' : '/';
    const pyNames = process.platform === 'win32' ? ['python.exe', 'python'] : ['python', 'python3'];
    for (const base of candidates) {
      const dir = cwd ? `${cwd}${sep}${base}` : base;
      const bindir = process.platform === 'win32' ? `${dir}${sep}Scripts` : `${dir}${sep}bin`;
      if (!fs.existsSync(dir)) continue;
      let py: string | null = null;
      for (const n of pyNames) {
        const p = `${bindir}${sep}${n}`;
        if (fs.existsSync(p)) { py = p; break; }
      }
      this.venvInfo = { venvDir: dir, pythonPath: py, binDir: bindir };
      break;
    }
    // Fall back to existing env VIRTUAL_ENV if no local folder detected
    if (!this.venvInfo.venvDir && process.env.VIRTUAL_ENV) {
      const dir = process.env.VIRTUAL_ENV;
      const bindir = process.platform === 'win32' ? `${dir}${sep}Scripts` : `${dir}${sep}bin`;
      this.venvInfo = { venvDir: dir, pythonPath: null, binDir: bindir };
    }
  }

  private navigateHistory(delta: number) {
    if (this.history.length === 0) return;
    if (this.historyIndex === -1) this.historyIndex = this.history.length;
    this.historyIndex = Math.min(this.history.length - 1, Math.max(0, this.historyIndex + delta));
    this.buffer = this.history[this.historyIndex] ?? '';
    this.cursor = this.buffer.length;
    this.cancelCompletion();
    this.redrawLine();
  }

  private triggerOrCycleCompletion() {
    this.ensureCommandsFetch();
    const parsed = parseManagePy(this.buffer, this.cursor);
    if (!this.showingCompletions) {
      if (parsed.isManagePy && parsed.canCompleteOption && parsed.commandName) {
        // Option completion after a command
        this.ensureOptionsFetch(parsed.commandName);
        this.completionItems = this.filterOptions(parsed.commandName, parsed.optionPrefix ?? '', new Set(parsed.usedOptions));
        this.completionIndex = 0;
        this.showingCompletions = true;
        this.renderCompletions();
      } else if (parsed.isManagePy && parsed.canCompleteCommand) {
        this.completionItems = this.filterCommands(parsed.commandPrefix ?? '');
        this.completionIndex = 0;
        this.showingCompletions = true;
        this.renderCompletions();
      }
      return;
    }
    // If already showing, cycle selection
    this.moveCompletion(1);
  }

  private updateCompletions() {
    const parsed = parseManagePy(this.buffer, this.cursor);
    if (!(parsed.isManagePy)) {
      this.cancelCompletion();
      return;
    }
    if (parsed.canCompleteOption && parsed.commandName) {
      const items = this.filterOptions(parsed.commandName, parsed.optionPrefix ?? '', new Set(parsed.usedOptions));
      this.completionItems = items;
      if (this.completionIndex >= items.length) this.completionIndex = 0;
      this.renderCompletions();
      return;
    }
    if (parsed.canCompleteCommand) {
      const items = this.filterCommands(parsed.commandPrefix ?? '');
      this.completionItems = items;
      if (this.completionIndex >= items.length) this.completionIndex = 0;
      this.renderCompletions();
      return;
    }
    this.cancelCompletion();
  }

  private acceptCompletion() {
    if (!this.showingCompletions || this.completionItems.length === 0) {
      this.cancelCompletion();
      return;
    }
    const choice = this.completionItems[this.completionIndex]!;
    // Insert based on context: command or option
    const parsed = parseManagePy(this.buffer, this.cursor);
    const toks = parsed.tokens;
    const manageIdx = parsed.manageIndex;
    if (manageIdx >= 0) {
      if (parsed.canCompleteOption && parsed.commandName) {
        const rest = toks.slice(manageIdx + 2);
        // Find token under cursor that starts with '-' to replace
        const under = rest.find(t => this.cursor >= t.start && this.cursor <= t.end && t.value.startsWith('-'));
        if (under) {
          const before = this.buffer.slice(0, under.start);
          const afterRest = this.buffer.slice(under.end);
          this.buffer = `${before}${choice}${afterRest}`;
          this.cursor = before.length + choice.length;
        } else {
          // Append after last token (which might be the command itself)
          const last = rest.length > 0 ? rest[rest.length - 1]! : toks[manageIdx + 1]!;
          const insertionPos = last.end;
          const before = this.buffer.slice(0, insertionPos);
          const afterRest = this.buffer.slice(insertionPos);
          const sep = before.endsWith(' ') ? '' : ' ';
          this.buffer = `${before}${sep}${choice}${afterRest}`;
          this.cursor = (before + sep + choice).length;
        }
      } else {
        // Command completion at token after manage.py
        const after = toks[manageIdx + 1];
        if (after) {
          // Replace existing token partially typed
          const before = this.buffer.slice(0, after.start);
          const afterRest = this.buffer.slice(after.end);
          this.buffer = `${before}${choice}${afterRest}`;
          this.cursor = before.length + choice.length;
        } else {
          // Append after manage.py with a space
          const mTok = toks[manageIdx]!;
          const insertionPos = mTok.end + (this.buffer[mTok.end] === ' ' ? 1 : 1);
          const before = this.buffer.slice(0, insertionPos);
          const afterRest = this.buffer.slice(insertionPos);
          const sep = before.endsWith(' ') ? '' : ' ';
          this.buffer = `${before}${sep}${choice}${afterRest}`;
          this.cursor = (before + sep + choice).length;
        }
      }
    }
    this.cancelCompletion();
    this.redrawLine();
  }

  private moveCompletion(delta: number) {
    if (!this.showingCompletions || this.completionItems.length === 0) return;
    const len = this.completionItems.length;
    this.completionIndex = (this.completionIndex + delta + len) % len;
    this.renderCompletions();
  }

  private filterCommands(prefix: string): string[] {
    const p = (prefix ?? '').toLowerCase();
    const universe = this.dynamicCommands && this.dynamicCommands.length > 0 ? this.dynamicCommands : DJANGO_COMMANDS;
    const items = universe.filter(cmd => cmd.startsWith(p));
    return items.length > 0 ? items : universe;
  }

  private filterOptions(command: string, prefix: string, used: Set<string>): string[] {
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const key = cwd ? `opts:${cwd}:${command}` : `opts::${command}`;
    const dynamic = this.dynamicOptions[command] || this.optionsCache.get(key) || [];
    const fallback = DJANGO_COMMAND_OPTIONS[command] || [];
    const universeAll = (dynamic.length > 0 ? dynamic : fallback);
    // If no options found, give up
    let universe = universeAll.slice();
    // Prefer long flags by default when no prefix yet
    if (!prefix) {
      const longs = universe.filter(f => f.startsWith('--'));
      if (longs.length > 0) universe = longs;
    }
    // If user typed '--', show only long options
    if (prefix.startsWith('--')) {
      universe = universe.filter(f => f.startsWith('--'));
    }
    // Exclude already used long flags
    const filteredUsed = new Set(Array.from(used).map(u => u.split('=')[0]));
    universe = universe.filter(f => !filteredUsed.has(f));
    // Apply prefix filter
    const items = prefix ? universe.filter(f => f.startsWith(prefix)) : universe;
    return items.length > 0 ? items : universeAll;
  }

  private ensureCommandsFetch() {
    if (this.dynamicCommands && this.dynamicCommands.length > 0) return;
    if (this.fetching) return;
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!cwd) return;
    const cacheKey = `commands:${cwd}`;
    const cached = this.commandsCache.get(cacheKey);
    if (cached) {
      this.dynamicCommands = cached;
      return;
    }
    this.fetching = true;
    getDjangoCommands(cwd, 5000).then((cmds) => {
      if (Array.isArray(cmds) && cmds.length > 0) {
        this.dynamicCommands = cmds;
        this.commandsCache.set(cacheKey, cmds);
        if (this.showingCompletions) {
          this.updateCompletions();
        }
      }
    }).catch(() => {
      // Keep fallback to static list
    }).finally(() => {
      this.fetching = false;
    });
  }

  private ensureOptionsFetch(command: string) {
    if (!command) return;
    if (this.dynamicOptions[command] && this.dynamicOptions[command].length > 0) return;
    if (this.fetchingOptions.has(command)) return;
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!cwd) return;
    const cacheKey = `opts:${cwd}:${command}`;
    const cached = this.optionsCache.get(cacheKey);
    if (cached && cached.length > 0) {
      this.dynamicOptions[command] = cached;
      return;
    }
    this.fetchingOptions.add(command);
    getDjangoCommandOptions(cwd, command, 5000).then((opts) => {
      const flags = Array.from(new Set((opts || []).flatMap(o => o.flags || [])));
      if (flags.length > 0) {
        this.dynamicOptions[command] = flags;
        this.optionsCache.set(cacheKey, flags);
        if (this.showingCompletions) this.updateCompletions();
      }
    }).catch(() => {
      // Keep fallback
    }).finally(() => {
      this.fetchingOptions.delete(command);
    });
  }

  private cancelCompletion() {
    if (!this.showingCompletions) return;
    this.showingCompletions = false;
    this.redrawLine();
  }

  private renderCompletions() {
    // First, move cursor to new line(s) below and print options,
    // then redraw the input line.
    // Clear previously rendered completion block by moving to end of prompt line
    this.write('\u001b[0J'); // clear from cursor to end of screen
    this.write('\r');
    this.write(this.promptText + this.buffer);
    // Show suggestions on the next line
    this.write('\r\n');
    const lines: string[] = [];
    const items = this.completionItems.slice(0, 12); // limit to avoid overflow
    const rendered = items.map((it, idx) => idx === this.completionIndex ? `\u001b[7m${it}\u001b[0m` : it).join('  ');
    lines.push(rendered);
    // Write lines (persist in scrollback) and a blank line
    this.write(lines.join('\r\n') + '\r\n');
    // Redraw prompt and line; then move cursor to correct position
    this.redrawLine();
  }

  private renderPrompt() {
    this.write(this.promptText);
    this.cursor = Math.min(this.cursor, this.buffer.length);
  }

  private resetLine() {
    this.buffer = '';
    this.cursor = 0;
    this.cancelCompletion();
  }

  private clearScreen() {
    this.write('\u001b[2J\u001b[3J\u001b[H');
  }

  private redrawLine() {
    // Clear line and print prompt + buffer, then position cursor
    this.write('\r');
    this.write('\u001b[2K');
    this.write(this.promptText + this.buffer);
    const target = this.promptText.length + this.cursor;
    const end = this.promptText.length + this.buffer.length;
    if (end > target) {
      const leftMoves = end - target;
      this.write(`\u001b[${leftMoves}D`);
    }
  }

  private write(data: string) {
    this.writeEmitter.fire(data);
  }

  private writeLine(data: string) {
    this.write(data + '\r\n');
  }
}
