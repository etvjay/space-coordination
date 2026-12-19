/**
 * spacecoord space — Source Spaces and agent mandates.
 *
 * The real source-space schema (lib/validation/schemas.ts sourceSpaceCreateSchema) is
 * {name, purpose, responsibility_statement, parent_space_id?, context_policy?} — mandate
 * fields (allowed_operations, denied_operations, allowed_models, expires_at) live on the
 * SEPARATE mandate route (mandateCreateSchema), so they are a separate subcommand here.
 */

import { UsageError } from "../errors.mjs";
import { assertUuid, isUuid, optionalString } from "../args.mjs";
import { readJsonFile } from "../files.mjs";
import { pad, short } from "../print.mjs";

const HELP_CREATE = `spacecoord space create — create a Source Space (POST /api/v1/goals/{goalId}/source-spaces)

Usage:
  spacecoord space create --goal <goalId> --name N --purpose P --responsibility R [--parent <uuid>]
  spacecoord space create --goal <goalId> --file space.json

Body (strict server schema):
  name                     1-160 chars
  purpose                  1-4000 chars
  responsibility_statement 1-4000 chars
  parent_space_id          optional UUID
  context_policy           optional object (via --file only)

Note: mandate-style fields (allowed_operations, denied_operations, allowed_models,
expires_at) belong to mandates, not spaces — see "spacecoord space mandate".`;

const HELP_MANDATE = `spacecoord space mandate — issue an agent mandate
(POST /api/v1/goals/{goalId}/source-spaces/{spaceId}/mandates)

Usage:
  spacecoord space mandate --goal G --space S --principal <agentPrincipalId> \\
      [--allowed-operation op ...] [--denied-operation op ...] [--allowed-model m ...] \\
      [--expires-at 2026-12-31T00:00:00Z] [--scope-file scope.json]
  spacecoord space mandate --goal G --space S --file mandate.json

Body (strict server schema):
  subject_principal_id   required UUID (the agent principal that receives the mandate)
  allowed_operations     ≤50 strings
  denied_operations      ≤50 strings
  allowed_models         ≤20 strings (e.g. "auto" for the Nexus Auto router)
  expires_at             optional ISO-8601 with offset
  scope_json             optional object (honours authorized_document_ids and summary)

A task must reference a mandate (mandate_id) before an agent execution can run on it.`;

export const create = {
  flags: {
    goal: { value: true },
    name: { value: true },
    purpose: { value: true },
    responsibility: { value: true },
    parent: { value: true },
    file: { value: true },
  },
  help: HELP_CREATE,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const body = flags.file ? readJsonFile(flags.file, "--file") : {};
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new UsageError("--file must contain a JSON object");
    }
    const name = optionalString(flags, "name") ?? body.name;
    const purpose = optionalString(flags, "purpose") ?? body.purpose;
    const responsibility =
      optionalString(flags, "responsibility") ?? body.responsibility_statement;
    if (typeof name !== "string" || name.trim() === "") {
      throw new UsageError("--name is required (1-160 chars) unless --file provides it");
    }
    if (typeof purpose !== "string" || purpose.trim() === "") {
      throw new UsageError("--purpose is required (1-4000 chars) unless --file provides it");
    }
    if (typeof responsibility !== "string" || responsibility.trim() === "") {
      throw new UsageError(
        "--responsibility is required (1-4000 chars) unless --file provides responsibility_statement",
      );
    }
    const parent = optionalString(flags, "parent") ?? body.parent_space_id;
    if (parent !== undefined && !isUuid(parent)) {
      throw new UsageError("--parent must be a UUID");
    }

    const payload = {
      name: name.trim(),
      purpose: purpose.trim(),
      responsibility_statement: responsibility.trim(),
      ...(parent !== undefined ? { parent_space_id: parent } : {}),
      ...(body.context_policy !== undefined ? { context_policy: body.context_policy } : {}),
    };

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/source-spaces`,
      body: payload,
      idempotent: true,
    });
    const response = result.body;
    const space = response?.data ?? {};
    ctx.human([
      `source space ${space.id} created in goal ${goalId}`,
      `${pad("name")}${short(space.name, 90)}`,
      `${pad("purpose")}${short(space.purpose, 110)}`,
      `${pad("responsibility")}${short(space.responsibility_statement, 110)}`,
      `${pad("lifecycle")}${space.lifecycle_status ?? "?"}`,
      ...(response?.event ? [`${pad("event")}seq ${response.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};

export const mandate = {
  flags: {
    goal: { value: true },
    space: { value: true },
    principal: { value: true },
    file: { value: true },
    "allowed-operation": { value: true, repeat: true },
    "denied-operation": { value: true, repeat: true },
    "allowed-model": { value: true, repeat: true },
    "expires-at": { value: true },
    "scope-file": { value: true },
  },
  help: HELP_MANDATE,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const spaceId = assertUuid(optionalString(flags, "space") ?? "", "--space (sourceSpaceId)");
    const body = flags.file ? readJsonFile(flags.file, "--file") : {};
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new UsageError("--file must contain a JSON object");
    }
    const principal = optionalString(flags, "principal") ?? body.subject_principal_id;
    if (typeof principal !== "string" || !isUuid(principal)) {
      throw new UsageError(
        "--principal is required (the agent principal UUID) unless --file provides subject_principal_id",
      );
    }
    const repeatable = (flagName, bodyKey) => {
      const fromFlags = (flags[flagName] ?? []).filter(
        (v) => typeof v === "string" && v.trim() !== "",
      );
      return fromFlags.length > 0 ? fromFlags : body[bodyKey];
    };

    const payload = {
      subject_principal_id: principal,
      ...(repeatable("allowed-operation", "allowed_operations") !== undefined
        ? { allowed_operations: repeatable("allowed-operation", "allowed_operations") }
        : {}),
      ...(repeatable("denied-operation", "denied_operations") !== undefined
        ? { denied_operations: repeatable("denied-operation", "denied_operations") }
        : {}),
      ...(repeatable("allowed-model", "allowed_models") !== undefined
        ? { allowed_models: repeatable("allowed-model", "allowed_models") }
        : {}),
      ...(optionalString(flags, "expires-at") !== undefined || body.expires_at !== undefined
        ? { expires_at: optionalString(flags, "expires-at") ?? body.expires_at }
        : {}),
      ...(flags["scope-file"]
        ? { scope_json: readJsonFile(flags["scope-file"], "--scope-file") }
        : body.scope_json !== undefined
          ? { scope_json: body.scope_json }
          : {}),
    };

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/source-spaces/${spaceId}/mandates`,
      body: payload,
      idempotent: true,
    });
    const response = result.body;
    const record = response?.data ?? {};
    ctx.human([
      `mandate ${record.id} issued to principal ${principal} in space ${spaceId} (status=${record.status})`,
      `${pad("allowed ops")}${short((record.allowed_operations ?? []).join(", "), 90) || "—"}`,
      `${pad("denied ops")}${short((record.denied_operations ?? []).join(", "), 90) || "—"}`,
      `${pad("allowed models")}${short((record.allowed_models ?? []).join(", "), 90) || "—"}`,
      `${pad("expires")}${record.expires_at ?? "—"}`,
      ...(response?.event ? [`${pad("event")}seq ${response.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};
