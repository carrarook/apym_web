import { listGymsForUser } from "@/lib/gym-scope";
import { prisma } from "@/lib/prisma";
import { getDatabaseRlsContext } from "@/lib/tenant-db-context";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    accountMembership: { findMany: jest.fn() },
    gym: { findMany: jest.fn() },
  },
  withRlsContextTransaction: jest.fn(),
}));

const db = prisma as unknown as {
  accountMembership: { findMany: jest.Mock };
  gym: { findMany: jest.Mock };
};

describe("listGymsForUser RLS context", () => {
  beforeEach(() => jest.clearAllMocks());

  it("loads the caller's memberships and gyms under identity_login context", async () => {
    let membershipContext: ReturnType<typeof getDatabaseRlsContext>;
    let gymContext: ReturnType<typeof getDatabaseRlsContext>;
    db.accountMembership.findMany.mockImplementation(async () => {
      membershipContext = getDatabaseRlsContext();
      return [{ isActive: true, role: "OWNER", Account: { id: "account-1", name: "Synthetic" } }];
    });
    db.gym.findMany.mockImplementation(async () => {
      gymContext = getDatabaseRlsContext();
      return [{ id: "gym-1", name: "Synthetic Gym", address: null }];
    });

    await expect(listGymsForUser("owner-1")).resolves.toEqual([
      { id: "gym-1", name: "Synthetic Gym", address: null },
    ]);

    expect(membershipContext).toMatchObject({
      kind: "identity_login",
      userId: "owner-1",
      loginIdentifier: "owner-1",
    });
    expect(gymContext).toMatchObject({
      kind: "identity_login",
      userId: "owner-1",
      loginIdentifier: "owner-1",
    });
  });
});
