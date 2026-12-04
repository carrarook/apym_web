import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { hasPermission } from "@/lib/permissions";
import { linkApymMemberIdentity, revokeApymMemberIdentity, MemberIdentityLinkError } from "@/domains/apym/handlers/member-identity-link";

export const runtime = "nodejs";
const bodySchema = z.object({ authUserId: z.string().uuid() }).strict();
type RouteContext = { params: Promise<{ memberId: string }> };

async function authorizedContext(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !context.userActive || (context.accountMemberRole !== "OWNER" && context.accountMemberRole !== "ADMIN")
    || !hasPermission(context, "canEditMembers")) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { context };
}

function errorResponse(error: unknown) {
  if (error instanceof MemberIdentityLinkError) return NextResponse.json({ error: error.code }, { status: error.status });
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return NextResponse.json({ error: "member_identity_link_conflict" }, { status: 409 });
  }
  return NextResponse.json({ error: "member_identity_link_unavailable" }, { status: 503 });
}

export async function PUT(request: NextRequest, route: RouteContext) {
  const authResult = await authorizedContext(request);
  if (authResult.response) return authResult.response;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_auth_identity_link" }, { status: 400 });
  const { memberId } = await route.params;
  try {
    const result = await runWithGymAuthorizationContext(authResult.context, () => linkApymMemberIdentity({
      gymId: authResult.context.gymId, userId: authResult.context.userId, memberId,
      authUserId: parsed.data.authUserId.toLowerCase(),
    }));
    return NextResponse.json({
      memberId: result.link.memberId, authUserId: result.link.authUserId,
      status: result.link.status, version: result.link.version, duplicate: result.duplicate,
    }, { status: result.duplicate ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest, route: RouteContext) {
  const authResult = await authorizedContext(request);
  if (authResult.response) return authResult.response;
  const { memberId } = await route.params;
  try {
    const result = await runWithGymAuthorizationContext(authResult.context, () =>
      revokeApymMemberIdentity({ gymId: authResult.context.gymId, userId: authResult.context.userId, memberId }),
    );
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
