import { NextRequest } from "next/server";
import { withRateLimit } from "@/lib/middleware/rate-limit";
import { listRenewalsDashboardHandler } from "@/domains/memberships/handlers/list-renewals-dashboard";
import { auth } from "@/lib/auth";
import { ApiErrors } from "@/lib/api-handler";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { PermissionError } from "@/lib/permissions";

export async function GET(request: NextRequest) {
  const rl = withRateLimit(request, "lenient");
  if (rl) return rl;
  try {
    const session = await auth();
    if (!session?.user?.id) return ApiErrors.unauthorized();
    const authorization = await requireGymPermissionForRequest(session, request, "canViewRenewals");
    return runWithGymAuthorizationContext(authorization, () => listRenewalsDashboardHandler(request));
  } catch (error) {
    if (error instanceof PermissionError) return ApiErrors.permissionDenied("canViewRenewals");
    throw error;
  }
}
