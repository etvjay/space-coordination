#!/usr/bin/env node
/**
 * spacecoord — the SpaceCoord operator CLI.
 *
 * A zero-runtime-dependency Node CLI (>= 20; pure node: fetch/crypto/fs) that drives the
 * full product lifecycle over the real public API (/api/v1): auth, goals, source spaces,
 * mandates, documents, tasks, agent executions (Fireworks Nexus Auto), deterministic
 * verification, human acceptance and decision dossiers.
 *
 * Design principles (adapted from Factory's `droid exec` and the Fireworks SDKs; see
 * docs/cli.md for the cited sources):
 *   - Headless first: inputs via flags or files, machine output via --json envelopes,
 *     stable exit codes (0 success / 1 domain / 2 usage), secrets via env or auth file —
 *     never argv.
 *   - Durable state: every mutation is an idempotent command with an Idempotency-Key
 *     (fresh UUID per run by default; reuse --key to replay after a failure).
 *   - Visible telemetry: served model, provider cost, duration and request ids are
 *     surfaced in human output and present in the --json envelope.
 *   - Verification and acceptance are separate commands; acceptance requires an explicit
 *     reason and refuses to wave a failed verification through.
 */

import { pathToFileURL } from "node:url";
import { DomainError, UsageError, errorEnvelope } from "./lib/errors.mjs";
import { parseArgs } from "./lib/args.mjs";
import { resolveConfig } from "./lib/config.mjs";
import { createClient } from "./lib/http.mjs";
import { makePrinter, short } from "./lib/print.mjs";
import { readAuthFile } from "./lib/authfile.mjs";
import * as authCmd from "./lib/commands/auth.mjs";
import * as memberCmd from "./lib/commands/member.mjs";
import * as goalCmd from "./lib/commands/goal.mjs";
import * as spaceCmd from "./lib/commands/space.mjs";
import * as agentCmd from "./lib/commands/agent.mjs";
import * as documentCmd from "./lib/commands/document.mjs";
import * as taskCmd from "./lib/commands/task.mjs";
import * as runCmd from "./lib/commands/run.mjs";
import verifyCmd from "./lib/commands/verify.mjs";
import acceptCmd from "./lib/commands/accept.mjs";
import dossierCmd from "./lib/commands/dossier.mjs";
import demoCmd from "./lib/commands/demo.mjs";
import healthCmd from "./lib/commands/health.mjs";
import * as visibilityCmd from "./lib/commands/visibility.mjs";

// ---------------------------------------------------------------------------
// Command registry
// ---------------------------------------------------------------------------

const GLOBAL_FLAGS = {
  url: { value: true },
  json: {},
  key: { value: true },
  timeout: { value: true },
  token: { value: true },
  config: { value: true },
  "env-file": { value: true },
  quiet: {},
};

const GROUPS = {
  auth: {
    description: "session credentials (signup | login | status | logout | forgot-password | reset-password | verify-email)",
    subcommands: {
      signup: authCmd.signup,
      login: authCmd.login,
      status: authCmd.status,
      logout: authCmd.logout,
      "forgot-password": authCmd.forgotPassword,
      "reset-password": authCmd.resetPassword,
      "verify-email": authCmd.verifyEmail,
    },
  },
  member: { description: "Goal Space roster and per-Source-Space roles (list | grant | revoke)", subcommands: memberCmd },
  goal: { description: "Goal Spaces (create | list | show)", subcommands: goalCmd },
  space: { description: "Source Spaces + agent mandates (create | mandate)", subcommands: spaceCmd },
  agent: { description: "agent principals (create)", subcommands: agentCmd },
  document: { description: "PDF upload + extraction (put | extract | show | list)", subcommands: documentCmd },
  task: { description: "tasks + state machine (create | show | transition)", subcommands: taskCmd },
  run: { description: "agent executions (start | show)", subcommands: runCmd },
  verify: { description: "deterministic evidence verification", command: verifyCmd },
  accept: { description: "human acceptance decision", command: acceptCmd },
  dossier: { description: "decision dossier (export)", subcommands: { export: dossierCmd } },
  demo: { description: "one-command full-chain smoke on the staged demo task", command: demoCmd },
  health: { description: "deployment status + mode (GET /api/health)", command: healthCmd },
  runtimes: { description: "execution runtime adapters and which are configured", command: visibilityCmd.runtimes },
  performance: { description: "how agents and humans performed on a goal", command: visibilityCmd.performance },
  assess: { description: "advisory support assessment of evidence anchors", command: visibilityCmd.assess },
};

