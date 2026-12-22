import { expect, it } from 'vitest';
import { editorLink, isEditorTemplate } from '../../src/adapters/in/preact/editor';

it.each([
  ['vscode', '/work/my app', 'src/a#1.ts', 'vscode://file/work/my%20app/src/a%231.ts:7'],
  ['cursor', '/work/app/', 'a.ts', 'cursor://file/work/app/a.ts:7'],
  ['windsurf', '/w', 'a.ts', 'windsurf://file/w/a.ts:7'],
  ['zed', '/w', 'a.ts', 'zed://file/w/a.ts:7'],
  ['jetbrains', '/w', 'a&b.ts', 'idea://open?file=/w/a%26b.ts&line=7'],
  ['vscode', 'C:\\work\\app', 'src/a.ts', 'vscode://file/C:/work/app/src/a.ts:7'],
] as const)('links a line for %s in %s', (editor, root, file, link) => {
  expect(editorLink(editor, '', root, file, 7)).toBe(link);
});

it('uses a template of the reader, and only one that opens an editor', () => {
  expect(editorLink('custom', ' my-ed://x?f={path}&l={line}&again={line} ', '/w', '$&.ts', 2)).toBe('my-ed://x?f=/w/%24%26.ts&l=2&again=2');
  expect(editorLink('none', 'x://{path}', '/w', 'a', 1)).toBeNull();
  for (const bad of ['', 'x://no-path', '{path}', 'JavaScript:alert("{path}")', 'data:text/html,{path}', 'https://x/{path}', 'file://{path}', 'blob:{path}', 'vbscript:{path}']) {
    expect(isEditorTemplate(bad), bad).toBe(false);
    expect(editorLink('custom', bad, '/w', 'a', 1)).toBeNull();
  }
});
