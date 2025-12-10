import * as vscode from 'vscode';
import { ManagePyTerminal } from './terminal/ManagePyTerminal';
import { DjangoDefinitionProvider } from './providers/definitionProvider';
import { DjangoReferenceProvider } from './providers/referenceProvider';
import { DjangoCodeLensProvider } from './providers/codeLensProvider';
import { DjangoCompletionProvider } from './providers/completionProvider';
import { DjangoHoverProvider } from './providers/hoverProvider';
import { disposeDjangoIndexer, DjangoIndexer } from './bridge/djangoIndexer';
import { DjangoDocumentLinkProvider } from './providers/documentLinkProvider';
import { SearchCommands } from './commands/searchCommands';
import { getLogger, logInfo, logError } from './logger';
import { ConfigManager } from './config/configManager';

export function activate(context: vscode.ExtensionContext) {
  const logger = getLogger();
  logInfo('Activating Django IntelliGo extension');
  const sayHello = vscode.commands.registerCommand('djangoIntelliGo.sayHello', () => {
    vscode.window.showInformationMessage('Hello from Django IntelliGo!');
  });

  const openTerminal = vscode.commands.registerCommand('djangoIntelliGo.openTerminal', () => {
    const terminal = vscode.window.createTerminal({
      name: 'Django IntelliGo PTY',
      pty: new ManagePyTerminal(),
      iconPath: new vscode.ThemeIcon('terminal')
    });
    terminal.show();
  });

  const profileProvider = vscode.window.registerTerminalProfileProvider('djangoIntelliGo.ptyProfile', {
    provideTerminalProfile(): vscode.TerminalProfile {
      return new vscode.TerminalProfile({
        name: 'Django IntelliGo PTY',
        pty: new ManagePyTerminal()
      });
    }
  });

  // Manual index trigger command
  const indexCommand = vscode.commands.registerCommand('djangoIntelliGo.indexProject', async () => {
    try {
      const config = ConfigManager.getInstance();
      const projects = config.getProjects();
      
      // If there are configured projects, use them
      if (projects.length > 0) {
        const items = projects.map(p => ({ 
          label: p.name, 
          description: p.rootPath,
          project: p
        }));
        
        // Add option to index workspace folders
        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.length > 0) {
          items.push({
            label: '$(folder) Index workspace folder',
            description: 'Auto-detect Django project in workspace',
            project: null as any
          });
        }
        
        const pick = await vscode.window.showQuickPick(items, { 
          title: 'Select Django project to index'
        });
        
        if (!pick) return;
        
        if (pick.project) {
          // Index configured project
          const project = pick.project;
          logInfo(`Manual index triggered for configured project: ${project.name}`);
          
          await vscode.window.withProgress({ 
            location: vscode.ProgressLocation.Notification, 
            title: `Indexing Django project: ${project.name}...`, 
            cancellable: false 
          }, async () => {
            const timeout = config.getIndexTimeout();
            const templateRoots = project.templateRoots;
            
            // Set environment variables if needed
            if (project.settingsModule) {
              process.env.DJANGO_SETTINGS_MODULE = project.settingsModule;
            }
            
            await DjangoIndexer.indexProject(project.rootPath, templateRoots, 8, timeout).catch((e) => {
              logError(`Indexing failed: ${e?.message || e}`);
              throw e;
            });
          });
          
          vscode.window.showInformationMessage(`Django IntelliGo: Indexing complete for ${project.name}.`);
        } else {
          // Fall back to workspace folder selection
          await indexWorkspaceFolder();
        }
      } else {
        // No configured projects, use workspace folders
        await indexWorkspaceFolder();
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`Django IntelliGo: Indexing failed: ${e?.message || e}`);
    }
  });
  
  async function indexWorkspaceFolder() {
    const folders = vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) {
      vscode.window.showWarningMessage('No workspace folder open to index.');
      return;
    }
    
    let target = folders[0]!.uri.fsPath;
    if (folders.length > 1) {
      const pick = await vscode.window.showQuickPick(
        folders.map(f => ({ label: f.name, description: f.uri.fsPath })),
        { title: 'Select folder to index' }
      );
      if (!pick) return;
      target = pick.description || target;
    }
    
    logInfo(`Manual index triggered for: ${target}`);
    const config = ConfigManager.getInstance();
    const timeout = config.getIndexTimeout();
    
    await vscode.window.withProgress({ 
      location: vscode.ProgressLocation.Notification, 
      title: 'Indexing Django project...', 
      cancellable: false 
    }, async () => {
      await DjangoIndexer.indexProject(target, undefined, 8, timeout).catch((e) => {
        logError(`Indexing failed: ${e?.message || e}`);
        throw e;
      });
    });
    
    vscode.window.showInformationMessage('Django IntelliGo: Indexing complete.');
  }

  // Generate configuration command
  const generateConfigCommand = vscode.commands.registerCommand('djangoIntelliGo.generateConfig', async () => {
    try {
      const folders = vscode.workspace.workspaceFolders;
      if (!folders || folders.length === 0) {
        vscode.window.showWarningMessage('No workspace folder open.');
        return;
      }
      
      // Create sample configuration
      const sampleConfig = {
        "djangoIntelliGo.projects": [
          {
            "name": "My Django Project",
            "rootPath": ".",
            "managePyPath": "manage.py",
            "settingsModule": "myproject.settings",
            "pythonPath": "python",
            "templateRoots": ["templates"]
          }
        ],
        "djangoIntelliGo.autoDetect": true,
        "djangoIntelliGo.pythonPath": "python",
        "djangoIntelliGo.indexTimeout": 30000
      };
      
      const doc = await vscode.workspace.openTextDocument({
        content: JSON.stringify(sampleConfig, null, 2),
        language: 'json'
      });
      
      await vscode.window.showTextDocument(doc);
      
      vscode.window.showInformationMessage(
        'Sample configuration generated. Copy this to your .vscode/settings.json or user settings.',
        'Open Settings'
      ).then(selection => {
        if (selection === 'Open Settings') {
          vscode.commands.executeCommand('workbench.action.openSettings', 'djangoIntelliGo');
        }
      });
    } catch (e: any) {
      vscode.window.showErrorMessage(`Failed to generate configuration: ${e?.message || e}`);
    }
  });
  
  // Search commands
  const searchDjangoFiles = vscode.commands.registerCommand('djangoIntelliGo.searchDjangoFiles', async () => {
    const cwd = getActiveCwd();
    if (cwd) {
      const search = new SearchCommands(cwd);
      await search.searchDjangoFiles();
    } else {
      vscode.window.showWarningMessage('No Django project found. Open a workspace with manage.py.');
    }
  });

  const searchApps = vscode.commands.registerCommand('djangoIntelliGo.searchApps', async () => {
    const cwd = getActiveCwd();
    if (cwd) {
      const search = new SearchCommands(cwd);
      await search.searchApps();
    } else {
      vscode.window.showWarningMessage('No Django project found. Open a workspace with manage.py.');
    }
  });

  const searchUrlPatterns = vscode.commands.registerCommand('djangoIntelliGo.searchUrlPatterns', async () => {
    const cwd = getActiveCwd();
    if (cwd) {
      const search = new SearchCommands(cwd);
      await search.searchUrlPatterns();
    } else {
      vscode.window.showWarningMessage('No Django project found. Open a workspace with manage.py.');
    }
  });

  const globalSearch = vscode.commands.registerCommand('djangoIntelliGo.globalSearch', async () => {
    const cwd = getActiveCwd();
    if (cwd) {
      const search = new SearchCommands(cwd);
      await search.globalSearch();
    } else {
      vscode.window.showWarningMessage('No Django project found. Open a workspace with manage.py.');
    }
  });

  context.subscriptions.push(
    sayHello, openTerminal, profileProvider, indexCommand, generateConfigCommand,
    searchDjangoFiles, searchApps, searchUrlPatterns, globalSearch
  );

  // LSP providers: definition, references, codelens, completion, hover
  const selector: vscode.DocumentSelector = [
    { language: 'python', scheme: 'file' },
    { language: 'html', scheme: 'file' },
  ];
  const def = vscode.languages.registerDefinitionProvider(selector, new DjangoDefinitionProvider());
  const refs = vscode.languages.registerReferenceProvider(selector, new DjangoReferenceProvider());
  const lensPy = vscode.languages.registerCodeLensProvider({ language: 'python', scheme: 'file' }, new DjangoCodeLensProvider());
  const lensUrls = vscode.languages.registerCodeLensProvider({ language: 'python', scheme: 'file', pattern: '**/*urls.py' }, new DjangoCodeLensProvider());
  const links = vscode.languages.registerDocumentLinkProvider(selector, new DjangoDocumentLinkProvider());

  // New providers: completion and hover
  const completion = vscode.languages.registerCompletionItemProvider(
    selector,
    new DjangoCompletionProvider(),
    "'", '"'  // Trigger on quote characters
  );
  const hover = vscode.languages.registerHoverProvider(selector, new DjangoHoverProvider());

  context.subscriptions.push(def, refs, lensPy, lensUrls, links, completion, hover);

  // Auto index Django project when workspace opens if manage.py exists
  autoIndexOnWorkspaceOpen(context).catch((e) => { logError(`autoIndexOnWorkspaceOpen error: ${e?.message || e}`); });
}

