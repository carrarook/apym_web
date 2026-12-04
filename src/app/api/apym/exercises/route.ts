import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { hasPermission } from "@/lib/permissions";
import { successResponse } from "@/lib/api-response";
import { ApymWorkoutPrescriptionError, readApymExerciseCatalog } from "@/domains/apym/handlers/apym-workout-prescriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const search = request.nextUrl.searchParams.get("search")?.trim() ?? "";
  const rawLimit = request.nextUrl.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  if (search.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return NextResponse.json({ error: "invalid_catalog_query" }, { status: 400 });
  }
  try {
    return await runWithGymAuthorizationContext(context, async () =>
      successResponse(await readApymExerciseCatalog({ context, actorUserId: session.user.id, search, limit })),
    );
  } catch (error) {
    if (error instanceof ApymWorkoutPrescriptionError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    return NextResponse.json({ error: "apym_catalog_unavailable" }, { status: 503 });
  }
}
