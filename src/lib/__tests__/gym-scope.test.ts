import { prisma, withRlsContextTransaction } from "@/lib/prisma";
import { ensureUserLinkedToDemoAccount, memberBelongsToGym, userCanAccessGym } from "@/lib/gym-scope";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    member: {
      findFirst: jest.fn(),
    },
    gym: { findFirst: jest.fn() },
    accountMembership: { findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
  },
  withRlsContextTransaction: jest.fn(),
}));

const createDemoMembership = jest.fn();
(withRlsContextTransaction as jest.Mock).mockImplementation(async (_context, callback) =>
  callback({ accountMembership: { createMany: createDemoMembership } }));

describe("memberBelongsToGym", () => {
  it("returns true when member exists in gym", async () => {
    (prisma.member.findFirst as jest.Mock).mockResolvedValue({ id: "m1" });
    const gymId = "00000000-0000-4000-8000-000000000001";
    await expect(memberBelongsToGym("m1", gymId)).resolves.toBe(true);
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { id: "m1", gymId },
      select: { id: true },
    });
  });

  it("returns false when member is in another gym", async () => {
    (prisma.member.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(
      memberBelongsToGym("m1", "00000000-0000-4000-8000-000000000002"),
    ).resolves.toBe(false);
  });
});

describe("userCanAccessGym", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ALLOW_DEMO_ACCOUNT_AUTO_LINK;
  });

  it("denies a matching legacy User.accountId without an active membership", async () => {
    (prisma.gym.findFirst as jest.Mock).mockResolvedValue({ accountId: "account-1" });
    (prisma.accountMembership.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ accountId: "account-1" });

    await expect(
      userCanAccessGym("user-1", "00000000-0000-4000-8000-000000000001"),
    ).resolves.toBe(false);
  });
});


describe("ensureUserLinkedToDemoAccount", () => {
  beforeEach(() => jest.clearAllMocks());

  it("creates demo membership inside the scoped provisioning transaction", async () => {
    await ensureUserLinkedToDemoAccount("user-1");

    expect(withRlsContextTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "account_provisioning",
        accountId: expect.any(String),
        gymId: expect.any(String),
        userId: "user-1",
      }),
      expect.any(Function),
    );
    expect(createDemoMembership).toHaveBeenCalledWith({
      data: [{ userId: "user-1", accountId: "a0000000-0000-4000-8000-000000000001", role: "ADMIN" }],
      skipDuplicates: true,
    });
  });
});
