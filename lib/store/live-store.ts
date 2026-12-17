/**
 * Live store — NOT IMPLEMENTED in this scaffold.
 *
 * When every required env var is present the app leaves mock mode, but the Supabase-backed
 * store (service-role client + explicit authorization checks + transactional event writes)
 * belongs to the vertical-slice work. Until it lands, every data method fails closed with
 * 503 BACKEND_NOT_CONFIGURED. Nothing here pretends to have read or written a database.
 */

import type {
  CommandContext,
  CommandResult,
  CoordinationRequestRecord,
  EventPage,
  GoalRecord,
  SourceSpaceRecord,
  SpaceCoordStore,
  SpaceViewProjection,
} from "./types";
import { StoreError } from "./types";
import type {
  CoordinationRequestCreateInput,
  GoalCreateInput,
  SourceSpaceCreateInput,
} from "../validation/schemas";

function notConfigured(operation: string): never {
  throw new StoreError(
    "BACKEND_NOT_CONFIGURED",
    `Live mode is enabled but the Supabase-backed store is not wired yet (${operation}). Run without the live env vars for MOCK MODE, or implement lib/store/live-store.ts.`,
    503,
    { operation },
  );
}

export const liveStore: SpaceCoordStore = {
  kind: "live",
  async createGoal(_input: GoalCreateInput, _ctx: CommandContext): Promise<CommandResult<GoalRecord>> {
    return notConfigured("createGoal");
  },
  async getGoal(_goalId: string): Promise<GoalRecord | null> {
    return notConfigured("getGoal");
  },
  async createSourceSpace(
    _goalId: string,
    _input: SourceSpaceCreateInput,
    _ctx: CommandContext,
  ): Promise<CommandResult<SourceSpaceRecord>> {
    return notConfigured("createSourceSpace");
  },
  async createCoordinationRequest(
    _input: CoordinationRequestCreateInput,
    _ctx: CommandContext,
  ): Promise<CommandResult<CoordinationRequestRecord>> {
    return notConfigured("createCoordinationRequest");
  },
  async listEvents(_goalId: string, _after: number, _limit: number): Promise<EventPage> {
    return notConfigured("listEvents");
  },
  async getSpaceView(_goalId: string): Promise<SpaceViewProjection | null> {
    return notConfigured("getSpaceView");
  },
};
