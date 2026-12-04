import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { hasPermission } from "@/lib/permissions";

export function canGrantTrainerClient(context: GymAuthorizationContext): boolean {
  return context.userActive && (context.accountMemberRole === "OWNER" || context.accountMemberRole === "ADMIN");
}

export function canRevokeTrainerClient(
  context: GymAuthorizationContext,
  assignment: { trainerId: string },
): boolean {
  if (!context.userActive) return false;
  if (context.accountMemberRole === "OWNER" || context.accountMemberRole === "ADMIN") return true;
  return context.userId === assignment.trainerId && hasPermission(context, "canPrescribeWorkouts");
}
