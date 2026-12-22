// Prints the changelog section of a release tag, and fails unless the tag, package.json and the changelog agree.
import { readFileSync } from 'node:fs';

const tag = process.argv[2] ?? '';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match version ${version} in package.json`);
const section = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).find(part => part.startsWith(`[${version}]`));
if (!section) throw new Error(`CHANGELOG.md has no section for ${version}`);
console.log(section.slice(section.indexOf('\n') + 1).trim());
