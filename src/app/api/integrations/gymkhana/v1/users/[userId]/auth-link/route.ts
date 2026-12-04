import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { linkApymAdminIdentity, revokeApymAdminIdentity, AdminIdentityLinkError } from "@/domains/apym/handlers/admin-identity-link";

export const runtime = "nodejs";
const bodySchema = z.object({ authUserId: z.string().uuid() }).strict();
type RouteContext = { params: Promise<{ userId: string }> };

async function authorizedContext(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !context.userActive || (context.accountMemberRole !== "OWNER" && context.accountMemberRole !== "ADMIN")
    || !hasPermission(context, "canEditPayments")) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { context };
}

function errorResponse(error: unknown) {
  if (error instanceof AdminIdentityLinkError) return NextResponse.json({ error: error.code }, { status: error.status });
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return NextResponse.json({ error: "admin_identity_link_conflict" }, { status: 409 });
  }
  return NextResponse.json({ error: "admin_identity_link_unavailable" }, { status: 503 });
}

export async function PUT(request: NextRequest, route: RouteContext) {
  const result = await authorizedContext(request);
  if (result.response) return result.response;
  const { userId } = await route.params;
  if (userId !== result.context.userId) return NextResponse.json({ error: "admin_identity_self_link_required" }, { status: 403 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_admin_identity_link" }, { status: 400 });
  try {
    const outcome = await runWithGymAuthorizationContext(result.context, () => linkApymAdminIdentity({
      gymId: result.context.gymId, accountId: result.context.accountId, targetUserId: userId,
      actorUserId: result.context.userId, authUserId: parsed.data.authUserId.toLowerCase(),
    }));
    if (outcome.error) return NextResponse.json({ error: outcome.error }, { status: 409 });
    return NextResponse.json({
      userId: outcome.link.userId, gymId: outcome.link.gymId, tenantId: outcome.link.tenantId,
      authUserId: outcome.link.authUserId, status: outcome.link.status,
      version: outcome.link.version, duplicate: outcome.duplicate,
    }, { status: outcome.duplicate ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest, route: RouteContext) {
  const result = await authorizedContext(request);
  if (result.response) return result.response;
  const { userId } = await route.params;
  if (userId !== result.context.userId) return NextResponse.json({ error: "admin_identity_self_link_required" }, { status: 403 });
  try {
    const revoked = await runWithGymAuthorizationContext(result.context, () => revokeApymAdminIdentity({
      gymId: result.context.gymId, accountId: result.context.accountId,
      targetUserId: userId, actorUserId: result.context.userId,
    }));
    return NextResponse.json({ revoked });
  } catch (error) {
    return errorResponse(error);
  }
}
