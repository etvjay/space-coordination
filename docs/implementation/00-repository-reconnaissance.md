# 00 — Repository Reconnaissance Protocol

## Purpose

The first implementation action is to establish repository ground truth. Do not scaffold, install, refactor or overwrite anything before this inspection is complete.

## 1. Locate and identify the project

Record:

- absolute repository path;
- repository name and remote URL, if configured;
- current branch and commit hash;
- whether the working tree is clean;
- whether the project was created during the official build window;
- the exact folder the user expects to be modified.

Run from the repository root:

```bash
pwd
git rev-parse --show-toplevel
git remote -v
git branch --show-current
git rev-parse HEAD
git status --short --branch
git log -5 --oneline --decorate
```

If a command fails because the folder is not a Git repository, record the failure and inspect the location. Do not initialize Git in a parent folder by accident.

## 2. Protect existing work

Before changing files:

```bash
git status --short
```

If there are uncommitted changes:

- inspect `git diff` and `git diff --cached`;
- do not discard, reset, stash or overwrite user changes without explicit authorization;
- identify generated files and local configuration separately;
- record the starting state in the reconnaissance report.

Never put `.env`, API keys, service-role keys, tokens, private keys or user data in a commit or report.

## 3. Read project instructions and documentation

Look for and read:

```text
AGENTS.md
CLAUDE.md
README.md
CONTRIBUTING.md
package.json / pyproject.toml / Cargo.toml / go.mod
lockfiles
.env.example / .env.local.example
Dockerfile / compose files
vercel.json / railway.json / render.yaml / fly.toml
migration directories
existing API specifications
existing test instructions
```

Also inspect nested `AGENTS.md` files in folders that may be modified. More local instructions can override generic conventions.

## 4. Map existing application surfaces

Inspect at least:

- frontend framework, routes and component system;
- backend routes, server actions or API handlers;
- database client, schema and migrations;
- authentication and authorization;
- file/object storage;
- background jobs or queue;
- real-time subscriptions or event handling;
- model/provider integrations;
- telemetry, logging and error tracking;
- automated tests and CI;
- deployment configuration.

Use focused listing commands rather than dumping an entire repository:

```bash
find . -maxdepth 3 -type f \
  -not -path './node_modules/*' \
  -not -path './.git/*' \
  | sort | sed -n '1,260p'
```

For JavaScript/TypeScript repositories:

```bash
cat package.json
find . -maxdepth 3 -type f \( -name '*config*' -o -name '*.config.*' \) \
  -not -path './node_modules/*' | sort
```

Do not print secret values. Inspect environment variable names only, for example:

```bash
awk -F= '/^[A-Za-z_][A-Za-z0-9_]*=/ {print $1 "=<redacted>"}' .env.example 2>/dev/null
```

## 5. Establish the baseline

Use existing commands from the repository instructions. At minimum, where applicable:

```bash
# Choose the commands actually defined by the repository.
npm run lint
npm run typecheck
npm test
npm run build
```

Do not invent scripts or mark absent scripts as passing. Record each as `PASS`, `FAIL`, `NOT CONFIGURED` or `NOT RUN`.

If the app is already deployed, inspect its current deployment and environment configuration through the available account tooling. Do not infer a deployment URL from project name.

## 6. Inspect current infrastructure

Determine whether the following already exist and are usable:

| Capability | Evidence required |
|---|---|
| Database | Provider, schema/migration status, connection path, environment variable names |
| Authentication | Provider, user model, session validation, route protection |
| Storage | Provider, bucket/container, private/public policy, signed URL mechanism |
| Worker | Existing queue, invocation model, retry and timeout behaviour |
| Real time | SSE, WebSocket, managed realtime, polling or none |
| Fireworks | Nexus CLI connected, API key presence by variable name only, API access test result |
| Hosting | Provider, project, deployment command, environment setup |
| Domain | Known verified URL, DNS and TLS state |

Do not make network calls that mutate production state during reconnaissance.

## 7. Nexus readiness check

The current published Nexus CLI repository describes a Node.js 22+ requirement for the installer, plus Bash; Git is required for the custom source/SSH install path. Confirm the local version and supported harness before changing configuration.

```bash
node --version
bash --version | head -n 1
command -v nexus && nexus --version
nexus status --json
```

If Nexus is not installed or the current harness is not connected, follow `04-runtime-and-fireworks-integration.md`. Never print the API key. Nexus CLI has its own sign-in flow; an exported `FIREWORKS_API_KEY` is not proof that Nexus is logged in.

## 8. Reconnaissance report format

Create `docs/implementation/reconnaissance.md` with:

```markdown
# Repository Reconnaissance

- Inspected at:
- Repository path:
- Remote:
- Branch:
- Commit:
- Working tree:
- Buildathon project-origin evidence:

## Existing stack
- Frontend:
- Backend:
- Database:
- Auth:
- Storage:
- Worker:
- Realtime:
- Hosting:
- Tests:

## Baseline
| Check | Command | Result | Evidence |

## Existing reusable modules
| Capability | File/path | Reuse or change | Reason |

## Gaps against implementation handoff
| Required capability | Existing state | Required change | Priority |

## Risks and blockers

## Recommended implementation sequence
```

## 9. Decision gate

Only proceed to technical implementation after the report answers:

1. What is already working?
2. What is missing?
3. What must be reused?
4. What would a migration break?
5. What is the smallest path to the required vertical slice?

If the current project already contains a functioning application, do not rebuild it from scratch. Adapt the domain model to its existing structure and document any deviations.
