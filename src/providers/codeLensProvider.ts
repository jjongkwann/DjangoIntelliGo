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

export class DjangoCodeLensProvider implements vscode.CodeLensProvider {
  private cachedIndex: any = null;

  async provideCodeLenses(document: vscode.TextDocument, _token: vscode.CancellationToken): Promise<vscode.CodeLens[] | undefined> {
    const cwd = getCwdForUri(document.uri);
    if (!cwd) return undefined;
    try {
      const lenses = await DjangoIndexer.codeLensFor(cwd, document.uri.fsPath);
      const res: vscode.CodeLens[] = [];
      
      // Get the index data for navigation
      try {
        this.cachedIndex = await DjangoIndexer.getIndex(cwd);
      } catch (_) {
        // Index might not be ready yet
      }

      for (const l of lenses) {
        const range = new vscode.Range(
          new vscode.Position(Math.max(0, (l.range?.start?.line ?? 1) - 1), l.range?.start?.character ?? 0),
          new vscode.Position(Math.max(0, (l.range?.end?.line ?? 1) - 1), l.range?.end?.character ?? 0),
        );
        
        // Parse the title to extract information
        const title = l.command?.title || 'Django Info';
        
        // Check if this is a URL pattern (in urls.py)
        if (title.includes('View:')) {
          // This is a URL pattern pointing to a view
          const viewMatch = title.match(/View:\s*([\w.]+)/);
          const templateMatch = title.match(/Templates:\s*(\d+)/);
          
          if (viewMatch) {
            const viewName = viewMatch[1];
            const templateCount = templateMatch ? parseInt(templateMatch[1]) : 0;
            
            // Create clickable lens to go to view
            const viewLens = new vscode.CodeLens(range);
            (viewLens as any).__kind = 'url-to-view';
            (viewLens as any).__viewName = viewName;
            (viewLens as any).__line = l.range?.start?.line ?? 1;
            (viewLens as any).__file = document.uri.fsPath;
            (viewLens as any).__cwd = cwd;
            res.push(viewLens);
            
            // If templates exist, add template lens
            if (templateCount > 0) {
              const templateLens = new vscode.CodeLens(range);
              (templateLens as any).__kind = 'url-to-templates';
              (templateLens as any).__viewName = viewName;
              (templateLens as any).__line = l.range?.start?.line ?? 1;
              (templateLens as any).__file = document.uri.fsPath;
              (templateLens as any).__cwd = cwd;
              res.push(templateLens);
            }
          } else if (title === 'Unresolved view') {
            // Handle unresolved views
            const infoLens = new vscode.CodeLens(range, {
              title: '⚠️ Unresolved view',
              command: ''
            });
            res.push(infoLens);
          }
        } else {
          // This is a view with URLs and templates (in views.py)
          const urlMatch = title.match(/URLs:\s*(\d+)/);
          const templateMatch = title.match(/Templates:\s*(\d+)/);
          const urlCount = urlMatch ? parseInt(urlMatch[1]) : 0;
          const templateCount = templateMatch ? parseInt(templateMatch[1]) : 0;

          // Create URL CodeLens
          if (urlCount > 0) {
            const urlLens = new vscode.CodeLens(range);
            (urlLens as any).__kind = 'urls';
            (urlLens as any).__line = l.range?.start?.line ?? 1;
            (urlLens as any).__file = document.uri.fsPath;
            (urlLens as any).__cwd = cwd;
            res.push(urlLens);
          }

          // Create Template CodeLens
          if (templateCount > 0) {
            const templateLens = new vscode.CodeLens(range);
            (templateLens as any).__kind = 'templates';
            (templateLens as any).__line = l.range?.start?.line ?? 1;
            (templateLens as any).__file = document.uri.fsPath;
            (templateLens as any).__cwd = cwd;
            res.push(templateLens);
          }

          // If no URLs or templates, show info lens
          if (urlCount === 0 && templateCount === 0) {
            const infoLens = new vscode.CodeLens(range, {
              title: title,
              command: ''
            });
            res.push(infoLens);
          }
        }
      }
      return res;
    } catch (_e) {
      return undefined;
    }
  }

