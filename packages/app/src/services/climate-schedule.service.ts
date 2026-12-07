import type { IntegrationProviderId } from '@navet/app/types/provider';
import { parseProviderScopedId } from '@navet/app/utils/provider-ids';
import { homeAssistantService } from './home-assistant.service';

export const CLIMATE_SCHEDULE_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type ClimateScheduleDay = (typeof CLIMATE_SCHEDULE_DAYS)[number];

export interface ClimateSchedulePeriod {
  days: ClimateScheduleDay[];
  start: string;
  end: string;
  temperature: number;
}

export type ClimateScheduleOutside =
  | { action: 'off' }
  | { action: 'temperature'; temperature: number };

export interface ClimateSchedule {
  enabled: boolean;
  periods: ClimateSchedulePeriod[];
  outside: ClimateScheduleOutside;
}

export interface ClimateScheduleEntry extends ClimateSchedule {
  entityId: string;
  updatedAt?: string | null;
  nextChange: { at: string; action: 'off' | 'temperature'; temperature?: number } | null;
  lastError: { at: string; message: string } | null;
}

export interface ClimateScheduleDocument {
  schemaVersion: 1;
  revision: number;
  timeZone: string;
  schedules: Record<string, ClimateScheduleEntry>;
}

export class ClimateScheduleUnavailableError extends Error {}
export class ClimateScheduleConflictError extends Error {}

const COMMANDS = {
  get: 'navet/climate_schedules/get',
  subscribe: 'navet/climate_schedules/subscribe',
  set: 'navet/climate_schedules/set',
  delete: 'navet/climate_schedules/delete',
} as const;

function readError(error: unknown) {
  if (!error || typeof error !== 'object') return { code: undefined, message: String(error) };
  const value = error as { code?: unknown; message?: unknown };
  return {
    code: typeof value.code === 'string' ? value.code : undefined,
    message: typeof value.message === 'string' ? value.message : String(error),
  };
}

function toScheduleError(error: unknown) {
  const { code, message } = readError(error);
  if (code === 'unknown_command' || code === 'not_ready') {
    return new ClimateScheduleUnavailableError(message);
  }
  if (code === 'stale_revision') return new ClimateScheduleConflictError(message);
  return error instanceof Error ? error : new Error(message);
}

function requireConnection() {
  const connection = homeAssistantService.getConnection();
  if (!connection) throw new ClimateScheduleUnavailableError('Home Assistant is not connected');
  return connection;
}

function isScheduleDocument(value: unknown): value is ClimateScheduleDocument {
  if (!value || typeof value !== 'object') return false;
  const document = value as Partial<ClimateScheduleDocument>;
  return (
    document.schemaVersion === 1 &&
    typeof document.revision === 'number' &&
    !!document.schedules &&
    typeof document.schedules === 'object'
  );
}

async function send(type: string, payload: Record<string, unknown> = {}) {
  const connection = requireConnection();
  let value: unknown;
  try {
    value = await connection.sendMessagePromise({ type, ...payload });
  } catch (error) {
    throw toScheduleError(error);
  }
  if (!isScheduleDocument(value)) {
    throw new ClimateScheduleUnavailableError('Unsupported thermostat schedule document');
  }
  return value;
}

export function resolveClimateScheduleEntityId(
  entityId: string,
  providerId: IntegrationProviderId | undefined
): string | null {
  if (providerId !== 'home_assistant') return null;
  const nativeId = parseProviderScopedId(entityId)?.nativeId ?? entityId;
  return nativeId.startsWith('climate.') ? nativeId : null;
}

export async function loadClimateSchedules(): Promise<ClimateScheduleDocument> {
  return await send(COMMANDS.get);
}

export async function subscribeClimateSchedules(
  onDocument: (document: ClimateScheduleDocument) => void
): Promise<() => void> {
  const connection = requireConnection();
  try {
    return await connection.subscribeMessage(
      (value: unknown) => {
        if (isScheduleDocument(value)) onDocument(value);
      },
      { type: COMMANDS.subscribe }
    );
  } catch (error) {
    throw toScheduleError(error);
  }
}

export async function saveClimateSchedule(
  entityId: string,
  schedule: ClimateSchedule,
  baseRevision: number
): Promise<ClimateScheduleDocument> {
  return await send(COMMANDS.set, { entityId, schedule, baseRevision });
}

export async function deleteClimateSchedule(
  entityId: string,
  baseRevision: number
): Promise<ClimateScheduleDocument> {
  return await send(COMMANDS.delete, { entityId, baseRevision });
}
