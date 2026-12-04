import { NextRequest } from "next/server";
import { GET } from "@/app/api/members/[id]/route";
import { auth } from "@/lib/auth";
import { resolveGymAuthorization, runWithGymAuthorizationContext } from "@/lib/security/gym-authorization";
import { hasPermission } from "@/lib/permissions";
import { getMemberHandler } from "@/domains/members/handlers/get-member";

jest.mock("@/lib/auth", () => ({ auth: jest.fn() }));
jest.mock("@/lib/security/gym-authorization", () => ({
  resolveGymAuthorization: jest.fn(),
  requireGymPermissionForRequest: jest.fn(),
  runWithGymAuthorizationContext: jest.fn((_authorization, callback) => callback()),
}));
jest.mock("@/lib/permissions", () => ({ hasPermission: jest.fn() }));
jest.mock("@/lib/middleware/rate-limit", () => ({ withRateLimit: jest.fn(() => null) }));
jest.mock("@/domains/members/handlers/get-member", () => ({ getMemberHandler: jest.fn() }));
jest.mock("@/domains/members/adapters", () => ({ getMemberQueries: jest.fn(() => ({})) }));
jest.mock("@/lib/security/trainer-delegation", () => ({ hasActiveTrainerDelegation: jest.fn() }));
jest.mock("@/domains/members/adapters/prisma-member-queries", () => ({ getTrainerVisibleMember: jest.fn() }));

const authorization = {
  userId: "owner-1",
  accountId: "account-1",
  gymId: "gym-1",
  accountMemberRole: "OWNER",
  gymStaffRole: null,
  userActive: true,
};

describe("GET /api/members/[id] RLS context", () => {
  beforeEach(() => jest.clearAllMocks());

  it("runs the authorized admin detail query in its gym authorization context", async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: "owner-1" } });
    (resolveGymAuthorization as jest.Mock).mockResolvedValue(authorization);
    (hasPermission as jest.Mock).mockImplementation((_authorization, permission) => permission === "canViewMembers");
    (getMemberHandler as jest.Mock).mockResolvedValue(new Response(JSON.stringify({ id: "MEM-1" }), { status: 200 }));

    const request = new NextRequest("http://localhost/api/members/MEM-1");
    const response = await GET(request, { params: Promise.resolve({ id: "MEM-1" }) });

    expect(response.status).toBe(200);
    expect(runWithGymAuthorizationContext).toHaveBeenCalledWith(
      authorization,
      expect.any(Function),
    );
    expect(getMemberHandler).toHaveBeenCalled();
  });
});
