import { NextRequest } from "next/server";
import { GET as getPlans } from "@/app/api/plans/route";
import { GET as getBills } from "@/app/api/bills/route";
import { auth } from "@/lib/auth";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { listPlansHandler } from "@/domains/memberships/handlers/list-plans";
import { listBillsHandler } from "@/domains/billing/handlers/list-bills";
import { PermissionError } from "@/lib/permissions";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/security/gym-authorization", () => ({
  requireGymPermissionForRequest: jest.fn(),
  runWithGymAuthorizationContext: jest.fn((_authorization, callback) => callback()),
}));
jest.mock("@/lib/middleware/rate-limit", () => ({ withRateLimit: jest.fn(() => null) }));
jest.mock("@/domains/memberships/handlers/list-plans", () => ({ listPlansHandler: jest.fn() }));
jest.mock("@/domains/memberships/adapters", () => ({ getPlanQueries: jest.fn(() => ({})) }));
jest.mock("@/domains/billing/handlers/list-bills", () => ({ listBillsHandler: jest.fn() }));
jest.mock("@/domains/billing/handlers/create-bill", () => ({ createBillHandler: jest.fn() }));
jest.mock("@/lib/api-handler", () => ({
  ApiErrors: {
    unauthorized: () => new Response("unauthorized", { status: 401 }),
    forbidden: () => new Response("forbidden", { status: 403 }),
    permissionDenied: (permission: string) => new Response(permission, { status: 403 }),
    internal: () => new Response("internal", { status: 500 }),
  },
}));
jest.mock("@/lib/logger", () => ({ createLogger: () => ({ error: jest.fn() }) }));

const authorization = {
  userId: "owner-1",
  accountId: "account-1",
  gymId: "gym-1",
  accountMemberRole: "OWNER",
  gymStaffRole: null,
  userActive: true,
};
const request = () => new NextRequest("http://localhost/api/list");

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: "owner-1" } });
  (requireGymPermissionForRequest as jest.Mock).mockResolvedValue(authorization);
  (listPlansHandler as jest.Mock).mockResolvedValue(new Response("[]", { status: 200 }));
  (listBillsHandler as jest.Mock).mockResolvedValue(new Response("[]", { status: 200 }));
});

describe("finance list route authorization context", () => {
  it("allows member registrars to load plans in the authorized gym context", async () => {
    const response = await getPlans(request());
    expect(response.status).toBe(200);
    expect(requireGymPermissionForRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), "canRegisterMembers");
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(authorization, expect.any(Function));
  });

  it("denies plan reads without member registration permission", async () => {
    (requireGymPermissionForRequest as jest.Mock).mockRejectedValue(new PermissionError("canRegisterMembers"));
    const response = await getPlans(request());
    expect(response.status).toBe(403);
    expect(listPlansHandler).not.toHaveBeenCalled();
  });

  it("allows finance viewers to load bills in the authorized gym context", async () => {
    const response = await getBills(request());
    expect(response.status).toBe(200);
    expect(requireGymPermissionForRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), "canViewPayments");
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(authorization, expect.any(Function));
  });

  it("denies bill reads without finance permission", async () => {
    (requireGymPermissionForRequest as jest.Mock).mockRejectedValue(new PermissionError("canViewPayments"));
    const response = await getBills(request());
    expect(response.status).toBe(403);
    expect(listBillsHandler).not.toHaveBeenCalled();
  });
});
