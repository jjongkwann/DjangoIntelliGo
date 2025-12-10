/**
 * Django Search Commands
 * Provides search functionality for Django files, apps, and URL patterns
 * Merged from DjangoIntelliGo2
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { glob } from 'glob';
import { DjangoIndexer } from '../bridge/djangoIndexer';
import { logError, logInfo } from '../logger';
import { DjangoIndex, UrlPatternInfo } from '../types/django';

export class SearchCommands {
  constructor(private cwd: string) {}

  /**
   * Search for Django files in the project
   */
  async searchDjangoFiles(): Promise<void> {
    try {
      const fileTypes = [
        { label: '$(file-code) Models', description: 'Search for models.py files', pattern: '**/models.py' },
        { label: '$(file-code) Views', description: 'Search for views.py files', pattern: '**/views.py' },
        { label: '$(file-code) URLs', description: 'Search for urls.py files', pattern: '**/urls.py' },
        { label: '$(file-code) Forms', description: 'Search for forms.py files', pattern: '**/forms.py' },
        { label: '$(file-code) Admin', description: 'Search for admin.py files', pattern: '**/admin.py' },
        { label: '$(file-code) Serializers', description: 'Search for serializers.py files', pattern: '**/serializers.py' },
        { label: '$(file-code) Tests', description: 'Search for test files', pattern: '**/{test_*.py,tests.py}' },
        { label: '$(file-code) Templates', description: 'Search for HTML templates', pattern: '**/*.html' },
        { label: '$(file-code) Static Files', description: 'Search for CSS/JS files', pattern: '**/{*.css,*.js}' },
        { label: '$(file-code) Settings', description: 'Search for settings files', pattern: '**/settings*.py' },
        { label: '$(search) All Python Files', description: 'Search all Python files', pattern: '**/*.py' }
      ];

      const selected = await vscode.window.showQuickPick(fileTypes, {
        placeHolder: 'Select file type to search'
      });

      if (!selected) return;

      await this.searchFiles(selected.pattern, selected.label);
    } catch (error) {
      logError(`Error in searchDjangoFiles: ${error}`);
      vscode.window.showErrorMessage('Failed to search Django files');
    }
  }

  /**
   * Search for files by pattern
   */
  async searchFiles(pattern: string, label?: string): Promise<void> {
    try {
      const files = glob.sync(pattern, {
        cwd: this.cwd,
        ignore: ['**/node_modules/**', '**/.venv/**', '**/venv/**', '**/migrations/**', '**/__pycache__/**'],
        absolute: true
      });

      if (files.length === 0) {
        vscode.window.showInformationMessage(`No files found matching: ${pattern}`);
        return;
      }

      const items = files.map(file => {
        const relativePath = path.relative(this.cwd, file);
        const dirname = path.dirname(relativePath);
        const basename = path.basename(file);

        return {
          label: basename,
          description: dirname === '.' ? '' : dirname,
          detail: relativePath,
          file
        };
      });

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: `Search ${label || 'files'} (${files.length} found)`,
        matchOnDescription: true,
        matchOnDetail: true
      });

      if (selected) {
        const doc = await vscode.workspace.openTextDocument(selected.file);
        await vscode.window.showTextDocument(doc);
      }
    } catch (error) {
      logError(`Error searching files: ${error}`);
      vscode.window.showErrorMessage('Failed to search files');
    }
  }

  /**
   * Search for Django apps using the index
   */
  async searchApps(): Promise<void> {
    try {
      const index = DjangoIndexer.getIndex(this.cwd) as DjangoIndex | null;

      // If no index, search for apps by looking for apps.py files
      const appsFiles = glob.sync('**/apps.py', {
        cwd: this.cwd,
        ignore: ['**/node_modules/**', '**/.venv/**', '**/venv/**'],
        absolute: true
      });

      if (appsFiles.length === 0) {
        vscode.window.showInformationMessage('No Django apps found. Try indexing the project first.');
        return;
      }

      const items = appsFiles.map(file => {
        const appDir = path.dirname(file);
        const appName = path.basename(appDir);
        const relativePath = path.relative(this.cwd, appDir);

        // Check for standard files
        const hasModels = fs.existsSync(path.join(appDir, 'models.py'));
        const hasViews = fs.existsSync(path.join(appDir, 'views.py'));
        const hasUrls = fs.existsSync(path.join(appDir, 'urls.py'));

        return {
          label: appName,
          description: relativePath,
          detail: `Models: ${hasModels ? '✓' : '✗'} | Views: ${hasViews ? '✓' : '✗'} | URLs: ${hasUrls ? '✓' : '✗'}`,
          appDir
        };
      });

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a Django app to explore'
      });

      if (!selected) return;

      // Show app files
      const appFiles = [
        { label: '$(file-code) models.py', path: path.join(selected.appDir, 'models.py') },
        { label: '$(file-code) views.py', path: path.join(selected.appDir, 'views.py') },
        { label: '$(file-code) urls.py', path: path.join(selected.appDir, 'urls.py') },
        { label: '$(file-code) admin.py', path: path.join(selected.appDir, 'admin.py') },
        { label: '$(file-code) forms.py', path: path.join(selected.appDir, 'forms.py') },
        { label: '$(file-code) serializers.py', path: path.join(selected.appDir, 'serializers.py') },
        { label: '$(file-code) apps.py', path: path.join(selected.appDir, 'apps.py') }
      ].filter(f => fs.existsSync(f.path));

      if (appFiles.length === 0) {
        vscode.window.showInformationMessage('No standard Django files found in this app');
        return;
      }

      const fileSelected = await vscode.window.showQuickPick(appFiles, {
        placeHolder: `Select a file from ${selected.label}`
      });

      if (fileSelected) {
        const doc = await vscode.workspace.openTextDocument(fileSelected.path);
        await vscode.window.showTextDocument(doc);
      }
    } catch (error) {
      logError(`Error searching apps: ${error}`);
      vscode.window.showErrorMessage('Failed to search apps');
    }
  }

  /**
   * Global search in Django files
   */
  async globalSearch(): Promise<void> {
    try {
      const searchText = await vscode.window.showInputBox({
        prompt: 'Enter search text',
        placeHolder: 'e.g., User, login_required, CharField'
      });

      if (!searchText) return;

      // Show progress
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Searching for "${searchText}"...`,
          cancellable: true
        },
        async (progress, token) => {
          const pythonFiles = glob.sync('**/*.py', {
            cwd: this.cwd,
            ignore: ['**/node_modules/**', '**/.venv/**', '**/venv/**', '**/migrations/**', '**/__pycache__/**'],
            absolute: true
          });

          const results: Array<{ file: string; line: number; content: string }> = [];

          for (let i = 0; i < pythonFiles.length; i++) {
            if (token.isCancellationRequested) break;

            const file = pythonFiles[i];
            progress.report({ increment: (100 / pythonFiles.length), message: path.basename(file) });

            try {
              const content = fs.readFileSync(file, 'utf-8');
              const lines = content.split('\n');

              lines.forEach((line, index) => {
                if (line.toLowerCase().includes(searchText.toLowerCase())) {
                  results.push({
                    file,
                    line: index + 1,
                    content: line.trim()
                  });
                }
              });
            } catch (_error) {
              // Skip files that can't be read
            }
          }

          if (results.length === 0) {
            vscode.window.showInformationMessage(`No results found for: ${searchText}`);
            return;
          }

          const items = results.slice(0, 500).map(result => {
            const relativePath = path.relative(this.cwd, result.file);
            return {
              label: `$(file) ${path.basename(result.file)}:${result.line}`,
              description: result.content.substring(0, 80),
              detail: relativePath,
              result
            };
          });

          const selected = await vscode.window.showQuickPick(items, {
            placeHolder: `Search results for "${searchText}" (${results.length} found${results.length > 500 ? ', showing first 500' : ''})`,
            matchOnDescription: true,
            matchOnDetail: true
          });

          if (selected) {
            const doc = await vscode.workspace.openTextDocument(selected.result.file);
            const editor = await vscode.window.showTextDocument(doc);
            const position = new vscode.Position(selected.result.line - 1, 0);
            editor.selection = new vscode.Selection(position, position);
            editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
          }
        }
      );
    } catch (error) {
      logError(`Error in global search: ${error}`);
      vscode.window.showErrorMessage('Failed to perform global search');
    }
  }

  /**
   * Search for URL patterns using the index
   */
  async searchUrlPatterns(): Promise<void> {
    try {
      const index = DjangoIndexer.getIndex(this.cwd) as DjangoIndex | null;

      if (!index || !index.url_patterns || index.url_patterns.length === 0) {
        vscode.window.showWarningMessage('No URL patterns found. Try indexing the project first (Django IntelliGo: Index Project)');
        return;
      }

      const patterns = index.url_patterns;
      logInfo(`Found ${patterns.length} URL patterns`);

      const items = patterns.map((pattern: UrlPatternInfo) => {
        const fullName = pattern.namespace
          ? `${pattern.namespace}:${pattern.name || 'unnamed'}`
          : (pattern.name || pattern.route || 'unnamed');

        return {
          label: `$(link) ${fullName}`,
          description: pattern.view_resolved || pattern.view || pattern.include || '',
          detail: `${pattern.route || ''} • ${pattern.filepath}:${pattern.lineno}`,
          pattern
        };
      });

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: `Search URL patterns... (${patterns.length} found)`,
        matchOnDescription: true,
        matchOnDetail: true
      });

      if (selected && selected.pattern.filepath) {
        const doc = await vscode.workspace.openTextDocument(selected.pattern.filepath);
        const editor = await vscode.window.showTextDocument(doc);
        const position = new vscode.Position((selected.pattern.lineno || 1) - 1, 0);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
      }
    } catch (error) {
      logError(`Error searching URL patterns: ${error}`);
      vscode.window.showErrorMessage('Failed to search URL patterns');
    }
  }
}
