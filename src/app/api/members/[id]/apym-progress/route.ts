import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { getMemberApymProgress, MemberProgressError } from "@/domains/apym/handlers/member-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

function validInstant(value: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
}

export async function GET(request: NextRequest, route: RouteContext) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !context.userActive || context.gymStaffRole !== "TRAINER"
    || !hasPermission(context, "canPrescribeWorkouts")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const fromInput = request.nextUrl.searchParams.get("from");
  const toInput = request.nextUrl.searchParams.get("to");
  const from = validInstant(fromInput);
  const to = validInstant(toInput);
  if ((fromInput && !from) || (toInput && !to) || (from && to && from > to)) {
    return NextResponse.json({ error: "invalid_date_range" }, { status: 400 });
  }
  const { id: memberId } = await route.params;
  try {
    const progress = await runWithGymAuthorizationContext(context, () =>
      getMemberApymProgress({ context, memberId, from, to }),
    );
    return NextResponse.json({
      loads: progress.loads.map(({ exerciseId, exerciseName, loadKg, repetitions, performedAt }) => ({
        exerciseId,
        ...(exerciseName ? { exerciseName } : {}),
        loadKg,
        repetitions,
        performedAt,
      })),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
      && /^[a-z0-9_]{1,100}$/.test(error.code) ? error.code : "apym_progress_unavailable";
    const status = error instanceof MemberProgressError
      ? error.status
      : error && typeof error === "object" && "status" in error && error.status === 403 ? 403 : 503;
    return NextResponse.json({ error: code }, { status });
  }
}
