import { NextRequest } from "next/server";
import { withRateLimit } from "@/lib/middleware/rate-limit";
import { createBillHandler } from "@/domains/billing/handlers/create-bill";
import { listBillsHandler } from "@/domains/billing/handlers/list-bills";
import { auth } from "@/lib/auth";
import { ApiErrors } from "@/lib/api-handler";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { PermissionError } from "@/lib/permissions";

export async function POST(request: NextRequest) {
  const rl = withRateLimit(request, "strict");
  if (rl) return rl;
  try {
    const session = await auth();
    if (!session?.user?.id) return ApiErrors.unauthorized();
    const authorization = await requireGymPermissionForRequest(session, request, "canViewPayments");
    return runWithGymAuthorizationContext(authorization, () => createBillHandler(request));
  } catch (error) {
    if (error instanceof PermissionError) return ApiErrors.permissionDenied("canViewPayments");
    throw error;
  }
}

export async function GET(request: NextRequest) {
  const rl = withRateLimit(request, "lenient");
  if (rl) return rl;
  const session = await auth();
  if (!session?.user?.id) return ApiErrors.unauthorized();
  try {
    const authorization = await requireGymPermissionForRequest(session, request, "canViewPayments");
    return runWithGymAuthorizationContext(authorization, () => listBillsHandler(request));
  } catch (error) {
    if (error instanceof PermissionError) return ApiErrors.permissionDenied("canViewPayments");
    throw error;
  }
}
