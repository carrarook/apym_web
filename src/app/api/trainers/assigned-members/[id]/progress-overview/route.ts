import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { getTrainerProgressOverview, TrainerProgressOverviewError } from "@/domains/trainers/handlers/trainer-progress-overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, route: RouteContext) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !context.userActive || context.gymStaffRole !== "TRAINER"
    || !hasPermission(context, "canViewAssignedMembers")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const { id: memberId } = await route.params;
  try {
    const overview = await runWithGymAuthorizationContext(context, () =>
      getTrainerProgressOverview({ context, memberId }),
    );
    return NextResponse.json(overview, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof TrainerProgressOverviewError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    return NextResponse.json({ error: "trainer_progress_unavailable" }, { status: 503 });
  }
}
