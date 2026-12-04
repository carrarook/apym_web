import { z } from "zod";
import { withSystemDatabaseTransaction } from "@/lib/prisma";
import {
  dispatchIntegrationOutbox, createOutboxJwtId,
  type IntegrationOutboxRecord, type IntegrationOutboxStore,
} from "@/lib/apym/integration-outbox-dispatch";
import {
  sendApymAssessmentProjection, sendApymIdentityProjection, sendApymNotificationProjection,
} from "@/lib/apym/gymkhana-s2s-client";

const IdentityPayload = z.object({
  sourceEventId: z.string().uuid(), identityType: z.enum(["admin", "trainer", "member"]),
  gymkhanaIdentityId: z.string().min(1), authUserId: z.string().uuid(),
  sourceVersion: z.number().int().positive(), status: z.enum(["active", "revoked"]),
}).strict();
const AssessmentPayload = z.object({
  sourceEventId: z.string().uuid(), sourceAssessmentId: z.string().min(1),
  gymkhanaMemberId: z.string().min(1), sourceVersion: z.number().int().positive(),
  assessedAt: z.iso.datetime({ offset: true }), notes: z.string().max(500).nullable(),
  measurements: z.array(z.object({
    metric: z.enum(["height", "body_weight", "body_fat_percentage", "chest_circumference", "waist_circumference", "hip_circumference", "arm_circumference", "thigh_circumference"]),
    value: z.number().finite(), unit: z.enum(["cm", "kg", "percent"]),
  }).strict()).min(1).max(8),
}).strict();
const NotificationPayload = z.object({
  sourceEventId: z.string().uuid(), sourceMemberId: z.string().min(1),
  category: z.enum(["billing", "workout"]),
  eventType: z.enum(["bill_due", "bill_overdue", "workout_reminder"]),
  scheduledAt: z.iso.datetime({ offset: true }),
}).strict();

function requiredActor(event: IntegrationOutboxRecord) {
  if (!event.actorUserId || !event.actorAuthUserId) throw Object.assign(new Error("outbox_actor_identity_missing"), { code: "outbox_actor_identity_missing" });
  return { gymkhanaUserId: event.actorUserId, authUserId: event.actorAuthUserId };
}

export const apymIntegrationOutboxStore: IntegrationOutboxStore = {
  async claim(limit, now, leaseUntil) {
    return withSystemDatabaseTransaction("outbox_dispatch", async (tx) => {
      const candidates = await tx.apymIntegrationOutbox.findMany({
        where: {
          deliveredAt: null, deadLetteredAt: null, availableAt: { lte: now },
          TenantLink: { is: { status: "ACTIVE", revokedAt: null } },
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
        },
        orderBy: [{ createdAt: "asc" }, { tenantId: "asc" }, { gymId: "asc" }],
        take: limit,
      });
      const claimed: IntegrationOutboxRecord[] = [];
      for (const row of candidates) {
        const updated = await tx.apymIntegrationOutbox.updateMany({
          where: {
            id: row.id, deliveredAt: null, deadLetteredAt: null, availableAt: { lte: now },
            OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
          },
          data: { lockedUntil: leaseUntil, attempts: { increment: 1 } },
        });
        if (updated.count !== 1) continue;
        claimed.push({ ...row, lockedUntil: leaseUntil, attempts: row.attempts + 1 });
      }
      return claimed;
    });
  },
  async markDelivered(id, leaseUntil, at) {
    return withSystemDatabaseTransaction("outbox_dispatch", async (tx) => {
      const updated = await tx.apymIntegrationOutbox.updateMany({
        where: { id, deliveredAt: null, deadLetteredAt: null, lockedUntil: leaseUntil },
        data: { deliveredAt: at, lockedUntil: null, lastErrorCode: null },
      });
      return updated.count === 1;
    });
  },
  async markFailed(input) {
    return withSystemDatabaseTransaction("outbox_dispatch", async (tx) => {
      const updated = await tx.apymIntegrationOutbox.updateMany({
        where: { id: input.id, deliveredAt: null, deadLetteredAt: null, lockedUntil: input.leaseUntil },
        data: {
          lockedUntil: null, lastErrorCode: input.code, availableAt: input.availableAt,
          deadLetteredAt: input.deadLetteredAt,
        },
      });
      return updated.count === 1;
    });
  },
};

export async function dispatchApymIntegrationOutbox(limit = 50) {
  return dispatchIntegrationOutbox({
    store: apymIntegrationOutboxStore,
    limit,
    send: async (event) => {
      if (event.sourceEventId !== readSourceEventId(event.payload)) {
        throw Object.assign(new Error("outbox_source_event_mismatch"), { code: "outbox_source_event_mismatch" });
      }
      const actor = requiredActor(event);
      const jwtId = createOutboxJwtId();
      if (event.eventType === "identity.link.changed" && event.sourceType === "identity_link") {
        const parsed = IdentityPayload.parse(event.payload);
        await sendApymIdentityProjection({
          ...actor, tenantId: event.tenantId, gymId: event.gymId, jwtId,
          idempotencyKey: event.sourceEventId, request: parsed,
        });
        return;
      }
      if (event.eventType === "assessment.created" && event.sourceType === "physical_assessment") {
        const parsed = AssessmentPayload.parse(event.payload);
        await sendApymAssessmentProjection({
          ...actor, tenantId: event.tenantId, gymId: event.gymId,
          memberAuthUserId: event.memberAuthUserId, idempotencyKey: event.sourceEventId,
          jwtId, request: parsed,
        });
        return;
      }
      if (event.eventType === "notification.scheduled" && event.sourceType === "reminder") {
        const parsed = NotificationPayload.parse(event.payload);
        if (parsed.sourceMemberId !== event.memberId) {
          throw Object.assign(new Error("outbox_notification_member_mismatch"), { code: "outbox_notification_member_mismatch" });
        }
        await sendApymNotificationProjection({
          ...actor, tenantId: event.tenantId, gymId: event.gymId,
          memberAuthUserId: event.memberAuthUserId, idempotencyKey: event.sourceEventId,
          jwtId, request: parsed,
        });
        return;
      }
      throw Object.assign(new Error("outbox_event_type_unsupported"), { code: "outbox_event_type_unsupported" });
    },
  });
}

function readSourceEventId(payload: unknown): string | null {
  const parsed = z.object({ sourceEventId: z.string().uuid() }).passthrough().safeParse(payload);
  return parsed.success ? parsed.data.sourceEventId : null;
}