  async resolveCodeLens(codeLens: vscode.CodeLens, _token: vscode.CancellationToken): Promise<vscode.CodeLens | undefined> {
    const kind = (codeLens as any).__kind as string | undefined;
    const line = (codeLens as any).__line as number | undefined;
    const file = (codeLens as any).__file as string | undefined;
    const cwd = (codeLens as any).__cwd as string | undefined;
    const viewName = (codeLens as any).__viewName as string | undefined;
    
    if (!kind || !file || !cwd) return codeLens;

    try {
      // Handle URL to View navigation
      if (kind === 'url-to-view' && viewName) {
        const view = this.cachedIndex?.views?.[viewName];
        if (view) {
          const location = new vscode.Location(
            vscode.Uri.file(view.filepath),
            new vscode.Range(
              new vscode.Position(Math.max(0, view.lineno - 1), 0),
              new vscode.Position(Math.max(0, view.lineno), 0)
            )
          );
          
          codeLens.command = {
            title: `Go to View: ${viewName}`,
            command: 'vscode.open',
            arguments: [location.uri, { selection: location.range }]
          };
        }
        return codeLens;
      }
      
      // Handle URL to Templates navigation
      if (kind === 'url-to-templates' && viewName) {
        const view = this.cachedIndex?.views?.[viewName];
        if (view && view.templates) {
          const templates = [];
          for (const templateName of view.templates) {
            const template = this.cachedIndex?.templates?.[templateName];
            if (template) {
              templates.push(template);
            }
          }
          
          if (templates.length > 0) {
            const locations = templates.map(t => new vscode.Location(
              vscode.Uri.file(t.files[0]),
              new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0))
            ));
            
            codeLens.command = {
              title: `Go to Template${templates.length > 1 ? 's' : ''} (${templates.length})`,
              command: templates.length === 1 ? 'vscode.open' : 'editor.action.goToLocations',
              arguments: templates.length === 1
                ? [locations[0].uri]
                : [vscode.Uri.file(file), codeLens.range.start, locations, 'gotoAndPeek']
            };
          }
        }
        return codeLens;
      }

      // Get the view at this location for view files
      const viewKey = this.findViewAtLine(file, line);
      if (!viewKey) return codeLens;

      if (kind === 'urls') {
        const urls = this.findUrlsForView(viewKey);
        if (urls.length === 0) return codeLens;
        
        const locations = urls.map(u => new vscode.Location(
          vscode.Uri.file(u.filepath),
          new vscode.Range(
            new vscode.Position(Math.max(0, u.lineno - 1), 0),
            new vscode.Position(Math.max(0, u.lineno), 0)
          )
        ));

        codeLens.command = {
          title: `Go to URL${urls.length > 1 ? 's' : ''} (${urls.length})`,
          command: urls.length === 1 ? 'vscode.open' : 'editor.action.goToLocations',
          arguments: urls.length === 1 
            ? [locations[0].uri, { selection: locations[0].range }]
            : [vscode.Uri.file(file), codeLens.range.start, locations, 'gotoAndPeek']
        };
      } else if (kind === 'templates') {
        const templates = this.findTemplatesForView(viewKey);
        if (templates.length === 0) return codeLens;
        
        const locations = templates.map(t => new vscode.Location(
          vscode.Uri.file(t.files[0]),
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0))
        ));

        codeLens.command = {
          title: `Go to Template${templates.length > 1 ? 's' : ''} (${templates.length})`,
          command: templates.length === 1 ? 'vscode.open' : 'editor.action.goToLocations',
          arguments: templates.length === 1
            ? [locations[0].uri]
            : [vscode.Uri.file(file), codeLens.range.start, locations, 'gotoAndPeek']
        };
      }
    } catch (_e) {
      // Fallback to simple info display
      codeLens.command = {
        title: kind === 'urls' ? 'URLs' : 'Templates',
        command: ''
      };
    }

    return codeLens;
  }

  private findViewAtLine(file: string, line?: number): string | null {
    if (!this.cachedIndex || !line) return null;
    
    for (const [viewKey, view] of Object.entries(this.cachedIndex.views || {})) {
      const v = view as any;
      if (v.filepath === file && Math.abs(v.lineno - line) <= 1) {
        return viewKey;
      }
    }
    return null;
  }

  private findUrlsForView(viewKey: string): any[] {
    if (!this.cachedIndex) return [];
    
    const urls = [];
    for (const up of this.cachedIndex.url_patterns || []) {
      if (up.view_resolved === viewKey) {
        urls.push(up);
      }
    }
    return urls;
  }

  private findTemplatesForView(viewKey: string): any[] {
    if (!this.cachedIndex) return [];
    
    const view = this.cachedIndex.views?.[viewKey];
    if (!view) return [];
    
    const templates = [];
    for (const templateName of view.templates || []) {
      const template = this.cachedIndex.templates?.[templateName];
      if (template) {
        templates.push(template);
      }
    }
    return templates;
  }
}

