import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { hasPermission } from "@/lib/permissions";
import { parseJsonBody } from "@/lib/security/parse-json-body";
import { successResponse } from "@/lib/api-response";
import { workoutPrescriptionInputSchema } from "@/domains/apym/workout-prescription-schema";
import {
  ApymWorkoutPrescriptionError,
  createWorkoutPrescriptionDraft,
  listWorkoutPrescriptionDrafts,
} from "@/domains/apym/handlers/apym-workout-prescriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getContext(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts"))) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { session, context };
}

function errorResponse(error: unknown) {
  if (error instanceof ApymWorkoutPrescriptionError) {
    return NextResponse.json({ error: error.code }, { status: error.status });
  }
  return NextResponse.json({ error: "workout_prescription_unavailable" }, { status: 503 });
}

export async function GET(request: NextRequest) {
  const result = await getContext(request);
  if (result.response) return result.response;
  try {
    return await runWithGymAuthorizationContext(result.context, async () =>
      successResponse(await listWorkoutPrescriptionDrafts(result.context)),
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  const result = await getContext(request);
  if (result.response) return result.response;
  const parsed = await parseJsonBody(request, workoutPrescriptionInputSchema);
  if (!parsed.ok) return parsed.response;
  try {
    return await runWithGymAuthorizationContext(result.context, async () => {
      const prescription = await createWorkoutPrescriptionDraft({
        context: result.context,
        actorUserId: result.session.user.id,
        data: parsed.data,
      });
      return successResponse(prescription, 201);
    });
  } catch (error) {
    return errorResponse(error);
  }
}
