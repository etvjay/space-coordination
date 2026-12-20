/**
 * spacecoord auth — session credentials.
 *
 * Tokens come from Supabase Auth (lib/auth.ts verifies the JWT against
 * {SUPABASE_URL}/auth/v1/user); the browser has /signin and /signup for humans, and this
 * command is the headless equivalent. `login` performs the password grant and stores the
 * session in ~/.spacecoord/auth.json (chmod 600). `signup` creates the account through the
 * public API (POST /api/v1/auth/signup: Supabase Auth user + your own workspace) and signs
 * in immediately. Secrets arrive via flags-at-login (interactively rare) or env/config
 * file — never logged, never echoed.
 */

import { DomainError, UsageError } from "../errors.mjs";
import { optionalString, requiredString } from "../args.mjs";
import { pad, short } from "../print.mjs";
import {
  clearAuthFile,
  decodeJwtPayload,
  loginWithPassword,
  readAuthFile,
  verifySupabaseUser,
  writeAuthFile,
} from "../authfile.mjs";

const HELP_LOGIN = `spacecoord auth login — obtain and store a session

Usage:
  spacecoord auth login --email <email> --password <password>
  spacecoord auth login --token <supabase-access-token>
  spacecoord auth login --demo

Modes:
  --email + --password  Supabase password grant (POST {SUPABASE_URL}/auth/v1/token?grant_type=password).
                        Requires SPACECOORD_SUPABASE_URL + SPACECOORD_SUPABASE_ANON_KEY (or
                        NEXT_PUBLIC_SUPABASE_* via --env-file .env.local, or a --config file).
  --token <t>           store an existing Supabase access token verbatim.
  --demo                use the shared buildathon demo credential from SPACECOORD_DEMO_TOKEN
                        (maps to the seeded demo owner; only where the deployment enables it).

The session is saved to ~/.spacecoord/auth.json (chmod 600); override with
SPACECOORD_AUTH_FILE. The token is sent as Authorization: Bearer on every mutating call.

Global flags: --url --json --key --timeout --token --config --env-file --quiet`;

const HELP_STATUS = `spacecoord auth status — show the current principal

Usage:
  spacecoord auth status

Prints the principal email, token kind and expiry decoded locally from the JWT. When
Supabase credentials are configured, the token is also verified against
GET {SUPABASE_URL}/auth/v1/user (the same check the app performs per request).

Exit codes: 0 usable session; 1 no session / expired / rejected by Supabase.`;

const HELP_LOGOUT = `spacecoord auth logout — remove the stored session

Usage:
  spacecoord auth logout

Deletes ~/.spacecoord/auth.json (or SPACECOORD_AUTH_FILE).`;

function sessionExpiresAt(session) {
  if (typeof session.expires_at === "number") return session.expires_at;
  const payload = decodeJwtPayload(String(session.access_token ?? ""));
  return payload && typeof payload.exp === "number" ? payload.exp : null;
}

function describeExpiry(expiresAt) {
  if (expiresAt === null) return "unknown (no expiry recorded)";
  const iso = new Date(expiresAt * 1000).toISOString();
  const delta = expiresAt - Math.floor(Date.now() / 1000);
  return delta > 0 ? `${iso} (in ${delta}s)` : `${iso} (EXPIRED ${-delta}s ago)`;
}

