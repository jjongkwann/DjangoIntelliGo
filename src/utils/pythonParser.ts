/**
 * Python Parser Utilities
 * Regex-based parsing for Django patterns
 * Merged from DjangoIntelliGo2
 */

import { ParsedInclude, ParsedReverse, ParsedStatic, ParsedUrl } from '../types/django';

export class PythonParser {

    /**
     * Parse include() function calls in urls.py
     */
    parseIncludes(content: string): ParsedInclude[] {
        const includes: ParsedInclude[] = [];
        const lines = content.split('\n');

        const includePatterns = [
            /include\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
            /include\s*\(\s*['"]([^'"]+)['"],\s*namespace\s*=\s*['"]([^'"]+)['"]\s*\)/g,
            /path\s*\([^,]*,\s*include\s*\(\s*['"]([^'"]+)['"]\s*\)/g
        ];

        lines.forEach((line, lineNumber) => {
            includePatterns.forEach(pattern => {
                let match;
                pattern.lastIndex = 0;

                while ((match = pattern.exec(line)) !== null) {
                    const module = match[1] || '';
                    const namespace = match[2] || undefined;
                    const startChar = match.index;
                    const endChar = match.index + match[0].length;

                    includes.push({
                        module,
                        namespace,
                        range: {
                            start: { line: lineNumber, character: startChar },
                            end: { line: lineNumber, character: endChar }
                        }
                    });
                }
            });
        });

        return includes;
    }

    /**
     * Parse reverse() function calls
     */
    parseReverse(content: string): ParsedReverse[] {
        const reverses: ParsedReverse[] = [];
        const lines = content.split('\n');

        const reversePatterns = [
            /reverse\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
            /reverse\s*\(\s*['"]([^:'"]+):([^'"]+)['"]\s*\)/g
        ];

        lines.forEach((line, lineNumber) => {
            reversePatterns.forEach(pattern => {
                let match;
                pattern.lastIndex = 0;

                while ((match = pattern.exec(line)) !== null) {
                    let viewName: string;
                    let namespace: string | undefined;

                    if (match[2]) {
                        namespace = match[1];
                        viewName = match[2];
                    } else {
                        viewName = match[1] || '';
                        if (viewName.includes(':')) {
                            const parts = viewName.split(':');
                            namespace = parts[0];
                            viewName = parts[1] || '';
                        }
                    }

                    const startChar = match.index;
                    const endChar = match.index + match[0].length;

                    reverses.push({
                        viewName,
                        namespace,
                        range: {
                            start: { line: lineNumber, character: startChar },
                            end: { line: lineNumber, character: endChar }
                        }
                    });
                }
            });
        });

        return reverses;
    }

    /**
     * Parse static() function calls
     */
    parseStatic(content: string): ParsedStatic[] {
        const statics: ParsedStatic[] = [];
        const lines = content.split('\n');

        const staticPatterns = [
            /static\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
            /STATIC_URL\s*\+\s*['"]([^'"]+)['"]/g
        ];

        lines.forEach((line, lineNumber) => {
            staticPatterns.forEach(pattern => {
                let match;
                pattern.lastIndex = 0;

                while ((match = pattern.exec(line)) !== null) {
                    const staticPath = match[1] || '';
                    const startChar = match.index;
                    const endChar = match.index + match[0].length;

                    statics.push({
                        path: staticPath,
                        range: {
                            start: { line: lineNumber, character: startChar },
                            end: { line: lineNumber, character: endChar }
                        }
                    });
                }
            });
        });

        return statics;
    }

    /**
     * Parse {% url %} template tags
     */
    parseUrlTags(content: string): ParsedUrl[] {
        const urls: ParsedUrl[] = [];
        const lines = content.split('\n');

        const urlTagPatterns = [
            /{%\s*url\s+['"]([^'"]+)['"]/g,
            /{%\s*url\s+['"]([^:'"]+):([^'"]+)['"]/g
        ];

        lines.forEach((line, lineNumber) => {
            urlTagPatterns.forEach(pattern => {
                let match;
                pattern.lastIndex = 0;

                while ((match = pattern.exec(line)) !== null) {
                    let name: string;
                    let namespace: string | undefined;

                    if (match[2]) {
                        namespace = match[1];
                        name = match[2];
                    } else {
                        name = match[1] || '';
                        if (name.includes(':')) {
                            const parts = name.split(':');
                            namespace = parts[0];
                            name = parts[1] || '';
                        }
                    }

                    const startChar = match.index;
                    const endChar = match.index + match[0].length;

                    urls.push({
                        name,
                        namespace,
                        range: {
                            start: { line: lineNumber, character: startChar },
                            end: { line: lineNumber, character: endChar }
                        }
                    });
                }
            });
        });

        return urls;
    }

    /**
     * Parse URL patterns in urls.py
     */
    parseUrlPatterns(content: string): { pattern: string; name?: string; view?: string; lineNumber: number }[] {
        const patterns: { pattern: string; name?: string; view?: string; lineNumber: number }[] = [];
        const lines = content.split('\n');

        lines.forEach((line, lineNumber) => {
            const pathMatch = line.match(/(?:path|re_path)\s*\(\s*['"]([^'"]+)['"]/);
            if (pathMatch && pathMatch[1]) {
                const pattern = pathMatch[1];
                const nameMatch = line.match(/name\s*=\s*['"]([^'"]+)['"]/);
                const name = nameMatch ? nameMatch[1] : '';
                const viewMatch = line.match(/,\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*,/);
                const view = viewMatch ? viewMatch[1] : undefined;

                patterns.push({
                    pattern,
                    name: name || '',
                    view,
                    lineNumber
                });
            }
        });

        return patterns;
    }

    /**
     * Parse Django model definitions
     */
    parseModels(content: string): { name: string; fields: string[]; lineNumber: number }[] {
        const models: { name: string; fields: string[]; lineNumber: number }[] = [];
        const lines = content.split('\n');

        let currentModel: { name: string; fields: string[]; lineNumber: number } | null = null;

        lines.forEach((line, lineNumber) => {
            const modelMatch = line.match(/^class\s+([A-Z][a-zA-Z0-9_]*)\s*\([^)]*models\.Model[^)]*\)/);
            if (modelMatch) {
                if (currentModel) {
                    models.push(currentModel);
                }
                currentModel = {
                    name: modelMatch[1] || '',
                    fields: [],
                    lineNumber
                };
                return;
            }

            if (currentModel) {
                const fieldMatch = line.match(/^\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*models\./);
                if (fieldMatch) {
                    currentModel.fields.push(fieldMatch[1] || '');
                }

                if (line.match(/^class\s/) || (line.match(/^\S/) && line.trim() !== '')) {
                    models.push(currentModel);
                    currentModel = null;
                }
            }
        });

        if (currentModel) {
            models.push(currentModel);
        }

        return models;
    }

    /**
     * Parse function/class definitions
     */
    parseDefinitions(content: string): { type: 'function' | 'class'; name: string; lineNumber: number }[] {
        const definitions: { type: 'function' | 'class'; name: string; lineNumber: number }[] = [];
        const lines = content.split('\n');

        lines.forEach((line, lineNumber) => {
            const funcMatch = line.match(/^def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
            if (funcMatch) {
                definitions.push({
                    type: 'function',
                    name: funcMatch[1] || '',
                    lineNumber
                });
                return;
            }

            const classMatch = line.match(/^class\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*[:(]/);
            if (classMatch) {
                definitions.push({
                    type: 'class',
                    name: classMatch[1] || '',
                    lineNumber
                });
            }
        });

        return definitions;
    }

    /**
     * Check if position is inside a reverse() call
     */
    isInReverseCall(line: string, character: number): boolean {
        const beforeCursor = line.substring(0, character);
        const reverseMatch = beforeCursor.match(/reverse\s*\(\s*['"]([^'"]*)$/);
        return reverseMatch !== null;
    }

    /**
     * Check if position is inside an include() call
     */
    isInIncludeCall(line: string, character: number): boolean {
        const beforeCursor = line.substring(0, character);
        const includeMatch = beforeCursor.match(/include\s*\(\s*['"]([^'"]*)$/);
        return includeMatch !== null;
    }

    /**
     * Check if position is inside a {% url %} tag
     */
    isInUrlTag(line: string, character: number): boolean {
        const beforeCursor = line.substring(0, character);
        const urlMatch = beforeCursor.match(/{%\s*url\s+['"]([^'"]*)$/);
        return urlMatch !== null;
    }

    /**
     * Extract the partial URL name being typed
     */
    getPartialUrlName(line: string, character: number): string | null {
        const beforeCursor = line.substring(0, character);

        // Check reverse()
        let match = beforeCursor.match(/reverse\s*\(\s*['"]([^'"]*)$/);
        if (match) return match[1];

        // Check {% url %}
        match = beforeCursor.match(/{%\s*url\s+['"]([^'"]*)$/);
        if (match) return match[1];

        return null;
    }

    /**
     * Extract the partial module name being typed in include()
     */
    getPartialIncludeModule(line: string, character: number): string | null {
        const beforeCursor = line.substring(0, character);
        const match = beforeCursor.match(/include\s*\(\s*['"]([^'"]*)$/);
        return match ? match[1] : null;
    }
}
