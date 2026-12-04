import { AsyncLocalStorage } from "node:async_hooks";

export type TenantRlsContextKind =
  | "tenant"
  | "account_admin"
  | "oauth_client_admin"
  | "account_provisioning"
  | "identity_login"
  | "password_reset"
  | "oauth_token";

export type SystemRlsContextKind =
  | "job_execution"
  | "catalog_admin"
  | "system_audit"
  | "message_dispatch"
  | "system_error_log"
  | "outbox_dispatch";

export type DatabaseRlsContext = {
  kind: TenantRlsContextKind | SystemRlsContextKind;
  gymId?: string;
  accountId?: string;
  userId?: string;
  loginIdentifier?: string;
  tokenHash?: string;
};

type ContextStore = DatabaseRlsContext & { transactionBound?: boolean };

const contextStorage = new AsyncLocalStorage<ContextStore>();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateContext(context: DatabaseRlsContext): void {
  if (context.gymId !== undefined && !uuidPattern.test(context.gymId)) {
    throw new Error("Invalid authorized gym context");
  }
  if (context.accountId !== undefined && !uuidPattern.test(context.accountId)) {
    throw new Error("Invalid authorized account context");
  }

  const tenantBoundKinds = ["tenant", "account_admin", "oauth_client_admin"] as const;
  if (tenantBoundKinds.some((kind) => kind === context.kind)
    && (!context.gymId || !context.accountId || !context.userId?.trim())) {
    throw new Error("Incomplete authorized gym context");
  }
  if (context.kind === "identity_login" && !context.loginIdentifier?.trim()) {
    throw new Error("Missing login identity scope");
  }
  if (context.kind === "oauth_token" && !context.tokenHash?.trim()) {
    throw new Error("Missing OAuth token lookup scope");
  }
}

export function getDatabaseRlsContext(): Readonly<ContextStore> | undefined {
  return contextStorage.getStore();
}

export function runWithTenantDatabaseContext<T>(
  context: DatabaseRlsContext,
  callback: () => T,
): T {
  validateContext(context);
  return contextStorage.run(context, callback);
}

export function runWithSystemDatabaseContext<T>(
  kind: SystemRlsContextKind,
  callback: () => T,
): T {
  return contextStorage.run({ kind }, callback);
}

export function runWithBoundDatabaseTransaction<T>(callback: () => T): T {
  const current = contextStorage.getStore();
  if (!current) throw new Error("Database transaction requires an authorized RLS context");
  return contextStorage.run({ ...current, transactionBound: true }, callback);
}

export function databaseRlsSettings(context: DatabaseRlsContext): Array<[string, string]> {
  validateContext(context);
  return [
    ["apym.gym_id", context.gymId ?? ""],
    ["apym.account_id", context.accountId ?? ""],
    ["apym.user_id", context.userId ?? ""],
    ["apym.context_kind", context.kind],
    ["apym.login_identifier", context.loginIdentifier ?? ""],
    ["apym.context_token_hash", context.tokenHash ?? ""],
  ];
}