export const login = {
  flags: { email: { value: true }, password: { value: true }, token: { value: true }, demo: {} },
  help: HELP_LOGIN,
  async run(ctx, { flags }) {
    let session;
    if (flags.demo) {
      const demoToken = ctx.config.demoToken;
      if (!demoToken) {
        throw new UsageError(
          "--demo requires SPACECOORD_DEMO_TOKEN to be set (or demo_token in a --config file); " +
            "the shared demo credential is unset by default on production deployments",
        );
      }
      session = {
        access_token: demoToken,
        refresh_token: null,
        expires_at: null,
        email: "shared-demo-credential",
        kind: "demo",
        saved_at: new Date().toISOString(),
      };
    } else if (typeof flags.token === "string" && flags.token.trim() !== "") {
      const token = flags.token.trim();
      const payload = decodeJwtPayload(token);
      session = {
        access_token: token,
        refresh_token: null,
        expires_at: payload && typeof payload.exp === "number" ? payload.exp : null,
        email: payload?.email ?? null,
        kind: "token",
        saved_at: new Date().toISOString(),
      };
    } else if (flags.email !== undefined || flags.password !== undefined) {
      const email = requiredString(flags, "email", "with --password for the password grant");
      const password = requiredString(flags, "password");
      session = await loginWithPassword({
        email,
        password,
        supabaseUrl: ctx.config.supabaseUrl,
        anonKey: ctx.config.supabaseAnonKey,
        fetchImpl: ctx.fetchImpl,
      });
    } else {
      throw new UsageError(
        "choose a login mode: --email X --password Y | --token T | --demo (see spacecoord auth login --help)",
      );
    }

    writeAuthFile(ctx.config.authFile, session);
    ctx.human([
      `logged in as ${session.email ?? "unknown principal"} (kind=${session.kind})`,
      `session saved to ${ctx.config.authFile} (chmod 600)`,
      `expires: ${describeExpiry(sessionExpiresAt(session))}`,
    ]);
    ctx.emit({
      email: session.email,
      kind: session.kind,
      expires_at: sessionExpiresAt(session),
      auth_file: ctx.config.authFile,
    });
  },
};

const HELP_SIGNUP = `spacecoord auth signup — create an account and sign in

Usage:
  spacecoord auth signup --email <email> --password <password> [--name <display name>]

Creates a real account through the public API:
  POST {SPACECOORD_URL}/api/v1/auth/signup   { email, password, display_name }

The server creates the Supabase Auth user (service-role key stays server-side) and
provisions your own workspace: one personal organization + one human principal. A new
account holds exactly one capability — goal.create — until its first Goal Space is
created, which grants the owner membership. --name defaults to the email local part.

Then the same password grant as \`auth login\` runs and the session is saved.

Errors: 409 EMAIL_ALREADY_REGISTERED (use auth login instead), 422 validation,
429 rate limited. Global flags: --url --json --timeout --config --env-file --quiet`;

export const signup = {
  flags: { email: { value: true }, password: { value: true }, name: { value: true } },
  help: HELP_SIGNUP,
  async run(ctx, { flags }) {
    const email = requiredString(flags, "email", "with --password to create the account");
    const password = requiredString(flags, "password", "at least 8 characters");
    if (password.length < 8) {
      throw new UsageError("password must be at least 8 characters");
    }
    const displayName = optionalString(flags, "name") ?? email.split("@")[0];

    const result = await ctx.client.request({
      method: "POST",
      path: "/api/v1/auth/signup",
      body: { email, password, display_name: displayName },
      auth: false,
    });
    const data = (result.body && result.body.data) || {};

    const session = await loginWithPassword({
      email,
      password,
      supabaseUrl: ctx.config.supabaseUrl,
      anonKey: ctx.config.supabaseAnonKey,
      fetchImpl: ctx.fetchImpl,
    });
    session.kind = "signup";
    writeAuthFile(ctx.config.authFile, session);

    const recoveryCodes = Array.isArray(data.recovery_codes) ? data.recovery_codes : [];
    ctx.human([
      `account created for ${email}`,
      `workspace: ${data.workspace_name ?? "your personal workspace"} (created=${String(data.created)})`,
      data.principal_id ? `principal ${short(data.principal_id)} · organization ${short(data.organization_id)}` : null,
      recoveryCodes.length > 0
        ? `recovery codes (shown once — store them offline): ${recoveryCodes.join(" ")}`
        : null,
      `verification email: ${data.verification_email ?? "unconfigured"}`,
      `logged in — session saved to ${ctx.config.authFile} (chmod 600)`,
      `expires: ${describeExpiry(sessionExpiresAt(session))}`,
    ].filter(Boolean));
    ctx.emit({
      email,
      created: data.created ?? true,
      principal_id: data.principal_id ?? null,
      organization_id: data.organization_id ?? null,
      workspace_name: data.workspace_name ?? null,
      recovery_codes: recoveryCodes,
      verification_email: data.verification_email ?? "unconfigured",
      expires_at: sessionExpiresAt(session),
      auth_file: ctx.config.authFile,
    });
  },
};