const ROOT_HELP = `spacecoord — coordination and assurance for human-agent work, from the terminal

Usage: spacecoord [global options] <command> [subcommand] [options] [args]

Commands:
${Object.entries(GROUPS)
  .map(([name, group]) => `  ${name.padEnd(10)} ${group.description}`)
  .join("\n")}

Global options:
  --url <base>     API base URL (env SPACECOORD_URL; default https://space-coordination-chi.vercel.app)
  --json           machine output: {ok:true,data} on stdout; errors {ok:false,error} on stderr
  --key <id>       Idempotency-Key for the mutation (default: fresh UUID; reuse to replay a retry)
  --timeout <ms>   request timeout in milliseconds (default 120000; env SPACECOORD_TIMEOUT)
  --token <t>      Bearer token for this invocation (env SPACECOORD_TOKEN) — CI-friendly
  --config <file>  JSON config: url, supabase_url, supabase_anon_key, demo_token, auth_file, timeout_ms
  --env-file <f>   KEY=VALUE env file (e.g. .env.local with NEXT_PUBLIC_SUPABASE_*)
  --quiet          suppress progress/telemetry on stderr
  --help           command help (spacecoord <command> [subcommand] --help)

Exit codes:
  0  success
  1  domain error (API error envelope on stderr: TASK_TRANSITION_INVALID, IDEMPOTENCY_KEY_REUSED, …)
  2  usage error (bad flags/arguments; nothing was sent)

Quickstart:
  node cli/spacecoord.mjs auth login --email you@example.com --password '…'
  node cli/spacecoord.mjs goal create --title "Ship X" --objective "…" --criteria-file criteria.json
  node cli/spacecoord.mjs demo --goal <goalId>          # full chain smoke

Full reference: docs/cli.md`;

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function groupHelp(name, group) {
  const subLines =
    group.subcommands !== undefined
      ? [
          "",
          "Subcommands:",
          ...Object.entries(group.subcommands)
            .filter(([, cmd]) => cmd && typeof cmd === "object")
            .map(([sub, cmd]) => `  ${`${name} ${sub}`.padEnd(24)} ${String(cmd.help ?? "").split("\n")[0]}`),
        ]
      : [];
  return `spacecoord ${name} — ${group.description}

Usage: spacecoord ${name} <subcommand> [options]${subLines.join("\n")}

Run "spacecoord ${name} <subcommand> --help" for full usage.`;
}

function wantsJson(argv) {
  return argv.includes("--json");
}

/**
 * Run the CLI with explicit injectables (tests pass fetchImpl/stdout/stderr/env).
 * @param {string[]} argv
 * @param {{fetchImpl?: typeof fetch, stdout?: NodeJS.WriteStream, stderr?: NodeJS.WriteStream,
 *          env?: Record<string,string|undefined>}} deps
 * @returns {Promise<number>} process exit code
 */
