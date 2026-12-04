import { randomUUID } from "node:crypto";

export type IntegrationOutboxRecord = {
  id: string;
  sourceEventId: string;
  tenantId: string;
  gymId: string;
  memberId: string;
  memberAuthUserId: string;
  actorUserId: string | null;
  actorAuthUserId: string | null;
  eventType: string;
  sourceType: string;
  sourceId: string;
  sourceVersion: number;
  scheduledAt: Date | null;
  payload: unknown;
  attempts: number;
  lockedUntil: Date;
};

export type IntegrationOutboxStore = {
  claim(limit: number, now: Date, leaseUntil: Date): Promise<IntegrationOutboxRecord[]>;
  markDelivered(id: string, leaseUntil: Date, at: Date): Promise<boolean>;
  markFailed(input: { id: string; leaseUntil: Date; code: string; attempts: number; availableAt: Date; deadLetteredAt: Date | null }): Promise<boolean>;
};

export type IntegrationOutboxDispatchResult = {
  selected: number;
  delivered: number;
  failed: number;
  deadLettered: number;
  failures: Array<{ id: string; code: string }>;
};

export function retryDelayMs(attempts: number): number {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("invalid_outbox_attempts");
  return Math.min(60 * 60 * 1000, 30_000 * 2 ** Math.min(attempts - 1, 7));
}

export async function dispatchIntegrationOutbox(input: {
  store: IntegrationOutboxStore;
  send: (event: IntegrationOutboxRecord) => Promise<void>;
  limit?: number;
  maxAttempts?: number;
  now?: () => Date;
  leaseMs?: number;
}): Promise<IntegrationOutboxDispatchResult> {
  const limit = input.limit ?? 50;
  const maxAttempts = input.maxAttempts ?? 12;
  const now = (input.now ?? (() => new Date()))();
  const leaseMs = input.leaseMs ?? 60_000;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500
    || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50
    || !Number.isInteger(leaseMs) || leaseMs < 10_000 || leaseMs > 300_000) {
    throw new Error("invalid_outbox_dispatch_options");
  }
  const events = await input.store.claim(limit, now, new Date(now.valueOf() + leaseMs));
  const result: IntegrationOutboxDispatchResult = {
    selected: events.length, delivered: 0, failed: 0, deadLettered: 0, failures: [],
  };
  for (const event of events) {
    try {
      await input.send(event);
      if (await input.store.markDelivered(event.id, event.lockedUntil, (input.now ?? (() => new Date()))())) {
        result.delivered++;
      }
    } catch (error) {
      const code = safeErrorCode(error);
      const deadLetteredAt = event.attempts >= maxAttempts ? (input.now ?? (() => new Date()))() : null;
      const retryAt = deadLetteredAt ?? new Date((input.now ?? (() => new Date()))().valueOf() + retryDelayMs(event.attempts));
      const updated = await input.store.markFailed({
        id: event.id, leaseUntil: event.lockedUntil, code, attempts: event.attempts,
        availableAt: retryAt, deadLetteredAt,
      });
      if (updated) {
        result.failed++;
        if (deadLetteredAt) result.deadLettered++;
        result.failures.push({ id: event.id, code });
      }
    }
  }
  return result;
}

function safeErrorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code : "integration_dispatch_failed";
  return /^[a-z0-9_]{1,100}$/.test(code) ? code : "integration_dispatch_failed";
}

export function createOutboxJwtId(): string {
  return randomUUID();
}
