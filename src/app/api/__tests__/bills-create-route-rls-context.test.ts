import { NextRequest } from "next/server";
import { POST as postBill } from "@/app/api/bills/route";
import { auth } from "@/lib/auth";
import { requireGymPermissionForRequest, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { createBillHandler } from "@/domains/billing/handlers/create-bill";
import { PermissionError } from "@/lib/permissions";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/security/gym-authorization", () => ({
  requireGymPermissionForRequest: jest.fn(),
  runWithGymAuthorizationContext: jest.fn((_authorization, callback) => callback()),
}));
jest.mock("@/lib/middleware/rate-limit", () => ({ withRateLimit: jest.fn(() => null) }));
jest.mock("@/domains/billing/handlers/create-bill", () => ({ createBillHandler: jest.fn() }));

const authorization = {
  userId: "finance-user-1",
  accountId: "account-1",
  gymId: "gym-1",
  accountMemberRole: "OWNER",
  gymStaffRole: null,
  userActive: true,
};
const request = () => new NextRequest("http://localhost/api/bills", { method: "POST" });

beforeEach(() => {
  jest.clearAllMocks();
  (auth as jest.Mock).mockResolvedValue({ user: { id: authorization.userId } });
  (requireGymPermissionForRequest as jest.Mock).mockResolvedValue(authorization);
  (createBillHandler as jest.Mock).mockResolvedValue(new Response("created", { status: 201 }));
});

describe("POST /api/bills authorization and RLS context", () => {
  it("requires the existing finance-view permission and runs the handler in the authorized gym context", async () => {
    const response = await postBill(request());
    expect(response.status).toBe(201);
    expect(requireGymPermissionForRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), "canViewPayments");
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(authorization, expect.any(Function));
    expect(createBillHandler).toHaveBeenCalledTimes(1);
  });

  it("denies a user without finance permission before invoking the bill handler", async () => {
    (requireGymPermissionForRequest as jest.Mock).mockRejectedValue(new PermissionError("canViewPayments"));
    const response = await postBill(request());
    expect(response.status).toBe(403);
    expect(createBillHandler).not.toHaveBeenCalled();
    expect(runWithGymAuthorizationContext).not.toHaveBeenCalled();
  });
});
