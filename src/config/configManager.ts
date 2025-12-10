import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export interface DjangoProject {
  name: string;
  rootPath: string;
  managePyPath?: string;
  settingsModule?: string;
  pythonPath?: string;
  templateRoots?: string[];
}

export class ConfigManager {
  private static instance: ConfigManager;
  
  private constructor() {}
  
  static getInstance(): ConfigManager {
    if (!ConfigManager.instance) {
      ConfigManager.instance = new ConfigManager();
    }
    return ConfigManager.instance;
  }

  /**
   * Get all configured Django projects
   */
  getProjects(): DjangoProject[] {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<DjangoProject[]>('projects', []);
  }

  /**
   * Get project for a specific file
   */
  getProjectForFile(fileUri: vscode.Uri): DjangoProject | null {
    const projects = this.getProjects();
    const filePath = fileUri.fsPath;
    
    // Find the project that contains this file
    for (const project of projects) {
      const absoluteRootPath = this.resolveProjectPath(project.rootPath);
      if (filePath.startsWith(absoluteRootPath)) {
        return this.resolveProjectPaths(project);
      }
    }
    
    // If no configured project found and autoDetect is enabled, try to find manage.py
    if (this.isAutoDetectEnabled()) {
      return this.autoDetectProject(fileUri);
    }
    
    return null;
  }

  /**
   * Get project by name
   */
  getProjectByName(name: string): DjangoProject | null {
    const projects = this.getProjects();
    const project = projects.find(p => p.name === name);
    return project ? this.resolveProjectPaths(project) : null;
  }

  /**
   * Check if auto-detection is enabled
   */
  isAutoDetectEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('autoDetect', true);
  }

  /**
   * Get the default Python path
   */
  getDefaultPythonPath(): string {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<string>('pythonPath', 'python');
  }

  /**
   * Get the index timeout
   */
  getIndexTimeout(): number {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<number>('indexTimeout', 30000);
  }

  /**
   * Check if URL navigation is enabled
   */
  isUrlNavigationEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('enableUrlNavigation', true);
  }

  /**
   * Check if model tracking is enabled
   */
  isModelTrackingEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('enableModelTracking', true);
  }

  /**
   * Check if static file navigation is enabled
   */
  isStaticFileNavigationEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('enableStaticFileNavigation', true);
  }

  /**
   * Check if completion is enabled
   */
  isCompletionEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('enableCompletion', true);
  }

  /**
   * Check if hover is enabled
   */
  isHoverEnabled(): boolean {
    const config = vscode.workspace.getConfiguration('djangoIntelliGo');
    return config.get<boolean>('enableHover', true);
  }

  /**
   * Auto-detect Django project from a file
   */
  private autoDetectProject(fileUri: vscode.Uri): DjangoProject | null {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
    if (!workspaceFolder) {
      return null;
    }

    // Look for manage.py in the workspace
    const managePyPath = this.findManagePy(workspaceFolder.uri.fsPath);
    if (!managePyPath) {
      return null;
    }

    const projectRoot = path.dirname(managePyPath);
    const projectName = path.basename(projectRoot);

    return {
      name: projectName,
      rootPath: projectRoot,
      managePyPath: 'manage.py',
      pythonPath: this.getDefaultPythonPath()
    };
  }

  /**
   * Find manage.py in a directory tree
   */
  private findManagePy(dir: string): string | null {
    // Check current directory
    const managePyPath = path.join(dir, 'manage.py');
    if (fs.existsSync(managePyPath)) {
      return managePyPath;
    }

    // Check subdirectories (max depth 3)
    const maxDepth = 3;
    const queue: { dir: string; depth: number }[] = [{ dir, depth: 0 }];
    
    while (queue.length > 0) {
      const { dir: currentDir, depth } = queue.shift()!;
      
      if (depth >= maxDepth) {
        continue;
      }

      try {
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
            const subDir = path.join(currentDir, entry.name);
            const subManagePy = path.join(subDir, 'manage.py');
            
            if (fs.existsSync(subManagePy)) {
              return subManagePy;
            }
            
            queue.push({ dir: subDir, depth: depth + 1 });
          }
        }
      } catch (error) {
        // Ignore directories we can't read
      }
    }

    return null;
  }

  /**
   * Resolve project paths to absolute paths
   */
  private resolveProjectPaths(project: DjangoProject): DjangoProject {
    const resolved = { ...project };
    
    // Resolve root path
    resolved.rootPath = this.resolveProjectPath(project.rootPath);
    
    // Resolve template roots
    if (project.templateRoots) {
      resolved.templateRoots = project.templateRoots.map(root => 
        path.isAbsolute(root) ? root : path.join(resolved.rootPath, root)
      );
    }
    
    // Use default Python path if not specified
    if (!resolved.pythonPath) {
      resolved.pythonPath = this.getDefaultPythonPath();
    }
    
    // Default manage.py path
    if (!resolved.managePyPath) {
      resolved.managePyPath = 'manage.py';
    }
    
    return resolved;
  }

  /**
   * Resolve a project path to absolute path
   */
  private resolveProjectPath(projectPath: string): string {
    if (path.isAbsolute(projectPath)) {
      return projectPath;
    }
    
    // Try to resolve relative to workspace folders
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders && workspaceFolders.length > 0) {
      for (const folder of workspaceFolders) {
        const absolutePath = path.join(folder.uri.fsPath, projectPath);
        if (fs.existsSync(absolutePath)) {
          return absolutePath;
        }
      }
      
      // If not found, use first workspace folder as base
      return path.join(workspaceFolders[0].uri.fsPath, projectPath);
    }
    
    return projectPath;
  }

  /**
   * Validate a project configuration
   */
  validateProject(project: DjangoProject): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    
    if (!project.name) {
      errors.push('Project name is required');
    }
    
    if (!project.rootPath) {
      errors.push('Project root path is required');
    } else {
      const absolutePath = this.resolveProjectPath(project.rootPath);
      if (!fs.existsSync(absolutePath)) {
        errors.push(`Project root path does not exist: ${absolutePath}`);
      }
    }
    
    if (project.managePyPath) {
      const managePyPath = path.isAbsolute(project.managePyPath) 
        ? project.managePyPath 
        : path.join(this.resolveProjectPath(project.rootPath), project.managePyPath);
      
      if (!fs.existsSync(managePyPath)) {
        errors.push(`manage.py not found at: ${managePyPath}`);
      }
    }
    
    return {
      valid: errors.length === 0,
      errors
    };
  }
}