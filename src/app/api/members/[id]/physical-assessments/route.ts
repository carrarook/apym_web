import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { normalizePhysicalAssessment } from "@/lib/apym/physical-assessment-contract";
import { listPhysicalAssessments, PhysicalAssessmentError, recordPhysicalAssessment } from "@/domains/apym/handlers/physical-assessment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

async function authorize(request: NextRequest, mode: "read" | "record") {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  const allowed = context && (mode === "read"
    ? hasPermission(context, "canEditMembers") || hasPermission(context, "canViewAssignedMembers")
    : hasPermission(context, "canEditMembers") || hasPermission(context, "canPrescribeWorkouts"));
  if (!context || !allowed) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { session, context };
}

function failure(error: unknown) {
  if (error instanceof PhysicalAssessmentError) return NextResponse.json({ error: error.code }, { status: error.status });
  console.error("Physical assessment request failed", {
    name: error instanceof Error ? error.name : typeof error,
    code: error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined,
  });
  return NextResponse.json({ error: "physical_assessment_unavailable" }, { status: 503 });
}

export async function GET(request: NextRequest, route: RouteContext) {
  const result = await authorize(request, "read");
  if (result.response) return result.response;
  const { id: memberId } = await route.params;
  try {
    return await runWithGymAuthorizationContext(result.context, async () => {
      const items = await listPhysicalAssessments({ context: result.context, memberId });
      const canRecord = hasPermission(result.context, "canPrescribeWorkouts") && result.context.gymStaffRole === "TRAINER";
      return NextResponse.json({
        items: items.map((item) => ({
          id: item.id,
          version: item.version,
          assessedAt: item.assessedAt,
          notes: item.notes,
          Trainer: { name: item.Trainer.name },
          Measurements: item.Measurements.map(({ metric, value, unit }) => ({ metric, value, unit })),
        })),
        canRecord,
      }, { headers: { "Cache-Control": "private, no-store" } });
    });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest, route: RouteContext) {
  const result = await authorize(request, "record");
  if (result.response) return result.response;
  if (!hasPermission(result.context, "canPrescribeWorkouts") || result.context.gymStaffRole !== "TRAINER") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: "invalid_assessment_shape" }, { status: 400 }); }
  let assessment;
  try { assessment = normalizePhysicalAssessment(raw); } catch (error) {
    const code = error instanceof Error ? error.message : "invalid_assessment_shape";
    return NextResponse.json({ error: code }, { status: 400 });
  }
  if (idempotencyKey.toLowerCase() !== assessment.sourceEventId) return NextResponse.json({ error: "idempotency_key_mismatch" }, { status: 400 });
  const { id: memberId } = await route.params;
  try {
    return await runWithGymAuthorizationContext(result.context, async () => {
      const response = await recordPhysicalAssessment({
        context: result.context,
        memberId,
        actorUserId: result.session.user.id,
        assessment,
      });
      return NextResponse.json({
        assessment: {
          id: response.assessment.id,
          version: response.assessment.version,
          assessedAt: response.assessment.assessedAt,
          notes: response.assessment.notes,
          Trainer: { name: response.assessment.Trainer.name },
          Measurements: response.assessment.Measurements.map(({ metric, value, unit }) => ({ metric, value, unit })),
        },
        duplicate: response.duplicate,
      }, { status: response.duplicate ? 200 : 201 });
    });
  } catch (error) {
    return failure(error);
  }
}
