# Contributing

## Setup

You need Git and the Node version in `.node-version` (22.22 or later works).

```sh
npm ci
npm run build
node bin/prless .    # review this checkout with your build
```

For a page that reloads as you edit, run `npm run dev`.

## Checks

| Command | What it checks |
|---|---|
| `npm run typecheck`, `npm run lint` | Types, lint and the import rules between layers |
| `npm test` | Unit tests |
| `npm run test:coverage` | The same with coverage, at least 90% for each module in `scripts/coverage-modules.json` |
| `npm run test:e2e` | The built page in a browser; build first |
| `npm run smoke` | The packed npm package, installed and run; build first |
| `npm run test:mutations -- main` | Mutation tests of the files changed since `main` |

CI runs all of them, and installs and runs the package on Linux, macOS and Windows.

## Layout

- `src/domain`: the rules of a review. It imports nothing from the other layers.
- `src/application`: use cases and the page's session. It imports only the domain.
- `src/contracts`: the shapes that cross HTTP and the checks on them.
- `src/adapters`: Git, files, HTTP, the command line, MCP and the Preact page.
- `src/bootstrap`: puts them together.

The linter enforces these imports. A new source file must be listed in one module of `scripts/coverage-modules.json`.

Two rules hold everywhere: prless never writes into the repository under review, and a stored file it cannot read is kept,
not overwritten.

## Releasing

1. Set the version in `package.json` (`npm version --no-git-tag-version <version>`) and move the changelog's
   `Unreleased` notes under `## [<version>]`.
2. Merge that to `main`, then push the tag `v<version>`.

The publish workflow checks that the tag, the package and the changelog agree, runs every check, publishes to npm and
creates the GitHub release with the changelog's notes.

It publishes through npm [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no token is stored. npm can
only be told to trust the workflow once the package exists, so the very first version is published by hand
(`npm publish --access public` from a clean checkout). Then, in the package's settings on npmjs.com, add this repository
with the workflow `publish.yml` as trusted publisher. A tag whose version is already on npm skips the npm step and still
creates the GitHub release.
