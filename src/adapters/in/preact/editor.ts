export type EditorChoice = 'none' | 'vscode' | 'cursor' | 'windsurf' | 'zed' | 'jetbrains' | 'custom';
export const EDITORS: readonly [EditorChoice, string][] = [
  ['none', 'None'], ['vscode', 'VS Code'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf'], ['zed', 'Zed'], ['jetbrains', 'JetBrains IDE'], ['custom', 'Other…'],
];

const TEMPLATES: Record<Exclude<EditorChoice, 'none' | 'custom'>, string> = {
  vscode: 'vscode://file{path}:{line}',
  cursor: 'cursor://file{path}:{line}',
  windsurf: 'windsurf://file{path}:{line}',
  zed: 'zed://file{path}:{line}',
  jetbrains: 'idea://open?file={path}&line={line}',
};

/** Schemes that run or show something in the browser itself rather than open an editor. */
const BROWSER_SCHEMES = /^(?:javascript|data|blob|vbscript|file|about|https?|view-source):/i;

/** Whether a template names an editor's own scheme and where the path goes. */
export function isEditorTemplate(template: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(template) && !BROWSER_SCHEMES.test(template) && template.includes('{path}');
}

/** The link that opens a line of a file of the checkout in the chosen editor, or null without one. */
export function editorLink(choice: EditorChoice, custom: string, root: string, file: string, line: number): string | null {
  if (choice === 'none') return null;
  const template = choice === 'custom' ? custom.trim() : TEMPLATES[choice];
  if (!isEditorTemplate(template)) return null;
  const absolute = `${root.replace(/\\/g, '/').replace(/\/$/, '')}/${file}`;
  const path = (absolute.startsWith('/') ? absolute : `/${absolute}`).split('/').map(encodeURIComponent).join('/').replace(/^\/([a-z])%3A\//i, '/$1:/');
  return template.replaceAll('{path}', () => path).replaceAll('{line}', String(line));
}