export function deactivate() {
  disposeDjangoIndexer();
}

/**
 * Get the active Django project cwd
 */
function getActiveCwd(): string | null {
  const config = ConfigManager.getInstance();
  const projects = config.getProjects();

  // If there are configured projects, use the first one
  if (projects.length > 0) {
    return projects[0].rootPath;
  }

  // Otherwise, use the active editor's workspace folder
  const editor = vscode.window.activeTextEditor;
  if (editor) {
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (folder) {
      return folder.uri.fsPath;
    }
  }

  // Fall back to first workspace folder
  const folders = vscode.workspace.workspaceFolders;
  return folders?.[0]?.uri.fsPath || null;
}

async function autoIndexOnWorkspaceOpen(context: vscode.ExtensionContext) {
  const config = ConfigManager.getInstance();
  const projects = config.getProjects();
  const indexed = new Set<string>();
  
  // First, index configured projects
  for (const project of projects) {
    const validation = config.validateProject(project);
    if (!validation.valid) {
      logError(`Invalid project configuration for ${project.name}: ${validation.errors.join(', ')}`);
      continue;
    }
    
    if (!indexed.has(project.rootPath)) {
      indexed.add(project.rootPath);
      logInfo(`Auto-indexing configured Django project: ${project.name}`);
      
      // Set environment variables if needed
      if (project.settingsModule) {
        process.env.DJANGO_SETTINGS_MODULE = project.settingsModule;
      }
      
      const timeout = config.getIndexTimeout();
      DjangoIndexer.indexProject(project.rootPath, project.templateRoots, 8, timeout)
        .catch((e) => { logError(`Auto-index failed for ${project.name}: ${e?.message || e}`); });
    }
  }
  
  // If auto-detect is enabled, also look for manage.py files
  if (config.isAutoDetectEnabled()) {
    const folders = vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) return;

    const ignore = '{**/.venv/**,**/node_modules/**,**/dist/**,**/out/**,**/.git/**}';
    const found = await vscode.workspace.findFiles('**/manage.py', ignore, 5);
    
    for (const u of found) {
      const wf = vscode.workspace.getWorkspaceFolder(u);
      const root = wf?.uri.fsPath;
      if (!root || indexed.has(root)) continue;
      indexed.add(root);
      
      // Kick off indexing but don't block activation
      logInfo(`Auto-indexing Django project at: ${root}`);
      const timeout = config.getIndexTimeout();
      DjangoIndexer.indexProject(root, undefined, 8, timeout)
        .catch((e) => { logError(`Auto-index failed for ${root}: ${e?.message || e}`); });
    }
  }

  // Watch for manage.py creation/deletion and re-index
  const watcher = vscode.workspace.createFileSystemWatcher('**/manage.py');
  watcher.onDidCreate(async (uri) => {
    const wf = vscode.workspace.getWorkspaceFolder(uri);
    const root = wf?.uri.fsPath;
    if (root) {
      logInfo(`Detected manage.py create: re-index ${root}`);
      DjangoIndexer.indexProject(root).catch((e) => { logError(`Re-index (create) failed for ${root}: ${e?.message || e}`); });
    }
  });
  watcher.onDidChange(async (uri) => {
    const wf = vscode.workspace.getWorkspaceFolder(uri);
    const root = wf?.uri.fsPath;
    if (root) {
      logInfo(`Detected manage.py change: re-index ${root}`);
      DjangoIndexer.indexProject(root).catch((e) => { logError(`Re-index (change) failed for ${root}: ${e?.message || e}`); });
    }
  });
  watcher.onDidDelete(async (uri) => {
    const wf = vscode.workspace.getWorkspaceFolder(uri);
    const root = wf?.uri.fsPath;
    if (root) {
      logInfo(`Detected manage.py delete: re-index ${root}`);
      DjangoIndexer.indexProject(root).catch((e) => { logError(`Re-index (delete) failed for ${root}: ${e?.message || e}`); });
    }
  });
  context.subscriptions.push(watcher);
}
