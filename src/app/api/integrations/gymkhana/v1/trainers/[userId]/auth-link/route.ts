import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { linkApymTrainerIdentity, revokeApymTrainerIdentity, TrainerIdentityLinkError } from "@/domains/apym/handlers/trainer-identity-link";

export const runtime = "nodejs";

const bodySchema = z.object({ authUserId: z.string().uuid() }).strict();
type RouteContext = { params: Promise<{ userId: string }> };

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
  if (error instanceof TrainerIdentityLinkError) {
    return NextResponse.json({ error: error.code }, { status: error.status });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return NextResponse.json({ error: "trainer_identity_link_conflict" }, { status: 409 });
  }
  return NextResponse.json({ error: "trainer_identity_link_unavailable" }, { status: 503 });
}

export async function PUT(request: NextRequest, route: RouteContext) {
  const result = await authorizedContext(request);
  if (result.response) return result.response;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_trainer_identity_link" }, { status: 400 });
  const { userId } = await route.params;
  try {
    const link = await runWithGymAuthorizationContext(result.context, () => linkApymTrainerIdentity({
      context: result.context, trainerUserId: userId, authUserId: parsed.data.authUserId.toLowerCase(),
    }));
    return NextResponse.json(link, { status: link.duplicate ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest, route: RouteContext) {
  const result = await authorizedContext(request);
  if (result.response) return result.response;
  const { userId } = await route.params;
  try {
    const outcome = await runWithGymAuthorizationContext(result.context, () =>
      revokeApymTrainerIdentity({ context: result.context, trainerUserId: userId }),
    );
    return NextResponse.json(outcome);
  } catch (error) {
    return errorResponse(error);
  }
}
