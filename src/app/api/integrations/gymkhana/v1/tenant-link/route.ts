import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { linkApymTenant, revokeApymTenantLink } from "@/domains/apym/handlers/tenant-link";

export const runtime = "nodejs";

const bodySchema = z.object({ tenantId: z.string().uuid() }).strict();

async function ownerContext(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !["OWNER", "ADMIN"].includes(context.accountMemberRole ?? "")) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { context };
}

export async function PUT(request: NextRequest) {
  const authResult = await ownerContext(request);
  if (authResult.response) return authResult.response;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_tenant_link" }, { status: 400 });
  const { context } = authResult;
  const tenantId = parsed.data.tenantId.toLowerCase();

  try {
    const result = await runWithGymAuthorizationContext(context, () => linkApymTenant({
        gymId: context.gymId,
        accountId: context.accountId,
        userId: context.userId,
        tenantId,
      }));
    if (result.conflict) return NextResponse.json({ error: "tenant_gym_link_conflict" }, { status: 409 });
    return NextResponse.json({ gymId: result.link.gymId, tenantId: result.link.tenantId, status: result.link.status });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "tenant_gym_link_conflict" }, { status: 409 });
    }
    return NextResponse.json({ error: "tenant_link_unavailable" }, { status: 503 });
  }
}

export async function DELETE(request: NextRequest) {
  const authResult = await ownerContext(request);
  if (authResult.response) return authResult.response;
  const { context } = authResult;
  try {
    const revoked = await runWithGymAuthorizationContext(context, () =>
      revokeApymTenantLink({ gymId: context.gymId, userId: context.userId }),
    );
    return NextResponse.json({ revoked });
  } catch {
    return NextResponse.json({ error: "tenant_link_unavailable" }, { status: 503 });
  }
}
