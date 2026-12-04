import { createApiHandler } from "@/lib/api-handler";
import { listOverdueRenewalWindow } from "@/domains/collections/handlers/list-overdue-renewal-window";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";

export const GET = createApiHandler(
  async (request, { session }) => {
    const authorization = await requireGymPermissionForRequest(session, request, "canViewRenewals");
    const gymId = authorization.gymId;
    return runWithGymAuthorizationContext(authorization, () => listOverdueRenewalWindow(gymId));
  },
  { rateLimit: "moderate" },
);