export async function runCommand(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const env = deps.env ?? process.env;

  const writeOut = (text) => stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  const writeErr = (text) => stderr.write(text.endsWith("\n") ? text : `${text}\n`);

  const fail = (error) => {
    if (error instanceof UsageError) {
      if (wantsJson(argv)) writeErr(JSON.stringify(errorEnvelope(error), null, 2));
      else {
        writeErr(`spacecoord: usage error: ${error.message}`);
        writeErr('run "spacecoord <command> --help" for usage');
      }
      return 2;
    }
    if (error instanceof DomainError) {
      if (wantsJson(argv)) {
        writeErr(JSON.stringify(errorEnvelope(error), null, 2));
      } else {
        writeErr(`spacecoord: error ${error.code}: ${error.message}`);
        if (error.details !== undefined) writeErr(`  details: ${short(error.details)}`);
        if (error.code === "UNAUTHENTICATED") {
          writeErr('  hint: run "spacecoord auth login" (see docs/cli.md)');
        }
      }
      return 1;
    }
    if (wantsJson(argv)) {
      writeErr(JSON.stringify(errorEnvelope({ code: "CLI_INTERNAL", message: error?.message ?? String(error) }), null, 2));
    } else {
      writeErr(`spacecoord: internal error: ${error?.stack ?? error}`);
    }
    return 1;
  };

  try {
    const args = argv.filter((token) => token !== "");
    if (args.length === 0 || args[0] === "help" || args[0] === "-h" || args[0] === "--help") {
      writeOut(ROOT_HELP);
      return 0;
    }

    const commandName = args[0];
    const group = GROUPS[commandName];
    if (group === undefined) {
      throw new UsageError(
        `unknown command "${commandName}" — commands: ${Object.keys(GROUPS).join(", ")}`,
      );
    }

    let command;
    let rest;
    if (group.subcommands !== undefined) {
      const subName = args[1];
      if (subName === undefined || subName === "-h" || subName === "--help" || subName === "help") {
        const text = groupHelp(commandName, group);
        if (subName === undefined) {
          writeErr(text);
          return 2;
        }
        writeOut(text);
        return 0;
      }
      command = group.subcommands[subName];
      if (command === undefined || typeof command !== "object") {
        throw new UsageError(
          `unknown subcommand "${subName}" for ${commandName} — try "spacecoord ${commandName} --help"`,
        );
      }
      rest = args.slice(2);
    } else {
      command = group.command;
      rest = args.slice(1);
    }

    const spec = {
      flags: { ...GLOBAL_FLAGS, ...command.flags },
      maxPositionals: command.maxPositionals ?? 0,
    };
    const parsed = parseArgs(rest, spec);
    if (parsed.help) {
      writeOut(String(command.help));
      return 0;
    }

    // Config + session + client.
    const config = resolveConfig({ flags: parsed.flags, env });
    const session = readAuthFile(config.authFile);
    if (session !== null && typeof session.access_token !== "string") {
      throw new DomainError(
        "AUTH_FILE_CORRUPT",
        `${config.authFile} has no access_token — run "spacecoord auth login"`,
      );
    }
    const token = config.tokenOverride ?? session?.access_token ?? null;
    const json = parsed.flags.json === true;
    // Machine mode keeps stderr parseable: --json implies quiet progress.
    const quiet = parsed.flags.quiet === true || json;

    const printer = makePrinter({ stdout, stderr });
    const progress = quiet ? () => {} : printer.progress;
    const client = createClient({
      baseUrl: config.url,
      token,
      timeoutMs: config.timeoutMs,
      fetchImpl: deps.fetchImpl ?? globalThis.fetch,
      progress,
      defaultKey: config.idempotencyKey,
    });

    const ctx = {
      config,
      client,
      json,
      quiet,
      fetchImpl: deps.fetchImpl ?? globalThis.fetch,
      human: (lines) => {
        if (!json) printer.human(lines);
      },
      emit: (data, extra = {}) => {
        if (json) printer.emit(data, extra);
      },
      emitResponse: (result) => {
        if (json) printer.emit(result.body, result.replayed ? { replayed: true } : {});
      },
      progress,
    };

    await command.run(ctx, parsed);
    return 0;
  } catch (error) {
    return fail(error);
  }
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCommand(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
