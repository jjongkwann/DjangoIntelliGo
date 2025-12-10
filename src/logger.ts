import * as vscode from 'vscode';

let channel: vscode.OutputChannel | null = null;

export function getLogger(): vscode.OutputChannel {
  if (!channel) {
    channel = vscode.window.createOutputChannel('Django IntelliGo');
  }
  return channel;
}

export function logInfo(msg: string) {
  try {
    getLogger().appendLine(`[INFO] ${msg}`);
  } catch (_) {}
}

export function logError(msg: string) {
  try {
    getLogger().appendLine(`[ERROR] ${msg}`);
  } catch (_) {}
}

export function logDebug(msg: string) {
  try {
    getLogger().appendLine(`[DEBUG] ${msg}`);
  } catch (_) {}
}

