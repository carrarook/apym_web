import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { hasPermission } from "@/lib/permissions";
import { successResponse } from "@/lib/api-response";
import { ApymWorkoutPrescriptionError, publishWorkoutPrescription } from "@/domains/apym/handlers/apym-workout-prescriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ prescriptionId: string }> };

export async function POST(request: NextRequest, route: RouteContext) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const { prescriptionId } = await route.params;
  try {
    return await runWithGymAuthorizationContext(context, async () =>
      successResponse(await publishWorkoutPrescription({ context, actorUserId: session.user.id, prescriptionId })),
    );
  } catch (error) {
    if (error instanceof ApymWorkoutPrescriptionError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    return NextResponse.json({ error: "workout_prescription_unavailable" }, { status: 503 });
  }
}
