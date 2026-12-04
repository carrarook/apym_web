import { prisma } from "@/lib/prisma";
import type { GymGatewayFeePolicyInput } from "@/lib/apym/gym-gateway-fee-policy";
import type { PaymentMethod } from "@prisma/client";

export async function getActiveGymGatewayFeePolicy(gymId: string, method: PaymentMethod) {
  return prisma.gymPaymentGatewayFeePolicy.findFirst({
    where: { gymId, method, active: true },
    orderBy: { version: "desc" },
  });
}

export async function setGymGatewayFeePolicy(input: {
  gymId: string;
  accountId: string;
  userId: string;
  method: PaymentMethod;
  policy: GymGatewayFeePolicyInput;
}) {
  return prisma.$transaction(async (tx) => {
    const gym = await tx.gym.findFirst({
      where: { id: input.gymId, accountId: input.accountId },
      select: { id: true, currencyCode: true },
    });
    if (!gym || gym.currencyCode !== "BRL") return null;
    await tx.$queryRaw`SELECT "id" FROM "gymkhana"."Gym" WHERE "id" = ${input.gymId} FOR UPDATE`;
    const latest = await tx.gymPaymentGatewayFeePolicy.findFirst({
      where: { gymId: input.gymId, method: input.method },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    await tx.gymPaymentGatewayFeePolicy.updateMany({
      where: { gymId: input.gymId, method: input.method, active: true },
      data: { active: false },
    });
    return tx.gymPaymentGatewayFeePolicy.create({
      data: {
        gymId: input.gymId,
        method: input.method,
        version: (latest?.version ?? 0) + 1,
        disposition: input.policy.disposition === "absorbed" ? "ABSORBED" : "PASSED_TO_CUSTOMER",
        rate: input.policy.rate,
        fixedFee: input.policy.fixedFee,
        currencyCode: input.policy.currencyCode,
        createdById: input.userId,
      },
    });
  });
}
