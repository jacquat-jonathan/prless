import { execFile } from 'node:child_process';

/** Asks the user for a folder; null when they cancel. */
export type PickFolder = () => Promise<string | null>;

type Exec = (file: string, args: string[], done: (error: Error | null, stdout: string, stderr: string) => void) => void;

const defaultExec: Exec = (file, args, done) => {
  execFile(file, args, { encoding: 'utf8' }, (error, stdout, stderr) => done(error, stdout, stderr));
};

/** The macOS folder dialog, through AppleScript. */
export function macFolderPicker(exec: Exec = defaultExec): PickFolder {
  return () => new Promise((resolve, reject) => {
    exec('osascript', ['-e', 'POSIX path of (choose folder with prompt "Select a Git repository")'], (error, stdout, stderr) => {
      // -128 is AppleScript's "User canceled".
      if (error) return /-128|user cancel/i.test(stderr) ? resolve(null) : reject(new Error(stderr.trim() || error.message));
      const path = stdout.trim();
      resolve(path.length > 1 ? path.replace(/\/+$/, '') : path || null);
    });
  });
}

/** The folder picker of this platform, or null where there is none. */
export function folderPicker(platform: NodeJS.Platform = process.platform): PickFolder | null {
  return platform === 'darwin' ? macFolderPicker() : null;
}
