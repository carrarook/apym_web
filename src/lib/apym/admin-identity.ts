export class ApymAdminIdentityAuthorizationError extends Error {
  constructor() {
    super("An active administrative Supabase identity mapping is required.");
    this.name = "ApymAdminIdentityAuthorizationError";
  }
}

export type ApymAdminIdentityLinkSnapshot = {
  gymId: string;
  tenantId: string;
  userId: string;
  authUserId: string;
  status: "ACTIVE" | "REVOKED";
  revokedAt: Date | null;
};

export function resolveApymAdminIdentity(input: {
  hasFinancialPermission?: boolean;
  gymId: string;
  tenantId: string;
  authenticatedUserId: string;
  link: ApymAdminIdentityLinkSnapshot | null;
}): string {
  if (input.hasFinancialPermission === false) throw new ApymAdminIdentityAuthorizationError();
  const link = input.link;
  if (
    !link ||
    link.status !== "ACTIVE" ||
    link.revokedAt !== null ||
    link.gymId.toLowerCase() !== input.gymId.toLowerCase() ||
    link.tenantId.toLowerCase() !== input.tenantId.toLowerCase() ||
    link.userId !== input.authenticatedUserId
  ) {
    throw new ApymAdminIdentityAuthorizationError();
  }
  return link.authUserId.toLowerCase();
}

export function createGymkhanaFeePolicyIdentityClaims(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  workload: string;
}) {
  return {
    sub: input.authUserId.toLowerCase(),
    "act.sub": input.gymkhanaUserId,
    apym_tenant_id: input.tenantId.toLowerCase(),
    gymkhana_gym_id: input.gymId.toLowerCase(),
    workload: input.workload,
    scope: "payment-fees:write",
  } as const;
}
