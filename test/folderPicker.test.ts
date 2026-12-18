import { expect, it } from 'vitest';
import { folderPicker, macFolderPicker } from '../src/adapters/out/os/folder-picker';

const answering = (error: Error | null, stdout: string, stderr = '') =>
  macFolderPicker((file, args, done) => {
    expect(file).toBe('osascript');
    expect(args[1]).toContain('choose folder');
    done(error, stdout, stderr);
  });

it('returns the chosen folder without its trailing slash, keeping the root', async () => {
  expect(await answering(null, '/Users/me/project/\n')()).toBe('/Users/me/project');
  expect(await answering(null, '/\n')()).toBe('/');
  expect(await answering(null, '\n')()).toBeNull();
});

it('resolves null when the user cancels and fails on any other error', async () => {
  expect(await answering(new Error('exit 1'), '', 'execution error: User canceled. (-128)')()).toBeNull();
  await expect(answering(new Error('exit 1'), '', 'not allowed\n')()).rejects.toThrow('not allowed');
  await expect(answering(new Error('spawn failed'), '', '')()).rejects.toThrow('spawn failed');
});

it('has a picker on macOS only', () => {
  expect(folderPicker('darwin')).toBeTypeOf('function');
  expect(folderPicker('linux')).toBeNull();
});
