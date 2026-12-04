import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { ApymDelegationSyncError } from "@/lib/apym/workout-delegation-sync";
import { revokeTrainerClient } from "@/domains/trainers/handlers/trainer-client-delegations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ trainerClientId: string }> };

export async function DELETE(request: NextRequest, route: RouteContext) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const { trainerClientId } = await route.params;
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{1,255}$/.test(idempotencyKey)) return NextResponse.json({ error: "invalid_idempotency_key" }, { status: 400 });

  try {
    const result = await runWithGymAuthorizationContext(context, () => revokeTrainerClient({
      context,
      actorUserId: session.user.id,
      trainerClientId,
      idempotencyKey,
    }));
    if ("notFound" in result) return NextResponse.json({ error: "trainer_client_not_found" }, { status: 404 });
    if ("forbidden" in result) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    return NextResponse.json({ trainerClientId: result.id, revoked: "revoked" in result, alreadyRevoked: "alreadyRevoked" in result });
  } catch (error) {
    const code = error instanceof ApymDelegationSyncError ? error.code : error instanceof Error ? error.message : "trainer_client_unavailable";
    const status = code.includes("required") || code.includes("conflict") ? 409 : code.startsWith("invalid_") ? 422 : 503;
    return NextResponse.json({ error: /^[a-z0-9_]{1,100}$/.test(code) ? code : "trainer_client_unavailable" }, { status });
  }
}
