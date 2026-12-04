import { PaymentMethod, type PaymentMethod as PaymentMethodType } from "@prisma/client";
import { z } from "zod";

export const GymGatewayFeePolicySchema = z.object({
  disposition: z.enum(["absorbed", "passedToCustomer"]),
  rate: z.number().finite().min(0).max(0.999999).refine((value) => Math.round(value * 1_000_000) === value * 1_000_000),
  fixedFee: z.number().finite().min(0).refine((value) => Math.round(value * 100) === value * 100),
  currencyCode: z.literal("BRL"),
}).strict();

export type GymGatewayFeePolicyInput = z.infer<typeof GymGatewayFeePolicySchema>;

export function paymentMethodFromIntegrationPath(method: string): PaymentMethodType | null {
  if (method.toLowerCase() === "pix") return PaymentMethod.PIX;
  if (method.toLowerCase() === "card") return PaymentMethod.CARD;
  return null;
}
