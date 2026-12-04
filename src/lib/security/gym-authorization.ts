import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  readRequestedAccountIdFromRequest,
  resolveAccountIdForUser,
} from "@/lib/account-scope";
import {
  readRequestedGymIdFromRequest,
  resolveGymIdForUser,
} from "@/lib/gym-scope";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import type { Session } from "next-auth";
import type { Permission } from "@/lib/permissions";
import { requirePermission } from "@/lib/permissions";
import { hasPermission } from "@/lib/permissions";
import { runWithTenantDatabaseContext } from "@/lib/tenant-db-context";
import type { DatabaseRlsContext } from "@/lib/tenant-db-context";

export function databaseContextForAuthorization(
  context: GymAuthorizationContext,
): DatabaseRlsContext {
  return {
    kind: context.accountMemberRole === "OWNER" || context.accountMemberRole === "ADMIN"
      ? "account_admin"
      : "tenant",
    userId: context.userId,
    accountId: context.accountId,
    gymId: context.gymId,
  };
}

export function runWithGymAuthorizationContext<T>(
  authorization: GymAuthorizationContext,
  callback: () => Promise<T>,
): Promise<T> {
  return runWithTenantDatabaseContext(databaseContextForAuthorization(authorization), callback);
}

/** Runs tenant database work only after the existing server-side authorization succeeds. */
export async function withAuthorizedGymRequest<T>(
  userId: string,
  request: NextRequest,
  callback: (authorization: GymAuthorizationContext) => Promise<T>,
): Promise<T | null> {
  const authorization = await resolveGymAuthorization(userId, null, request);
  if (!authorization) return null;
  return runWithGymAuthorizationContext(authorization, () => callback(authorization));
}

export async function requireGymPermissionForRequest(
  session: Session,
  request: NextRequest,
  permission: Permission,
): Promise<GymAuthorizationContext> {
  if (!session.user?.id) throw new Error("Authenticated user required");
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context) {
    requirePermission(null, permission);
    throw new Error("Unreachable authorization state");
  }
  requirePermission(context, permission);
  return context;
}

export async function gymRequestHasPermission(
  session: Session,
  request: NextRequest,
  permission: Permission,
): Promise<boolean> {
  if (!session.user?.id) return false;
  const context = await resolveGymAuthorization(session.user.id, null, request);
  return hasPermission(context, permission);
}

export async function resolveGymAuthorization(
  userId: string,
  requestedGymId: string | null,
  request?: NextRequest,
): Promise<GymAuthorizationContext | null> {
  // Bootstrap queries are restricted to the verified user's own account memberships.
  // Client-provided account/gym values remain selectors and are checked against these rows.
  return runWithTenantDatabaseContext({
    kind: "identity_login",
    userId,
    loginIdentifier: userId,
  }, async () => {
  const requestedAccountId = request ? readRequestedAccountIdFromRequest(request) : null;
  const accountId = await resolveAccountIdForUser(userId, requestedAccountId);
  if (!accountId || (requestedAccountId && requestedAccountId !== accountId)) return null;

  const requestedGym = requestedGymId ?? (request ? readRequestedGymIdFromRequest(request) : null);
  const gymId = requestedGym ?? await resolveGymIdForUser(userId, null, request);
  if (!gymId) return null;

  const gym = await prisma.gym.findUnique({
    where: { id: gymId },
    select: { id: true, accountId: true },
  });
  if (!gym || gym.accountId !== accountId) return null;

  const [user, membership] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true },
    }),
    prisma.accountMembership.findUnique({
      where: { userId_accountId: { userId, accountId } },
      select: { role: true, isActive: true },
    }),
  ]);
  if (!user?.isActive || !membership?.isActive) return null;

  let gymStaffRole: GymAuthorizationContext["gymStaffRole"] = null;
  if (membership.role === "STAFF") {
    const assignment = await runWithTenantDatabaseContext({
      kind: "tenant", userId, accountId, gymId,
    }, () => prisma.gymStaffAssignment.findFirst({
        where: { userId, gymId, accountId, isActive: true },
        select: { role: true },
      }));
    if (!assignment) return null;
    gymStaffRole = assignment.role;
  }

  return {
    userId,
    accountId,
    gymId,
    accountMemberRole: membership.role,
    gymStaffRole,
    userActive: user.isActive,
  };
  });
}