export const status = {
  flags: {},
  help: HELP_STATUS,
  async run(ctx) {
    const session = readAuthFile(ctx.config.authFile);
    if (session === null || typeof session.access_token !== "string") {
      throw new DomainError(
        "NOT_LOGGED_IN",
        `no session found at ${ctx.config.authFile} — run "spacecoord auth login"`,
      );
    }
    const kind = typeof session.kind === "string" ? session.kind : "token";
    const payload = decodeJwtPayload(session.access_token);

    if (payload === null) {
      // Opaque shared credential (demo token): cannot be verified against Supabase Auth;
      // the app validates it per request instead.
      ctx.human([
        `kind:      ${kind} (opaque shared credential — not a Supabase JWT)`,
        `verified:  n/a — the app validates this credential per request`,
        `auth file: ${ctx.config.authFile}`,
      ]);
      ctx.emit({ kind, verified: null, auth_file: ctx.config.authFile });
      return;
    }

    const expiresAt = sessionExpiresAt(session);
    const expired = expiresAt !== null && expiresAt <= Math.floor(Date.now() / 1000);

    let verified = null;
    let verifyNote = "skipped (no Supabase URL/anon key configured)";
    if (ctx.config.supabaseUrl && ctx.config.supabaseAnonKey) {
      const result = await verifySupabaseUser({
        token: session.access_token,
        supabaseUrl: ctx.config.supabaseUrl,
        anonKey: ctx.config.supabaseAnonKey,
        fetchImpl: ctx.fetchImpl,
      });
      verified = result.ok;
      verifyNote = result.ok
        ? `yes — Supabase /auth/v1/user (${result.user?.email ?? "email unknown"})`
        : `no — session rejected (${result.reason})`;
    }

    const email = session.email ?? payload.email ?? null;
    ctx.human([
      `principal: ${email ?? `sub ${String(payload.sub ?? "?")}`}`,
      `kind:      ${kind}`,
      `expires:   ${describeExpiry(expiresAt)}`,
      `verified:  ${verifyNote}`,
      `auth file: ${ctx.config.authFile}`,
    ]);
    ctx.emit({
      email,
      sub: payload.sub ?? null,
      kind,
      expires_at: expiresAt,
      expired,
      verified,
      auth_file: ctx.config.authFile,
    });

    if (expired) {
      throw new DomainError("SESSION_EXPIRED", "the stored access token has expired — re-run spacecoord auth login");
    }
    if (verified === false) {
      throw new DomainError("SESSION_INVALID", "Supabase rejected the stored token — re-run spacecoord auth login");
    }
  },
};

export const logout = {
  flags: {},
  help: HELP_LOGOUT,
  async run(ctx) {
    const existed = readAuthFile(ctx.config.authFile) !== null;
    clearAuthFile(ctx.config.authFile);
    ctx.human([
      existed
        ? `logged out (removed ${ctx.config.authFile})`
        : `no session found (nothing to remove at ${ctx.config.authFile})`,
    ]);
    ctx.emit({ logged_out: true, existed });
  },
};


const HELP_FORGOT = `spacecoord auth forgot-password — request a password reset link

Usage:
  spacecoord auth forgot-password --email <email>

Calls POST /api/v1/auth/password/forgot. The API answers 202 for every well-formed address
(it never confirms whether an account exists); email_delivery_configured says whether this
deployment can actually send mail. Without a mail provider, reset with a one-time recovery
code instead: spacecoord auth reset-password --email X --code XXXXX-XXXXX --password Y.

Global flags: --url --json --timeout --config --env-file --quiet`;

