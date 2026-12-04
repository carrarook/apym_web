jest.mock("@/lib/apym/gymkhana-s2s-client", () => ({}));

import type { PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { listWorkoutPrescriptionOptions } from "../apym-workout-prescriptions";

const context: GymAuthorizationContext = {
  userId: "manager-1",
  accountId: "account-1",
  gymId: "gym-1",
  accountMemberRole: "OWNER",
  gymStaffRole: null,
  userActive: true,
};

describe("workout prescription options", () => {
  it("lists active gym-assigned trainers without requiring the legacy global trainer flag", async () => {
    const staff = [{ userId: "trainer-1" }];
    const activeUser = { id: "trainer-1", name: "Synthetic Trainer", isActive: true, isTrainer: false };
    const database = {
      member: { findMany: jest.fn().mockResolvedValue([{ id: "member-1", name: "Synthetic Member" }]) },
      gymStaffAssignment: { findMany: jest.fn().mockResolvedValue(staff) },
      user: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) => {
          const users = [activeUser].filter((user) => user.isActive === where.isActive);
          const matching = "isTrainer" in where ? users.filter((user) => user.isTrainer === where.isTrainer) : users;
          return Promise.resolve(matching.map(({ id, name }) => ({ id, name })));
        }),
      },
    } as unknown as PrismaClient;

    const result = await listWorkoutPrescriptionOptions(context, database);

    expect(result.trainers).toEqual([{ id: "trainer-1", name: "Synthetic Trainer" }]);
    expect(database.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["trainer-1"] }, isActive: true },
    }));
  });
});
