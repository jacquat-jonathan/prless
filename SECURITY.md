# Security

## Reporting a vulnerability

Please report it privately through **Security → Report a vulnerability** on this repository, not in a public issue.
Only the latest release gets fixes.

## What prless protects

prless runs a server on `127.0.0.1` that reads your repositories. It is meant to answer you, your browser and the agents
you start, and nobody else:

- **Other machines** cannot reach it: it listens on the loopback address only.
- **Web pages you visit** cannot use it: requests with a foreign `Host` or `Origin` are refused, which also stops DNS
  rebinding, and the page cannot be framed.
- **Other accounts on the machine** can reach the port, so every request needs a key. The key is in `server-key` in the
  data folder, readable by you alone, and prless puts it in the links it prints. Delete the file and restart prless to
  make a new one.
- **An agent review** has separate credentials for the reviewer and the agent. Only their digests are stored with the
  review. An agent cannot approve a review.

prless never writes into the repository under review. Programs that run under your own account can read its data folder,
as they can read the repositories themselves; prless does not protect against them.
