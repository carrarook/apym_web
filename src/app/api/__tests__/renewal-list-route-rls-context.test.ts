import { NextRequest, NextResponse } from "next/server";
import { GET as getOverdue } from "@/app/api/overdue/list/route";
import { GET as getRenewals } from "@/app/api/renewals/route";
import { auth } from "@/lib/auth";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { listOverdueRenewalWindow } from "@/domains/collections/handlers/list-overdue-renewal-window";
import { listRenewalsDashboardHandler } from "@/domains/memberships/handlers/list-renewals-dashboard";
import { PermissionError } from "@/lib/permissions";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/security/gym-authorization", () => ({
  requireGymPermissionForRequest: jest.fn(),
  runWithGymAuthorizationContext: jest.fn((_authorization, callback) => callback()),
}));
jest.mock("@/lib/middleware/rate-limit", () => ({ withRateLimit: jest.fn(() => null) }));
jest.mock("@/domains/collections/handlers/list-overdue-renewal-window", () => ({ listOverdueRenewalWindow: jest.fn() }));
jest.mock("@/domains/memberships/handlers/list-renewals-dashboard", () => ({ listRenewalsDashboardHandler: jest.fn() }));
jest.mock("@/lib/api-handler", () => ({
  createApiHandler: (handler: (request: NextRequest, context: { session: unknown }) => Promise<Response>) => async (request: NextRequest) => {
    try { return await handler(request, { session: { user: { id: "owner-1" } } }); }
    catch (error) { return error instanceof Error ? new Response("denied", { status: 403 }) : new Response("error", { status: 500 }); }
  },
  ApiErrors: {
    unauthorized: () => new Response("unauthorized", { status: 401 }),
    permissionDenied: () => new Response("denied", { status: 403 }),
  },
}));

const authorization = {
  userId: "owner-1", accountId: "account-1", gymId: "gym-1",
  accountMemberRole: "OWNER", gymStaffRole: null, userActive: true,
};
const request = () => new NextRequest("http://localhost/api/renewals");

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: "owner-1" } });
  (requireGymPermissionForRequest as jest.Mock).mockResolvedValue(authorization);
  (listOverdueRenewalWindow as jest.Mock).mockResolvedValue(NextResponse.json({ totalOverdue: 0 }));
  (listRenewalsDashboardHandler as jest.Mock).mockResolvedValue(NextResponse.json({ today: [] }));
});

describe("renewal list routes", () => {
  it("runs overdue reads under canViewRenewals authorization", async () => {
    const response = await getOverdue(request());
    expect(response.status).toBe(200);
    expect(requireGymPermissionForRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), "canViewRenewals");
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(authorization, expect.any(Function));
  });

  it("denies overdue reads without renewal permission", async () => {
    (requireGymPermissionForRequest as jest.Mock).mockRejectedValue(new PermissionError("canViewRenewals"));
    expect((await getOverdue(request())).status).toBe(403);
    expect(listOverdueRenewalWindow).not.toHaveBeenCalled();
  });

  it("runs renewal reads under canViewRenewals authorization", async () => {
    const response = await getRenewals(request());
    expect(response.status).toBe(200);
    expect(requireGymPermissionForRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), "canViewRenewals");
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(authorization, expect.any(Function));
  });

  it("denies renewal reads without renewal permission", async () => {
    (requireGymPermissionForRequest as jest.Mock).mockRejectedValue(new PermissionError("canViewRenewals"));
    expect((await getRenewals(request())).status).toBe(403);
    expect(listRenewalsDashboardHandler).not.toHaveBeenCalled();
  });
});
