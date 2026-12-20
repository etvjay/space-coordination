/**
 * Tests for the `spacecoord` CLI (cli/).
 *
 * Unit-style and in-process end-to-end: runCommand() accepts an injectable fetch
 * implementation plus captured stdout/stderr streams, so every request the CLI makes is
 * asserted against a queue of canned responses — no network, no server required. The
 * final describe is an opt-in read-only smoke against the live deployment
 * (SPACECOORD_LIVE_SMOKE=1) covering the public endpoints only (health + guest
 * Space View), mirroring what an anonymous browser can do.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "../cli/spacecoord.mjs";
import { assertUuid, isUuid, parseArgs } from "../cli/lib/args.mjs";
import { DomainError, UsageError } from "../cli/lib/errors.mjs";
import { parseEnvFile, resolveConfig } from "../cli/lib/config.mjs";
import { createClient } from "../cli/lib/http.mjs";
import { decodeJwtPayload } from "../cli/lib/authfile.mjs";
import { formatVerification } from "../cli/lib/commands/verify.mjs";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function captureStream(): { stream: NodeJS.WriteStream; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return { stream: stream as unknown as NodeJS.WriteStream, text: () => chunks.join("") };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

type QueueEntry =
  | Response
  | ((call: Call) => Response | Promise<Response>);

function fetchQueue(entries: QueueEntry[], calls: Call[]) {
  return async (url: unknown, init: any): Promise<Response> => {
    const call: Call = {
      method: String(init?.method ?? "GET"),
      url: String(url),
      headers: { ...(init?.headers ?? {}) },
      body: init?.body,
    };
    calls.push(call);
    const entry = entries.shift();
    if (entry === undefined) {
      throw new Error(`unexpected request #${calls.length}: ${call.method} ${call.url}`);
    }
    if (typeof entry === "function") return entry(call);
    return entry;
  };
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function fakeJwt(claims: Record<string, unknown>): string {
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}.${"s".repeat(43)}`;
}

const UUID_A = "cd3f029c-4824-4b08-a546-de34de4fa2a4";
const UUID_B = "f6fedf4b-c357-49bc-929c-4e6cf59ccee3";
const UUID_C = "10000000-0000-4000-8000-000000000042";
const VERSION_ID = "30000000-0000-4000-8000-000000000001";
const EXECUTION_ID = "20000000-0000-4000-8000-000000000001";

let tmpDir: string;
let authFile: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "spacecoord-cli-"));
  authFile = join(tmpDir, "auth.json");
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function baseEnv(): Record<string, string> {
  return { SPACECOORD_AUTH_FILE: authFile };
}

function writeSession(token: string, kind = "token"): void {
  writeFileSync(authFile, `${JSON.stringify({ access_token: token, kind }, null, 2)}\n`);
}

async function cli(
  argv: string[],
  entries: QueueEntry[],
  env: Record<string, string> = baseEnv(),
): Promise<{ code: number; out: string; err: string; calls: Call[] }> {
  const calls: Call[] = [];
  const out = captureStream();
  const err = captureStream();
  const code = await runCommand(argv, {
    fetchImpl: fetchQueue(entries, calls),
    stdout: out.stream,
    stderr: err.stream,
    env,
  });
  return { code, out: out.text(), err: err.text(), calls };
}

// ---------------------------------------------------------------------------
// Argument parser
// ---------------------------------------------------------------------------

describe("cli argument parser", () => {
  const spec = {
    flags: {
      title: { value: true },
      constraint: { value: true, repeat: true },
      json: {},
    },
    maxPositionals: 1,
  };

  it("parses value flags, =-form, booleans and positionals", () => {
    const parsed = parseArgs(["--title", "Ship", "--json", "positional", "--constraint=a"], spec);
    expect(parsed.flags.title).toBe("Ship");
    expect(parsed.flags.json).toBe(true);
    expect(parsed.flags.constraint).toEqual(["a"]);
    expect(parsed.positionals).toEqual(["positional"]);
    expect(parsed.help).toBe(false);
  });

  it("collects repeatable flags in order", () => {
    const parsed = parseArgs(["--constraint", "one", "--constraint", "two"], spec);
    expect(parsed.flags.constraint).toEqual(["one", "two"]);
  });

  it("treats everything after -- as positionals", () => {
    const parsed = parseArgs(["--", "--not-a-flag", "x"], { flags: {}, maxPositionals: 2 });
    expect(parsed.positionals).toEqual(["--not-a-flag", "x"]);
  });

  it("detects --help and -h without treating them as values", () => {
    expect(parseArgs(["--help"], spec).help).toBe(true);
    expect(parseArgs(["-h"], spec).help).toBe(true);
  });

  it("rejects unknown flags as UsageError", () => {
    expect(() => parseArgs(["--bogus"], spec)).toThrow(UsageError);
  });

  it("rejects a value flag with a missing value", () => {
    expect(() => parseArgs(["--title"], spec)).toThrow(UsageError);
    expect(() => parseArgs(["--title", "--json"], spec)).toThrow(UsageError);
  });

  it("rejects a value passed to a boolean flag", () => {
    expect(() => parseArgs(["--json=true"], spec)).toThrow(UsageError);
  });

  it("rejects extra positionals", () => {
    expect(() => parseArgs(["a", "b"], spec)).toThrow(UsageError);
  });

  it("validates uuids with the same pattern as the API", () => {
    expect(isUuid(UUID_A)).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(() => assertUuid("bad", "goalId")).toThrow(UsageError);
    // The API rejects uuid v0 style variants; the CLI mirrors lib/api/http.ts.
    expect(isUuid("00000000-0000-0000-0000-000000000000")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Config resolution
// ---------------------------------------------------------------------------

describe("cli config resolution", () => {
  it("defaults to the live deployment URL and 120s timeout", () => {
    const config = resolveConfig({ flags: {}, env: {} });
    expect(config.url).toBe("https://space-coordination-chi.vercel.app");
    expect(config.timeoutMs).toBe(120000);
    expect(config.authFile).toContain(".spacecoord");
  });

  it("honours env overrides and strips trailing slashes", () => {
    const config = resolveConfig({
      flags: {},
      env: { SPACECOORD_URL: "http://localhost:3000///", SPACECOORD_AUTH_FILE: "/tmp/x.json" },
    });
    expect(config.url).toBe("http://localhost:3000");
    expect(config.authFile).toBe("/tmp/x.json");
  });

  it("flags beat env, env beats config file", () => {
    const configPath = join(tmpDir, "config.json");
    writeFileSync(configPath, JSON.stringify({ url: "https://from-config", supabase_url: "https://sup.example" }));
    const config = resolveConfig({
      flags: { url: "https://from-flag", config: configPath },
      env: { SPACECOORD_URL: "https://from-env" },
    });
    expect(config.url).toBe("https://from-flag");
    expect(config.supabaseUrl).toBe("https://sup.example");
  });

  it("reads KEY=VALUE env files (.env.local shape)", () => {
    const envPath = join(tmpDir, ".env.local");
    writeFileSync(envPath, "# comment\nexport NEXT_PUBLIC_SUPABASE_URL='https://x.supabase.co'\nNEXT_PUBLIC_SUPABASE_ANON_KEY=\"anon\"\n");
    const config = resolveConfig({ flags: { "env-file": envPath }, env: {} });
    expect(config.supabaseUrl).toBe("https://x.supabase.co");
    expect(config.supabaseAnonKey).toBe("anon");
    // Real env still wins over the env file.
    const withEnv = resolveConfig({
      flags: { "env-file": envPath },
      env: { SPACECOORD_SUPABASE_URL: "https://real-env.supabase.co" },
    });
    expect(withEnv.supabaseUrl).toBe("https://real-env.supabase.co");
  });

  it("rejects malformed env files and timeouts", () => {
    const badEnv = join(tmpDir, "bad.env");
    writeFileSync(badEnv, "NOT_AN_ASSIGNMENT\n");
    expect(() => parseEnvFile(readFileSync(badEnv, "utf8"), badEnv)).toThrow(UsageError);
    expect(() => resolveConfig({ flags: { timeout: "nope" }, env: {} })).toThrow(UsageError);
  });
});

// ---------------------------------------------------------------------------
// HTTP client (request building, envelopes, retries)
// ---------------------------------------------------------------------------

describe("cli http client", () => {
  it("sends auth, idempotency key, request id and JSON content type", async () => {
    const calls: Call[] = [];
    const client = createClient({
      baseUrl: "https://api.example",
      token: "tok",
      fetchImpl: fetchQueue([jsonResponse(201, { data: { id: "1" } }, { "idempotent-replayed": "true" })], calls),
      progress: () => {},
    });
    const result = await client.request({
      method: "POST",
      path: "/api/v1/goals",
      body: { title: "t" },
      idempotent: true,
      key: "operator-key-1",
    });

    expect(result.status).toBe(201);
    expect(result.replayed).toBe(true);
    expect(result.idempotencyKey).toBe("operator-key-1");
    const call = calls[0]!;
    expect(call.url).toBe("https://api.example/api/v1/goals");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe("Bearer tok");
    expect(call.headers["idempotency-key"]).toBe("operator-key-1");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.headers["x-request-id"]).toMatch(/[0-9a-f-]{36}/);
    expect(JSON.parse(String(call.body))).toEqual({ title: "t" });
  });

  it("auto-generates a fresh visible-ASCII idempotency key per command", async () => {
    const calls: Call[] = [];
    const client = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue(
        [jsonResponse(201, { data: {} }), jsonResponse(201, { data: {} })],
        calls,
      ),
      progress: () => {},
    });
    await client.request({ method: "POST", path: "/api/v1/goals", body: {}, idempotent: true });
    await client.request({ method: "POST", path: "/api/v1/goals", body: {}, idempotent: true });
    const key1 = calls[0]!.headers["idempotency-key"];
    const key2 = calls[1]!.headers["idempotency-key"];
    expect(key1).toMatch(/^[\x21-\x7e]{8,128}$/);
    expect(key2).not.toBe(key1);
  });

  it("maps the API error envelope onto a DomainError", async () => {
    const calls: Call[] = [];
    const client = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue(
        [jsonResponse(409, { error: { code: "TASK_TRANSITION_INVALID", message: "no such edge", details: { from: "draft", to: "completed" } } })],
        calls,
      ),
      progress: () => {},
    });
    await expect(
      client.request({ method: "POST", path: "/api/v1/tasks/x/transition", body: {}, idempotent: true }),
    ).rejects.toMatchObject({
      name: "DomainError",
      code: "TASK_TRANSITION_INVALID",
      details: { from: "draft", to: "completed" },
    });
  });

  it("retries 5xx with the SAME idempotency key and succeeds", async () => {
    const calls: Call[] = [];
    const client = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue(
        [jsonResponse(503, { error: { code: "BACKEND_UNAVAILABLE", message: "down" } }), jsonResponse(201, { data: { id: "ok" } })],
        calls,
      ),
      progress: () => {},
    });
    const result = await client.request({
      method: "POST",
      path: "/api/v1/goals",
      body: {},
      idempotent: true,
      key: "stable-key",
    });
    expect(result.body.data.id).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers["idempotency-key"]).toBe("stable-key");
    expect(calls[1]!.headers["idempotency-key"]).toBe("stable-key");
  });

  it("does not retry 4xx domain errors", async () => {
    const calls: Call[] = [];
    const client = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue([jsonResponse(422, { error: { code: "VALIDATION_FAILED", message: "schema" } })], calls),
      progress: () => {},
    });
    await expect(
      client.request({ method: "POST", path: "/api/v1/goals", body: {}, idempotent: true }),
    ).rejects.toBeInstanceOf(DomainError);
    expect(calls).toHaveLength(1);
  });

  it("retries network errors and surfaces NETWORK_ERROR after exhausting attempts", async () => {
    const calls: Call[] = [];
    const recovering = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue(
        [
          () => {
            throw new TypeError("fetch failed");
          },
          jsonResponse(200, { ok: true }),
        ],
        calls,
      ),
      progress: () => {},
    });
    const recovered = await recovering.request({ path: "/api/health", auth: false });
    expect(recovered.body).toEqual({ ok: true });

    const failing = createClient({
      baseUrl: "https://api.example",
      fetchImpl: fetchQueue(
        [
          () => {
            throw new TypeError("fetch failed");
          },
          () => {
            throw new TypeError("fetch failed");
          },
          () => {
            throw new TypeError("fetch failed");
          },
        ],
        [],
      ),
      progress: () => {},
    });
    await expect(failing.request({ path: "/api/health", auth: false })).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });
  });
});

// ---------------------------------------------------------------------------
// Auth: JWT decoding, file storage, login, status, logout
// ---------------------------------------------------------------------------

describe("cli auth", () => {
  it("decodes JWT payloads locally and rejects non-JWT strings", () => {
    const claims = { sub: "user-1", email: "dev@example.com", exp: 4102444800 };
    expect(decodeJwtPayload(fakeJwt(claims))).toEqual(claims);
    expect(decodeJwtPayload("opaque-demo-token")).toBeNull();
    expect(decodeJwtPayload("a.b")).toBeNull();
  });

  it("auth login --token saves the session with chmod 600", async () => {
    const jwt = fakeJwt({ sub: "user-1", email: "dev@example.com", exp: 4102444800 });
    const { code, out } = await cli(["auth", "login", "--token", jwt], []);
    expect(code).toBe(0);
    expect(out).toContain("dev@example.com");
    expect(existsSync(authFile)).toBe(true);
    expect(statSync(authFile).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(authFile, "utf8"));
    expect(saved.access_token).toBe(jwt);
    expect(saved.email).toBe("dev@example.com");
  });

  it("auth login --email/--password performs the Supabase password grant", async () => {
    const jwt = fakeJwt({ sub: "user-1", email: "dev@example.com", exp: 4102444800 });
    const env = {
      ...baseEnv(),
      SPACECOORD_SUPABASE_URL: "https://proj.supabase.co",
      SPACECOORD_SUPABASE_ANON_KEY: "anon-key",
    };
    const { code, calls } = await cli(
      ["auth", "login", "--email", "dev@example.com", "--password", "hunter2"],
      [jsonResponse(200, { access_token: jwt, refresh_token: "r1", expires_in: 3600, user: { email: "dev@example.com" } })],
      env,
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe("https://proj.supabase.co/auth/v1/token?grant_type=password");
    expect(calls[0]!.headers.apikey).toBe("anon-key");
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ email: "dev@example.com", password: "hunter2" });
    const saved = JSON.parse(readFileSync(authFile, "utf8"));
    expect(saved.kind).toBe("supabase_password");
    expect(saved.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + 3500);
  });

  it("auth login surfaces Supabase rejections as AUTH_LOGIN_FAILED (exit 1)", async () => {
    const env = {
      ...baseEnv(),
      SPACECOORD_SUPABASE_URL: "https://proj.supabase.co",
      SPACECOORD_SUPABASE_ANON_KEY: "anon-key",
    };
    const { code, err } = await cli(
      ["auth", "login", "--email", "dev@example.com", "--password", "wrong"],
      [jsonResponse(400, { error: "invalid_grant", error_description: "Invalid login credentials" })],
      env,
    );
    expect(code).toBe(1);
    expect(err).toContain("AUTH_LOGIN_FAILED");
    expect(err).toContain("Invalid login credentials");
  });

  it("auth login --demo requires SPACECOORD_DEMO_TOKEN", async () => {
    const { code, err } = await cli(["auth", "login", "--demo"], []);
    expect(code).toBe(2);
    expect(err).toContain("SPACECOORD_DEMO_TOKEN");
  });

  it("auth signup creates the account via the public API then signs in and saves the session", async () => {
    const jwt = fakeJwt({ sub: "user-2", email: "new@example.com", exp: Math.floor(Date.now() / 1000) + 3600 });
    const env = {
      ...baseEnv(),
      SPACECOORD_URL: "https://spacecoord.test",
      SPACECOORD_SUPABASE_URL: "https://proj.supabase.co",
      SPACECOORD_SUPABASE_ANON_KEY: "anon-key",
    };
    const { code, out, calls } = await cli(
      ["auth", "signup", "--email", "new@example.com", "--password", "long enough pw"],
      [
        jsonResponse(
          201,
          {
            data: {
              principal_id: "10000000-0000-4000-8000-0000000000aa",
              organization_id: "10000000-0000-4000-8000-0000000000bb",
              workspace_name: "new's workspace",
              email: "new@example.com",
              created: true,
            },
          },
        ),
        jsonResponse(200, { access_token: jwt, refresh_token: "r2", expires_in: 3600, user: { email: "new@example.com" } }),
      ],
      env,
    );
    expect(code).toBe(0);
    // Call 1: the public API signup (display_name defaults to the email local part).
    expect(calls[0]!.url).toBe("https://spacecoord.test/api/v1/auth/signup");
    expect(calls[0]!.headers.authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0]!.body))).toEqual({
      email: "new@example.com",
      password: "long enough pw",
      display_name: "new",
    });
    // Call 2: the password grant, exactly like auth login.
    expect(calls[1]!.url).toBe("https://proj.supabase.co/auth/v1/token?grant_type=password");
    const saved = JSON.parse(readFileSync(authFile, "utf8"));
    expect(saved.access_token).toBe(jwt);
    expect(out).toContain("account created");
    expect(out).toContain("new's workspace");
  });

  it("auth signup surfaces EMAIL_ALREADY_REGISTERED from the API (exit 1, nothing saved)", async () => {
    const { code, err } = await cli(
      ["auth", "signup", "--email", "taken@example.com", "--password", "long enough pw"],
      [jsonResponse(409, { error: { code: "EMAIL_ALREADY_REGISTERED", message: "An account with this email already exists." } })],
      { ...baseEnv(), SPACECOORD_URL: "https://spacecoord.test" },
    );
    expect(code).toBe(1);
    expect(err).toContain("EMAIL_ALREADY_REGISTERED");
    expect(existsSync(authFile)).toBe(false);
  });

  it("auth signup rejects a short password locally (exit 2)", async () => {
    const { code, err } = await cli(
      ["auth", "signup", "--email", "x@example.com", "--password", "short"],
      [],
      { ...baseEnv(), SPACECOORD_URL: "https://spacecoord.test" },
    );
    expect(code).toBe(2);
    expect(err).toContain("8 characters");
  });

  it("auth status verifies the session against /auth/v1/user and prints the principal", async () => {
    const jwt = fakeJwt({ sub: "user-1", email: "dev@example.com", exp: Math.floor(Date.now() / 1000) + 3600 });
    writeSession(jwt, "supabase_password");
    const env = {
      ...baseEnv(),
      SPACECOORD_SUPABASE_URL: "https://proj.supabase.co",
      SPACECOORD_SUPABASE_ANON_KEY: "anon-key",
    };
    const { code, out, calls } = await cli(["auth", "status"], [jsonResponse(200, { id: "user-1", email: "dev@example.com" })], env);
    expect(code).toBe(0);
    expect(out).toContain("dev@example.com");
    expect(out).toContain("supabase_password");
    expect(calls[0]!.url).toBe("https://proj.supabase.co/auth/v1/user");
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${jwt}`);
  });

  it("auth status exits 1 on an expired token", async () => {
    const jwt = fakeJwt({ sub: "user-1", email: "dev@example.com", exp: Math.floor(Date.now() / 1000) - 10 });
    writeSession(jwt);
    const { code, err } = await cli(["auth", "status"], []);
    expect(code).toBe(1);
    expect(err).toContain("SESSION_EXPIRED");
  });

  it("auth status exits 1 when Supabase rejects the session", async () => {
    const jwt = fakeJwt({ sub: "user-1", email: "dev@example.com", exp: Math.floor(Date.now() / 1000) + 3600 });
    writeSession(jwt);
    const env = {
      ...baseEnv(),
      SPACECOORD_SUPABASE_URL: "https://proj.supabase.co",
      SPACECOORD_SUPABASE_ANON_KEY: "anon-key",
    };
    const { code, err } = await cli(["auth", "status"], [jsonResponse(401, { message: "Invalid API key" })], env);
    expect(code).toBe(1);
    expect(err).toContain("SESSION_INVALID");
  });

  it("auth status reports demo credentials as unverifiable-but-present (exit 0)", async () => {
    writeSession("opaque-shared-demo-token");
    const session = JSON.parse(readFileSync(authFile, "utf8"));
    session.kind = "demo";
    writeFileSync(authFile, JSON.stringify(session));
    const { code, out } = await cli(["auth", "status"], []);
    expect(code).toBe(0);
    expect(out).toContain("opaque shared credential");
  });

  it("auth logout removes the session; status then exits 1", async () => {
    writeSession(fakeJwt({ sub: "u", email: "u@x", exp: 9999999999 }));
    const logout = await cli(["auth", "logout"], []);
    expect(logout.code).toBe(0);
    expect(existsSync(authFile)).toBe(false);
    const status = await cli(["auth", "status"], []);
    expect(status.code).toBe(1);
    expect(status.err).toContain("NOT_LOGGED_IN");
  });
});

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

describe("cli goal", () => {
  const goalRecord = {
    id: UUID_A,
    title: "Evaluate Northstar Data Systems",
    objective: "Decide with evidence.",
    status: "active",
    constraints: ["fictional sources only"],
    definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
    criteria_revision: "v1",
    created_at: "2026-12-19T00:00:00Z",
  };

  it("goal create posts the strict schema body with an idempotency key", async () => {
    writeSession("tok");
    const criteriaPath = join(tmpDir, "criteria.json");
    writeFileSync(criteriaPath, JSON.stringify([{ id: "c1", title: "Criterion one", mandatory: true }]));
    const { code, calls, out } = await cli(
      [
        "goal", "create",
        "--title", "Evaluate Northstar",
        "--objective", "Decide with evidence.",
        "--constraint", "fictional sources only",
        "--criteria-file", criteriaPath,
      ],
      [jsonResponse(201, { data: goalRecord, event: { event_id: UUID_C, event_seq: 29 }, request_id: UUID_B })],
    );
    expect(code).toBe(0);
    expect(out).toContain(UUID_A);
    const call = calls[0]!;
    expect(call.url).toBe("https://space-coordination-chi.vercel.app/api/v1/goals");
    expect(call.headers["idempotency-key"]).toMatch(/^[\x21-\x7e]{8,128}$/);
    expect(call.headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(String(call.body))).toEqual({
      title: "Evaluate Northstar",
      objective: "Decide with evidence.",
      constraints: ["fictional sources only"],
      definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
    });
  });

  it("goal create accepts a full --file body and merges flag overrides", async () => {
    writeSession("tok");
    const goalPath = join(tmpDir, "goal.json");
    writeFileSync(goalPath, JSON.stringify({
      title: "from-file",
      objective: "from-file objective",
      definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
    }));
    const { calls } = await cli(
      ["goal", "create", "--file", goalPath, "--title", "from-flag"],
      [jsonResponse(201, { data: goalRecord })],
    );
    expect(JSON.parse(String(calls[0]!.body)).title).toBe("from-flag");
  });

  it("goal create refuses to send a body without definition_of_done", async () => {
    const { code, err, calls } = await cli(["goal", "create", "--title", "t", "--objective", "o"], []);
    expect(code).toBe(2);
    expect(err).toContain("definition_of_done");
    expect(calls).toHaveLength(0);
  });

  it("goal list requires ids because the API has no list-all route", async () => {
    const { code, err } = await cli(["goal", "list"], []);
    expect(code).toBe(2);
    expect(err).toContain("no list-all endpoint");
  });

  it("goal list reads each id and renders a table", async () => {
    writeSession("tok");
    const { code, out, calls } = await cli(
      ["goal", "list", "--ids", `${UUID_A},${UUID_B}`],
      [jsonResponse(200, goalRecord), jsonResponse(200, { ...goalRecord, id: UUID_B, title: "Other goal" })],
    );
    expect(code).toBe(0);
    expect(out).toContain("2 goals");
    expect(out).toContain("Other goal");
    expect(calls.map((c) => c.url)).toEqual([
      `https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}`,
      `https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_B}`,
    ]);
  });

  it("goal show --view reads the public Space View without auth", async () => {
    const spaceView = {
      goal_id: UUID_A,
      generated_at: "2026-12-19T00:00:00Z",
      backend: "supabase",
      goal: { id: UUID_A, title: "Evaluate Northstar Data Systems", status: "active", criteria_revision: "v1" },
      topology: { source_spaces: [], tasks: [{ id: UUID_C, status: "ready" }], dependencies: [] },
      coordination: { requests: [] },
      metrics: {
        acknowledgement_latency: { state: "measured" },
        blocked_duration: { state: "no_data" },
        evidence_completeness: { state: "measured" },
      },
      agent_activity: {
        executions: [],
        total_cost_usd: 0,
        served_models: [],
        demo_run_available: true,
        demo_run_note: "Runs a real Fireworks Nexus Auto call; budget-capped.",
      },
    };
    const { code, out, calls } = await cli(["goal", "show", UUID_A, "--view"], [jsonResponse(200, spaceView)]);
    expect(code).toBe(0);
    expect(out).toContain("space view — Evaluate Northstar Data Systems");
    expect(out).toContain("evidence_completeness=measured");
    expect(calls[0]!.headers.authorization).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Spaces and mandates
// ---------------------------------------------------------------------------

describe("cli space", () => {
  it("space create posts the real source-space schema", async () => {
    writeSession("tok");
    const { code, calls } = await cli(
      ["space", "create", "--goal", UUID_A, "--name", "Due Diligence", "--purpose", "Extract facts.", "--responsibility", "Identify gaps."],
      [jsonResponse(201, { data: { id: UUID_B, lifecycle_status: "active" } })],
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/source-spaces`);
    expect(JSON.parse(String(calls[0]!.body))).toEqual({
      name: "Due Diligence",
      purpose: "Extract facts.",
      responsibility_statement: "Identify gaps.",
    });
  });

  it("space mandate posts mandate fields on the mandate route", async () => {
    writeSession("tok");
    const { code, calls } = await cli(
      [
        "space", "mandate", "--goal", UUID_A, "--space", UUID_B, "--principal", UUID_C,
        "--allowed-model", "auto",
        "--allowed-operation", "due_diligence.scan",
      ],
      [jsonResponse(201, { data: { id: UUID_C, status: "active", allowed_models: ["auto"] } })],
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe(
      `https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/source-spaces/${UUID_B}/mandates`,
    );
    expect(JSON.parse(String(calls[0]!.body))).toEqual({
      subject_principal_id: UUID_C,
      allowed_operations: ["due_diligence.scan"],
      allowed_models: ["auto"],
    });
  });
});

// ---------------------------------------------------------------------------
// Documents (multipart upload, PDF-only rules)
// ---------------------------------------------------------------------------

describe("cli document", () => {
  it("document put rejects non-PDF files locally (no request sent)", async () => {
    const mdPath = join(tmpDir, "notes.md");
    writeFileSync(mdPath, "# notes");
    const { code, err, calls } = await cli(["document", "put", "--goal", UUID_A, "--file", mdPath], []);
    expect(code).toBe(2);
    expect(err).toContain("UNSUPPORTED_FILE_TYPE");
    expect(calls).toHaveLength(0);
  });

  it("document put rejects files without a PDF header locally", async () => {
    const fakePath = join(tmpDir, "fake.pdf");
    writeFileSync(fakePath, "not really a pdf");
    const { code, err, calls } = await cli(["document", "put", "--goal", UUID_A, "--file", fakePath], []);
    expect(code).toBe(2);
    expect(err).toContain("INVALID_PDF");
    expect(calls).toHaveLength(0);
  });

  it("document put sends multipart/form-data with a file field and source_space_id", async () => {
    writeSession("tok");
    const pdfPath = join(tmpDir, "packet.pdf");
    writeFileSync(pdfPath, Buffer.from("%PDF-1.4\n%%EOF\n"));
    const { code, calls, out } = await cli(
      ["document", "put", "--goal", UUID_A, "--space", UUID_B, "--file", pdfPath],
      [
        jsonResponse(201, {
          data: { id: UUID_C, original_filename: "packet.pdf", byte_size: 15, content_sha256: "abc", extraction_status: "completed", page_count: 2 },
          extraction: { mode: "inline", status: "completed", page_count: 2, idempotent: false },
        }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("document " + UUID_C);
    expect(out).toContain("2 pages");
    const body = calls[0]!.body as unknown as FormData;
    expect(body).toBeInstanceOf(FormData);
    const file = body.get("file") as unknown as { name: string; type: string };
    expect(file.name).toBe("packet.pdf");
    expect(file.type).toBe("application/pdf");
    expect(body.get("source_space_id")).toBe(UUID_B);
    expect(calls[0]!.headers["idempotency-key"]).toMatch(/^[\x21-\x7e]{8,128}$/);
  });

  it("document extract posts the separate extraction command", async () => {
    writeSession("tok");
    const { code, calls } = await cli(
      ["document", "extract", UUID_C],
      [jsonResponse(200, { data: { id: UUID_C }, extraction: { mode: "inline", status: "completed", page_count: 2, idempotent: true } })],
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/documents/${UUID_C}/extract`);
    expect(calls[0]!.method).toBe("POST");
  });
});

// ---------------------------------------------------------------------------
// Tasks (creation with depends_on mapping, show via Space View, transitions)
// ---------------------------------------------------------------------------

describe("cli task", () => {
  it("task create strips depends_on and records one dependency per id", async () => {
    writeSession("tok");
    const taskPath = join(tmpDir, "task.json");
    writeFileSync(taskPath, JSON.stringify({
      title: "Run due diligence",
      mandate_id: UUID_B,
      depends_on: [UUID_C],
      priority: "high",
    }));
    const { code, calls, out } = await cli(
      ["task", "create", "--goal", UUID_A, "--space", UUID_B, "--file", taskPath, "--key", "op-key-123"],
      [
        jsonResponse(201, { data: { id: UUID_C, status: "ready", title: "Run due diligence", priority: "high", mandate_id: UUID_B } }),
        jsonResponse(201, { data: { id: "dep-1", state: "pending" } }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("1 required");
    const taskCall = calls[0]!;
    expect(taskCall.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/source-spaces/${UUID_B}/tasks`);
    // depends_on never reaches the strict server schema.
    expect(JSON.parse(String(taskCall.body))).toEqual({ title: "Run due diligence", mandate_id: UUID_B, priority: "high" });
    const depCall = calls[1]!;
    expect(depCall.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/dependencies`);
    expect(JSON.parse(String(depCall.body))).toEqual({
      dependent_task_id: UUID_C,
      prerequisite_type: "task",
      prerequisite_id: UUID_C,
      dependency_kind: "required",
    });
    // The dependency key derives from --key so a retry replays the whole set.
    expect(taskCall.headers["idempotency-key"]).toBe("op-key-123");
    expect(depCall.headers["idempotency-key"]).toBe("op-key-123:dep:0");
  });

  it("task show requires --goal (no task-by-id read on the API)", async () => {
    const { code, err, calls } = await cli(["task", "show", "--id", UUID_C], []);
    expect(code).toBe(2);
    expect(err).toContain("--goal is required");
    expect(calls).toHaveLength(0);
  });

  it("task show finds the task in the Space View projection", async () => {
    const spaceView = {
      topology: { tasks: [{ id: UUID_C, title: "Run due diligence", status: "ready", priority: "high", source_space_id: UUID_B, mandate_id: UUID_B }] },
    };
    const { code, out } = await cli(
      ["task", "show", "--id", UUID_C, "--goal", UUID_A],
      [jsonResponse(200, spaceView)],
    );
    expect(code).toBe(0);
    expect(out).toContain("Run due diligence");
    expect(out).toContain("ready");
  });

  it("task transition validates the status enum locally", async () => {
    const { code, err, calls } = await cli(["task", "transition", "--id", UUID_C, "--to", "finished"], []);
    expect(code).toBe(2);
    expect(err).toContain("ready | in_progress | blocked | submitted | completed | canceled");
    expect(calls).toHaveLength(0);
  });

  it("task transition surfaces guard errors (409 TASK_TRANSITION_INVALID) with exit 1", async () => {
    writeSession("tok");
    const { code, err } = await cli(
      ["task", "transition", "--id", UUID_C, "--to", "completed", "--note", "done"],
      [jsonResponse(409, { error: { code: "TASK_NOT_COMPLETABLE", message: "no accepted artifact version" } })],
    );
    expect(code).toBe(1);
    expect(err).toContain("TASK_NOT_COMPLETABLE");
  });
});

// ---------------------------------------------------------------------------
// Runs, verification, acceptance
// ---------------------------------------------------------------------------

describe("cli run / verify / accept", () => {
  const execution = {
    id: "exec-1",
    status: "completed",
    model: "glm-5p3",
    cost_usd: 0.0043,
    duration_ms: 8123,
    provider: "fireworks",
    execution_mode: "inline",
  };
  const version = { id: "ver-1", version_number: 2, status: "draft" };

  it("run start requires --goal and auto-discovers the space from the Space View", async () => {
    writeSession("tok");
    const spaceView = { topology: { tasks: [{ id: UUID_C, source_space_id: UUID_B, title: "t" }] } };
    const { code, calls, out } = await cli(
      ["run", "start", "--task", UUID_C, "--goal", UUID_A],
      [
        jsonResponse(200, spaceView),
        jsonResponse(201, { data: { execution, artifact_version: version, evidence_ids: ["e1", "e2", "e3"] } }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("execution exec-1 completed");
    expect(out).toContain("glm-5p3");
    expect(out).toContain("$0.0043");
    expect(out).toContain("ver-1");
    expect(calls[1]!.url).toBe(
      `https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/source-spaces/${UUID_B}/tasks/${UUID_C}/executions`,
    );
    expect(calls[1]!.method).toBe("POST");
    expect(JSON.parse(String(calls[1]!.body))).toEqual({});
  });

  it("run start exits 1 with EXECUTION_FAILED on a persisted failed execution (HTTP 200)", async () => {
    writeSession("tok");
    const { code, err } = await cli(
      ["run", "start", "--task", UUID_C, "--goal", UUID_A, "--space", UUID_B],
      [
        jsonResponse(200, {
          data: {
            execution: { id: "exec-2", status: "failed", model: null },
            artifact_version: null,
            error: { code: "DUE_DILIGENCE_SCHEMA_INVALID", message: "output failed schema validation" },
          },
        }),
      ],
    );
    expect(code).toBe(1);
    expect(err).toContain("EXECUTION_FAILED");
    expect(err).toContain("DUE_DILIGENCE_SCHEMA_INVALID");
  });

  it("run show finds the execution in the activity feed", async () => {
    const spaceView = {
      agent_activity: { executions: [{ id: EXECUTION_ID, task_id: UUID_C, task_title: "t", model: "glm-5p3", requested_model: "auto", status: "completed", cost_usd: 0.0043, duration_ms: 8123, artifact_version_id: VERSION_ID, evidence_count: 3, verification_result: "passed" }] },
    };
    const { code, out } = await cli(["run", "show", "--id", EXECUTION_ID, "--goal", UUID_A], [jsonResponse(200, spaceView)]);
    expect(code).toBe(0);
    expect(out).toContain("served glm-5p3");
  });

  it("verify prints per-criterion outcomes and completeness", () => {
    const lines = formatVerification({
      verification_run: { id: "vr-1", check_set_id: "evidence.v1", check_set_revision: "r1", result: "failed" },
      result: "failed",
      findings: [
        {
          candidate_index: 0,
          criterion_id: "incident-notice",
          valid: true,
          failed_checks: [],
          checks: [{ check: "quote_verbatim", passed: true, code: "QUOTE_FOUND", message: "Quote found." }],
        },
        {
          candidate_index: 1,
          criterion_id: "sla",
          valid: false,
          failed_checks: ["PAGE_OUT_OF_RANGE", "QUOTE_NOT_FOUND"],
          checks: [{ check: "page_number", passed: false, code: "PAGE_OUT_OF_RANGE", message: "Page 99 is out of range." }],
        },
        { metric: "evidence_completeness", numerator: 1, denominator: 2, value: 0.5, sample_size: 2 },
      ],
      note: "Verification records deterministic check outcomes only.",
    });
    expect(lines.join("\n")).toContain("result=failed");
    expect(lines.join("\n")).toContain("criterion incident-notice: PASS");
    expect(lines.join("\n")).toContain("criterion sla: FAIL — PAGE_OUT_OF_RANGE, QUOTE_NOT_FOUND");
    expect(lines.join("\n")).toContain("1/2 required criteria covered");
    expect(lines.join("\n")).toContain("1 valid, 1 failed");
  });

  it("verify posts the verification-run command and exits 0 even on a failed result", async () => {
    writeSession("tok");
    const { code, out, calls } = await cli(
      ["verify", "--version", VERSION_ID],
      [
        jsonResponse(201, {
          data: {
            verification_run: { id: "vr-1", result: "failed", findings: [] },
            result: "failed",
            findings: [{ candidate_index: 0, criterion_id: "sla", valid: false, failed_checks: ["QUOTE_NOT_FOUND"], checks: [] }],
            completeness: { numerator: 0, denominator: 1 },
          },
        }),
      ],
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/artifact-versions/${VERSION_ID}/verification-runs`);
    expect(out).toContain("criterion sla: FAIL");
  });

  it("accept refuses decision=accepted when the goal's verification failed (guard)", async () => {
    writeSession("tok");
    const spaceView = {
      agent_activity: { executions: [{ id: EXECUTION_ID, artifact_version_id: VERSION_ID, verification_result: "failed" }] },
    };
    const { code, err, calls } = await cli(
      ["accept", "--version", VERSION_ID, "--decision", "accepted", "--reason", "looks fine", "--goal", UUID_A],
      [jsonResponse(200, spaceView)],
    );
    expect(code).toBe(1);
    expect(err).toContain("VERIFICATION_FAILED");
    // The acceptance POST must never happen.
    expect(calls).toHaveLength(1);
  });

  it("accept still allows revision_requested after a failed verification", async () => {
    writeSession("tok");
    // revision_requested is the legitimate response to a failed verification, so the
    // guard does not run and no Space View lookup happens: one acceptance POST only.
    const { code, calls } = await cli(
      ["accept", "--version", VERSION_ID, "--decision", "revision_requested", "--reason", "quote not on cited page", "--goal", UUID_A],
      [jsonResponse(201, { data: { acceptance_decision: { id: "acc-1", decision: "revision_requested" }, artifact_version: { status: "revision_requested" } } })],
    );
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ decision: "revision_requested", reason: "quote not on cited page" });
  });

  it("accept requires a reason and a valid decision (usage errors)", async () => {
    const noReason = await cli(["accept", "--version", VERSION_ID, "--decision", "accepted"], []);
    expect(noReason.code).toBe(2);
    expect(noReason.err).toContain("--reason");
    const badDecision = await cli(["accept", "--version", VERSION_ID, "--decision", "maybe", "--reason", "x"], []);
    expect(badDecision.code).toBe(2);
    expect(badDecision.err).toContain("accepted | revision_requested | rejected");
  });
});

// ---------------------------------------------------------------------------
// Dossier export
// ---------------------------------------------------------------------------

describe("cli dossier export", () => {
  const dossierRecord = {
    artifact: { id: "art-1" },
    artifact_version: { id: "ver-9", version_number: 3 },
    content: {
      schema_version: "spacecoord.dossier.v1",
      basis: "accepted_versions_only",
      criteria: [
        { criterion_id: "c1", state: "supported" },
        { criterion_id: "c2", state: "supported" },
        { criterion_id: "c3", state: "uncovered" },
      ],
      unresolved: {
        open_requests: [{ id: "r1" }],
        blocked_tasks: [],
        uncovered_criteria: ["c3"],
        pending_decisions: [],
        unverified_anchor_count: 0,
      },
      markdown: "# Decision Dossier\n\nSupported 2/3.",
    },
  };

  it("assembles, reads back and writes markdown + json side by side", async () => {
    writeSession("tok");
    const outBase = join(tmpDir, "exported");
    const { code, calls, out } = await cli(
      ["dossier", "export", "--goal", UUID_A, "--out", `${outBase}.md`],
      [
        jsonResponse(201, { data: dossierRecord }),
        jsonResponse(200, { data: dossierRecord }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("2/3 supported");
    expect(out).toContain("open_requests=1");
    expect(calls[0]!.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/dossier`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[1]!.method).toBe("GET");
    expect(readFileSync(`${outBase}.md`, "utf8")).toContain("# Decision Dossier");
    const json = JSON.parse(readFileSync(`${outBase}.json`, "utf8"));
    expect(json.artifact_version.id).toBe("ver-9");
    expect(json.content.criteria).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// demo — the one-command chain
// ---------------------------------------------------------------------------

describe("cli demo", () => {
  const demoTask = { id: UUID_C, source_space_id: UUID_B, title: "Live demo — run the agent", status: "ready" };
  const spaceView = { topology: { tasks: [demoTask] } };
  const execution = { id: "exec-9", status: "completed", model: "deepseek-v4p1-flash-1214-ultrafast", cost_usd: 0.004, duration_ms: 5100 };
  const version = { id: "ver-5", status: "submitted" };
  const verificationRun = { id: "vr-5", result: "passed" };

  it("without a session: public demo-run + dossier read, acceptance skipped, exit 0", async () => {
    const { code, out, err, calls } = await cli(
      ["demo", "--goal", UUID_A, "--run-id", "testrun"],
      [
        jsonResponse(200, { status: "ok", mode: "live" }),
        jsonResponse(200, spaceView),
        jsonResponse(201, { data: { execution, artifact_version: version, verification_run: verificationRun, verification_result: "passed" } }),
        jsonResponse(404, { error: { code: "DOSSIER_NOT_FOUND", message: "not assembled" } }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("demo chain complete");
    expect(out).toContain("skipped — acceptance is human-only");
    expect(err).toContain("public budget-capped demo-run");
    // health + space-view are unauthenticated; demo-run carries an idempotency key.
    expect(calls[0]!.headers.authorization).toBeUndefined();
    expect(calls[2]!.headers["idempotency-key"]).toBe("testrun:public");
    expect(calls[2]!.url).toBe(`https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/demo-run`);
  });

  it("with a session: full authenticated chain with per-step idempotency keys", async () => {
    writeSession("tok");
    const dossier = {
      artifact: { id: "art-2" },
      artifact_version: { id: "ver-6" },
      content: { criteria: [{ state: "supported" }, { state: "supported" }], unresolved: {} },
    };
    const { code, out, calls } = await cli(
      ["demo", "--goal", UUID_A, "--run-id", "testrun"],
      [
        jsonResponse(200, { status: "ok", mode: "live" }),
        jsonResponse(200, spaceView),
        jsonResponse(201, { data: { execution, artifact_version: version, evidence_ids: [] } }),
        jsonResponse(201, { data: { artifact_version: { ...version, status: "submitted" } } }),
        jsonResponse(201, { data: { verification_run: verificationRun, result: "passed", findings: [] } }),
        jsonResponse(201, { data: { acceptance_decision: { id: "acc-9", decision: "accepted" } } }),
        jsonResponse(201, { data: dossier }),
        jsonResponse(200, { data: dossier }),
      ],
    );
    expect(code).toBe(0);
    expect(out).toContain("acc-9 accepted");
    expect(out).toContain("2/2 criteria supported");
    const keys = calls.slice(2, 7).map((c) => c.headers["idempotency-key"]);
    expect(keys).toEqual(["testrun:execution", "testrun:submit", "testrun:verification", "testrun:acceptance", "testrun:dossier"]);
    expect(calls[2]!.url).toBe(
      `https://space-coordination-chi.vercel.app/api/v1/goals/${UUID_A}/source-spaces/${UUID_B}/tasks/${UUID_C}/executions`,
    );
    const acceptanceBody = JSON.parse(String(calls[5]!.body));
    expect(acceptanceBody.decision).toBe("accepted");
    expect(acceptanceBody.reason.length).toBeGreaterThan(10);
    expect(acceptanceBody.verification_run_id).toBe("vr-5");
  });

  it("refuses acceptance when verification did not pass (exit 1, no acceptance call)", async () => {
    writeSession("tok");
    const failedRun = { id: "vr-6", result: "failed" };
    const { code, err, calls } = await cli(
      ["demo", "--goal", UUID_A, "--run-id", "testrun"],
      [
        jsonResponse(200, { status: "ok", mode: "live" }),
        jsonResponse(200, spaceView),
        jsonResponse(201, { data: { execution, artifact_version: version, evidence_ids: [] } }),
        jsonResponse(201, { data: { artifact_version: { ...version, status: "submitted" } } }),
        jsonResponse(201, { data: { verification_run: failedRun, result: "failed", findings: [] } }),
      ],
    );
    expect(code).toBe(1);
    expect(err).toContain("VERIFICATION_NOT_PASSED");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(3); // execution, submit, verification only
  });

  it("fails fast when the deployment is not in live mode", async () => {
    const { code, err } = await cli(
      ["demo", "--goal", UUID_A],
      [jsonResponse(200, { status: "ok", mode: "mock" })],
    );
    expect(code).toBe(1);
    expect(err).toContain("NOT_LIVE_MODE");
  });

  it("fails fast when no demo task is staged", async () => {
    const { code, err } = await cli(
      ["demo", "--goal", UUID_A],
      [jsonResponse(200, { status: "ok", mode: "live" }), jsonResponse(200, { topology: { tasks: [] } })],
    );
    expect(code).toBe(1);
    expect(err).toContain("DEMO_RUN_TASK_NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// Entry-point behavior: help, exit codes, machine envelopes
// ---------------------------------------------------------------------------

describe("cli entry point", () => {
  it("prints root help and exits 0", async () => {
    const { code, out } = await cli(["--help"], []);
    expect(code).toBe(0);
    expect(out).toContain("spacecoord — coordination and assurance");
    expect(out).toContain("Exit codes");
  });

  it("prints per-command help and exits 0", async () => {
    for (const argv of [["goal", "--help"], ["goal", "create", "--help"], ["verify", "--help"], ["demo", "--help"]]) {
      const { code, out } = await cli(argv, []);
      expect(code).toBe(0);
      expect(out).toContain("Usage:");
    }
  });

  it("a bare group prints help on stderr and exits 2; unknown command/subcommand too", async () => {
    const bare = await cli(["goal"], []);
    expect(bare.code).toBe(2);
    expect(bare.err).toContain("Subcommands:");
    const unknownCommand = await cli(["bogus"], []);
    expect(unknownCommand.code).toBe(2);
    const unknownSub = await cli(["goal", "bogus"], []);
    expect(unknownSub.code).toBe(2);
  });

  it("--json prints {ok:true,data} on stdout and {ok:false,error} on stderr", async () => {
    const ok = await cli(
      ["goal", "show", UUID_A, "--view", "--json"],
      [jsonResponse(200, { goal_id: UUID_A, topology: { tasks: [] } })],
    );
    expect(ok.code).toBe(0);
    const envelope = JSON.parse(ok.out);
    expect(envelope.ok).toBe(true);
    expect(envelope.data.goal_id).toBe(UUID_A);

    writeSession("tok");
    const failure = await cli(
      ["task", "transition", "--id", UUID_C, "--to", "ready", "--json"],
      [jsonResponse(409, { error: { code: "TASK_STILL_BLOCKED", message: "dependency pending" } })],
    );
    expect(failure.code).toBe(1);
    expect(failure.out).toBe("");
    const errorEnvelope = JSON.parse(failure.err);
    expect(errorEnvelope.ok).toBe(false);
    expect(errorEnvelope.error.code).toBe("TASK_STILL_BLOCKED");
  });

  it("surfaces the idempotent-replayed marker in --json output", async () => {
    writeSession("tok");
    const goalPath = join(tmpDir, "goal.json");
    writeFileSync(goalPath, JSON.stringify({
      title: "t", objective: "o",
      definition_of_done: [{ id: "c1", title: "one", mandatory: true }],
    }));
    const fresh = await cli(
      ["goal", "create", "--file", goalPath, "--json"],
      [jsonResponse(201, { data: { id: UUID_A } })],
    );
    const freshEnvelope = JSON.parse(fresh.out);
    expect(freshEnvelope).toMatchObject({ ok: true, data: { data: { id: UUID_A } } });
    expect(freshEnvelope.replayed).toBeUndefined();

    const replayed = await cli(
      ["goal", "create", "--file", goalPath, "--json"],
      [jsonResponse(201, { data: { id: UUID_A } }, { "idempotent-replayed": "true" })],
    );
    expect(JSON.parse(replayed.out)).toMatchObject({
      ok: true,
      replayed: true,
      data: { data: { id: UUID_A } },
    });
  });
});

// ---------------------------------------------------------------------------
// Opt-in read-only smoke against the live deployment
// ---------------------------------------------------------------------------

const liveSmoke = process.env.SPACECOORD_LIVE_SMOKE === "1" ? describe : describe.skip;

liveSmoke("spacecoord live read-only smoke (SPACECOORD_LIVE_SMOKE=1)", () => {
  it("health reports live mode against the production deployment", async () => {
    const out = captureStream();
    const err = captureStream();
    const code = await runCommand(["health"], {
      stdout: out.stream,
      stderr: err.stream,
      env: { SPACECOORD_AUTH_FILE: authFile },
    });
    expect(code).toBe(0);
    expect(out.text()).toContain("mode:       live");
  });

  it("guest Space View of the seeded demo goal is readable without a token", async () => {
    const out = captureStream();
    const err = captureStream();
    const code = await runCommand(
      ["goal", "show", "cd3f029c-4824-4b08-a546-de34de4fa2a4", "--view"],
      { stdout: out.stream, stderr: err.stream, env: { SPACECOORD_AUTH_FILE: authFile } },
    );
    expect(code).toBe(0);
    const text = out.text();
    expect(text).toContain("space view — Evaluate Northstar Data Systems");
    expect(text).toContain("agent activity");
  });
});
