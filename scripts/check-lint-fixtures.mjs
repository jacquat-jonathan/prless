import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtures = [
  {
    folder: 'src/bootstrap',
    filename: 'promise.ts',
    diagnostic: 'typescript(no-floating-promises)',
    fault: 'async function run() {}\nrun();',
    control: 'export {};\nasync function run() {}\nawait run();',
  },
  {
    folder: 'src/adapters/in/preact',
    filename: 'hooks.tsx',
    diagnostic: 'react-hooks(rules-of-hooks)',
    fault: `import { useState } from 'preact/hooks';
export function Component({ show }: { show: boolean }) {
  if (!show) return null;
  const [value] = useState(0);
  return <div>{value}</div>;
}`,
    control: `import { useState } from 'preact/hooks';
export function Component({ show }: { show: boolean }) {
  const [value] = useState(0);
  if (!show) return null;
  return <div>{value}</div>;
}`,
  },
  {
    folder: 'src/domain',
    filename: 'import.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../bootstrap/server';",
    control: "import type { Mode } from '../types';\nexport type { Mode };",
  },
  {
    folder: 'src/application',
    filename: 'storage-adapter.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../adapters/out/filesystem/store';",
    control: "import type { ReviewStorage } from '../review';\nexport type { ReviewStorage };",
  },
  {
    folder: 'src/domain',
    filename: 'application-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../application/review';",
    control: "import type { Mode } from '../../domain/types';\nexport type { Mode };",
  },
  {
    folder: 'src/domain',
    filename: 'adapter-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../adapters/out/filesystem/store';",
    control: "import type { Mode } from '../../domain/types';\nexport type { Mode };",
  },
  {
    folder: 'src/domain',
    filename: 'contract-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../contracts/http/review-contract';",
    control: "import type { Mode } from '../../domain/types';\nexport type { Mode };",
  },
  {
    folder: 'src/application',
    filename: 'contract-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../contracts/http/review-contract';",
    control: "import type { Mode } from '../../domain/types';\nexport type { Mode };",
  },
  {
    folder: 'src/application',
    filename: 'bootstrap-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../bootstrap/server';",
    control: "import type { Mode } from '../../domain/types';\nexport type { Mode };",
  },
  {
    folder: 'src/domain',
    filename: 'draft-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../application/draft';",
    control: "import type { AgentReview } from '../agent-review';\nexport type { AgentReview };",
  },
  {
    folder: 'src/application',
    filename: 'agent-boundary.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import '../../adapters/out/http/agent-client';",
    control: "import type { AgentReview } from '../../domain/agent-review';\nexport type { AgentReview };",
  },
  {
    folder: 'src/domain',
    filename: 'platform-storage.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import 'node:fs/promises';",
    control: "import type { Mode } from '../types';\nexport type { Mode };",
  },
  {
    folder: 'src/domain',
    filename: 'framework.ts',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import 'preact';",
    control: "import type { Comment } from '../types';\nexport type { Comment };",
  },
  {
    folder: 'src/adapters/in/preact/components',
    filename: 'network-import.tsx',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import { api } from '../../../../out/http/api';\nexport const load = api.repos;",
    control: "import type { RepoInfo } from '../../../../../contracts/http/review-contract';\nexport type { RepoInfo };",
  },
  {
    folder: 'src/adapters/in/preact/components',
    filename: 'agent-client-import.tsx',
    diagnostic: 'eslint(no-restricted-imports)',
    fault: "import { createAgentClient } from '../../../../out/http/agent-client';\nexport { createAgentClient };",
    control: "import type { AgentReview } from '../../../../../contracts/http/agent-contract';\nexport type { AgentReview };",
  },
  {
    folder: 'src/adapters/in/preact/components',
    filename: 'network-fetch.tsx',
    diagnostic: 'eslint(no-restricted-globals)',
    fault: "export const load = () => fetch('/api/repos');",
    control: "export const load = (read: () => Promise<unknown>) => read();",
  },
  {
    folder: 'src/adapters/in/preact/components',
    filename: 'network-events.tsx',
    diagnostic: 'eslint(no-restricted-globals)',
    fault: "export const subscribe = () => new window.EventSource('/api/repos/repo/events');",
    control: "export const subscribe = (listen: () => () => void) => listen();",
  },
];

for (const { folder, filename, diagnostic, fault, control } of fixtures) {
  const createdParent = mkdirSync(folder, { recursive: true });
  const directory = mkdtempSync(join(folder, 'lint-fixture-'));
  const file = join(directory, filename);
  try {
    for (const [contents, expectedStatus, expectedDiagnostics] of [
      [fault, 1, [diagnostic]],
      [control, 0, []],
    ]) {
      writeFileSync(file, contents);
      // npm adds the repository's pinned Oxlint binary to PATH.
      const result = spawnSync('oxlint', ['--type-aware', '--format', 'json', file], {
        encoding: 'utf8',
      });
      if (result.error) throw result.error;
      if (result.status !== expectedStatus) {
        throw new Error(`${file}: expected exit ${expectedStatus}, got ${result.status}\n${result.stdout}${result.stderr}`);
      }
      const errors = JSON.parse(result.stdout).diagnostics
        .filter(({ severity }) => severity === 'error')
        .map(({ code }) => code);
      if (JSON.stringify(errors) !== JSON.stringify(expectedDiagnostics)) {
        throw new Error(`${file}: expected errors ${expectedDiagnostics}, got ${errors}\n${result.stdout}`);
      }
    }
    console.log(`${diagnostic}: rejected fault, accepted control`);
  } finally {
    rmSync(directory, { recursive: true });
    if (createdParent) rmdirSync(createdParent);
  }
}

// The composition root is the one web entry point allowed to assemble both clients.
const entry = spawnSync('oxlint', ['--type-aware', '--format', 'json', 'src/bootstrap/browser.ts'], { encoding: 'utf8' });
if (entry.error) throw entry.error;
const entryErrors = JSON.parse(entry.stdout).diagnostics.filter(({ severity }) => severity === 'error');
if (entry.status !== 0 || entryErrors.length) throw new Error(`Composition root rejected: ${entry.stdout}${entry.stderr}`);
console.log('composition root: accepted classic and agent clients');
