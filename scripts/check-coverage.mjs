import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const metrics = ['statements', 'branches', 'functions', 'lines'];
const minimumPercent = 90;
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const ownership = readJson('scripts/coverage-modules.json');
const { total: projectTotal, ...coverage } = readJson('coverage/coverage-summary.json');
const files = new Map(Object.entries(coverage).map(([path, counters]) => [
  relative(process.cwd(), path).split(sep).join('/'), counters,
]));
const mapped = new Set();
const modules = {};
const failures = [];

for (const [module, paths] of Object.entries(ownership)) {
  const aggregate = Object.fromEntries(metrics.map(metric => [metric, { covered: 0, total: 0 }]));
  for (const path of paths) {
    if (mapped.has(path)) failures.push(`${path} has more than one coverage owner`);
    mapped.add(path);
    const counters = files.get(path);
    if (!counters) {
      failures.push(`${path} is in the coverage map but missing from the V8 report`);
      continue;
    }
    for (const metric of metrics) {
      aggregate[metric].covered += counters[metric].covered;
      aggregate[metric].total += counters[metric].total;
    }
  }
  modules[module] = aggregate;
  for (const metric of metrics) {
    const actual = aggregate[metric];
    if (actual.total && actual.covered * 100 < minimumPercent * actual.total) {
      failures.push(`${module} ${metric}: ${actual.covered}/${actual.total} is below ${minimumPercent}%`);
    }
  }
}

// Check the filesystem as well as the report so a newly excluded source cannot
// disappear from coverage before it has been assigned to a module.
for (const entry of readdirSync('src', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
  const path = join(entry.parentPath, entry.name).split(sep).join('/');
  if (!mapped.has(path)) failures.push(`${path} has no coverage owner`);
  if (!files.has(path)) failures.push(`${path} is missing from the V8 report`);
}

const format = ({ covered, total }) => total
  ? `${covered}/${total} (${(100 * covered / total).toFixed(2)}%)`
  : '0/0 (n/a)';
const header = '| Module | Statements | Branches | Functions | Lines |';
const separator = '| --- | ---: | ---: | ---: | ---: |';
const rows = Object.entries({ ...modules, 'Project total': projectTotal })
  .map(([module, counters]) => `| ${module} | ${metrics.map(metric => format(counters[metric])).join(' | ')} |`);
const report = ['## Module coverage', '', header, separator, ...rows];
if (failures.length) report.push('', '### Coverage gate failures', '', ...failures.map(failure => `- ${failure}`));
writeFileSync('coverage/modules.md', report.join('\n') + '\n');
writeFileSync('coverage/modules.json', JSON.stringify(modules, null, 2) + '\n');
console.log(report.join('\n'));
if (failures.length) process.exitCode = 1;