export const forgotPassword = {
  flags: { email: { value: true } },
  help: HELP_FORGOT,
  async run(ctx, { flags }) {
    const email = requiredString(flags, "email", "the address of your account");
    const result = await ctx.client.request({
      method: "POST",
      path: "/api/v1/auth/password/forgot",
      body: { email },
      auth: false,
    });
    const data = (result.body && result.body.data) || {};
    ctx.human([
      `reset requested for ${email} — if the account exists, a single-use link is on its way`,
      data.email_delivery_configured
        ? "email delivery: configured"
        : "email delivery: NOT configured on this deployment — use a recovery code instead " +
          "(spacecoord auth reset-password --email X --code XXXXX-XXXXX --password Y)",
    ]);
    ctx.emit({
      accepted: data.accepted === true,
      email_delivery_configured: data.email_delivery_configured === true,
    });
  },
};

const HELP_RESET = `spacecoord auth reset-password — set a new password

Usage:
  spacecoord auth reset-password --token <reset-token> --password <new-password>
  spacecoord auth reset-password --email <email> --code <recovery-code> --password <new-password>

Calls POST /api/v1/auth/password/reset with either the emailed single-use token or one of the
one-time recovery codes shown at signup (XXXXX-XXXXX). Both work once. Nothing is stored in
the auth file; sign in afterwards with "spacecoord auth login".

Errors: 400 AUTH_TOKEN_INVALID / RECOVERY_CODE_INVALID (used, expired or wrong), 422 validation.
Global flags: --url --json --timeout --config --env-file --quiet`;

export const resetPassword = {
  flags: { token: { value: true }, email: { value: true }, code: { value: true }, password: { value: true } },
  help: HELP_RESET,
  async run(ctx, { flags }) {
    const password = requiredString(flags, "password", "at least 8 characters");
    if (password.length < 8) throw new UsageError("password must be at least 8 characters");
    const body = { password };
    if (typeof flags.token === "string" && flags.token.trim() !== "") {
      body.token = flags.token.trim();
    } else {
      body.email = requiredString(flags, "email", "with --code, or pass --token");
      body.recovery_code = requiredString(flags, "code", "a one-time recovery code (XXXXX-XXXXX)");
    }
    const result = await ctx.client.request({
      method: "POST",
      path: "/api/v1/auth/password/reset",
      body,
      auth: false,
    });
    const data = (result.body && result.body.data) || {};
    ctx.human([
      "password updated",
      `method: ${data.method ?? (body.token ? "token" : "recovery_code")} — that secret cannot be used again`,
      "next: spacecoord auth login --email <email> --password <new-password>",
    ]);
    ctx.emit({ reset: data.reset === true, method: data.method ?? null });
  },
};

const HELP_VERIFY = `spacecoord auth verify-email — confirm an email address

Usage:
  spacecoord auth verify-email --token <token-from-the-link>

Calls POST /api/v1/auth/email/verify. Verification unlocks more than one Goal Space; a new
account can create one Goal Space before verifying. Tokens are single-use and expire after
30 minutes. Errors: 400 AUTH_TOKEN_INVALID.

Global flags: --url --json --timeout --config --env-file --quiet`;

export const verifyEmail = {
  flags: { token: { value: true } },
  help: HELP_VERIFY,
  async run(ctx, { flags }) {
    const token = requiredString(flags, "token", "from the verification link");
    const result = await ctx.client.request({
      method: "POST",
      path: "/api/v1/auth/email/verify",
      body: { token },
      auth: false,
    });
    const data = (result.body && result.body.data) || {};
    ctx.human([
      data.already_verified ? "email was already verified" : "email verified",
      "you can now create more than one Goal Space",
    ]);
    ctx.emit({ verified: data.verified === true, already_verified: data.already_verified === true });
  },
};
