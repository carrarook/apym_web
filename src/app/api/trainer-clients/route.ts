import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { parseJsonBody } from "@/lib/security/parse-json-body";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { canGrantTrainerClient } from "@/lib/security/trainer-client-management";
import { ApymDelegationSyncError } from "@/lib/apym/workout-delegation-sync";
import { grantTrainerClient } from "@/domains/trainers/handlers/trainer-client-delegations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const grantSchema = z.object({
  trainerId: z.string().min(1).max(128),
  memberId: z.string().min(1).max(128),
  startDate: z.iso.datetime({ offset: true }),
  endDate: z.iso.datetime({ offset: true }),
}).strict();

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !canGrantTrainerClient(context)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{1,255}$/.test(idempotencyKey)) return NextResponse.json({ error: "invalid_idempotency_key" }, { status: 400 });
  const parsed = await parseJsonBody(request, grantSchema);
  if (!parsed.ok) return parsed.response;
  const startDate = new Date(parsed.data.startDate);
  const endDate = new Date(parsed.data.endDate);
  if (endDate <= startDate || endDate <= new Date()) return NextResponse.json({ error: "invalid_delegation_window" }, { status: 422 });

  try {
    const assignment = await runWithGymAuthorizationContext(context, () => grantTrainerClient({
      context,
      actorUserId: session.user.id,
      trainerId: parsed.data.trainerId,
      memberId: parsed.data.memberId,
      startDate,
      endDate,
      idempotencyKey,
    }));
    if (!assignment) return NextResponse.json({ error: "gym_not_found" }, { status: 404 });
    return NextResponse.json({ assignment }, { status: 201 });
  } catch (error) {
    const code = error instanceof ApymDelegationSyncError ? error.code : error instanceof Error ? error.message : "trainer_client_unavailable";
    const status = code.includes("not_found") ? 404 : code.includes("conflict") || code.includes("required") ? 409 : code.startsWith("invalid_") ? 422 : 503;
    return NextResponse.json({ error: /^[a-z0-9_]{1,100}$/.test(code) ? code : "trainer_client_unavailable" }, { status });
  }
}
