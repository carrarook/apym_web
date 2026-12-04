import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { parseJsonBody } from "@/lib/security/parse-json-body";
import { GymGatewayFeePolicySchema } from "@/lib/apym/gym-gateway-fee-policy";
import { ApymFeePolicyAdminError, updateApymFeePolicy } from "@/domains/apym/handlers/apym-fee-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ method: string }> };

async function financialContext(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const context = await resolveGymAuthorization(session.user.id, null, request);
  if (!context || !hasPermission(context, "canEditPayments")) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { context };
}

export async function PUT(request: NextRequest, route: RouteContext) {
  const authResult = await financialContext(request);
  if (authResult.response) return authResult.response;
  const { method: methodPath } = await route.params;
  const method = methodPath.toLowerCase();
  if (method !== "pix" && method !== "card") {
    return NextResponse.json({ error: "unsupported_payment_method" }, { status: 404 });
  }
  const parsed = await parseJsonBody(request, GymGatewayFeePolicySchema);
  if (!parsed.ok) return parsed.response;
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  try {
    const result = await runWithGymAuthorizationContext(authResult.context, () => updateApymFeePolicy({
        authorization: authResult.context,
        method,
        idempotencyKey,
        policy: parsed.data,
      }));
    return NextResponse.json({ ...result.result, replayed: result.replayed });
  } catch (error) {
    if (error instanceof ApymFeePolicyAdminError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    return NextResponse.json({ error: "apym_fee_policy_unavailable" }, { status: 503 });
  }
}
