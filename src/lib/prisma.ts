import { Prisma, PrismaClient } from "@prisma/client";
import { getRuntimeDatabaseUrl } from "@/lib/prisma-env";
import {
  DatabaseRlsContext,
  databaseRlsSettings,
  getDatabaseRlsContext,
  runWithBoundDatabaseTransaction,
  runWithSystemDatabaseContext,
  runWithTenantDatabaseContext,
  SystemRlsContextKind,
} from "@/lib/tenant-db-context";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const runtimeUrl = getRuntimeDatabaseUrl();

const basePrisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    ...(runtimeUrl && {
      datasources: { db: { url: runtimeUrl } },
    }),
  });

function buildRlsSettingsQuery(
  client: Pick<PrismaClient, "$queryRaw">,
  context: DatabaseRlsContext,
) {
  const settings = databaseRlsSettings(context);
  const values = Object.fromEntries(settings);
  return client.$queryRaw`
    SELECT
      set_config('apym.gym_id', ${values["apym.gym_id"]}, true),
      set_config('apym.account_id', ${values["apym.account_id"]}, true),
      set_config('apym.user_id', ${values["apym.user_id"]}, true),
      set_config('apym.context_kind', ${values["apym.context_kind"]}, true),
      set_config('apym.login_identifier', ${values["apym.login_identifier"]}, true),
      set_config('apym.context_token_hash', ${values["apym.context_token_hash"]}, true)
  `;
}

async function executeWithRlsContext<T>(
  args: unknown,
  query: (args: unknown) => Prisma.PrismaPromise<T>,
): Promise<T> {
  const context = getDatabaseRlsContext();
  if (!context || context.transactionBound) return query(args);
  const [, result] = await basePrisma.$transaction([
    buildRlsSettingsQuery(basePrisma, context),
    query(args),
  ]);
  return result;
}

const extendedPrisma = basePrisma.$extends({
  name: "gymkhana-transaction-local-rls-context",
  query: {
    async $allOperations({ args, query }) {
      return executeWithRlsContext(args, query);
    },
    $queryRaw({ args, query }) { return executeWithRlsContext(args, query); },
    $executeRaw({ args, query }) { return executeWithRlsContext(args, query); },
    $queryRawUnsafe({ args, query }) { return executeWithRlsContext(args, query); },
    $executeRawUnsafe({ args, query }) { return executeWithRlsContext(args, query); },
  },
});

// Prisma's query extensions do not wrap interactive/batch transaction callbacks. Add
// the transaction-local settings at that boundary too, while leaving unscoped
// infrastructure operations to the explicit helpers/policies below.
export const prisma = new Proxy(extendedPrisma as unknown as PrismaClient, {
  get(target, property, receiver) {
    if (["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"].includes(String(property))) {
      const rawOperation = Reflect.get(target, property, receiver) as (...args: unknown[]) => Prisma.PrismaPromise<unknown>;
      return (...args: unknown[]) => {
        const context = getDatabaseRlsContext();
        if (!context || context.transactionBound) return rawOperation.apply(target, args);
        return basePrisma.$transaction([
          buildRlsSettingsQuery(basePrisma, context),
          rawOperation.apply(target, args),
        ]).then(([, result]) => result);
      };
    }
    if (property !== "$transaction") return Reflect.get(target, property, receiver);

    return (input: unknown, options?: unknown) => {
      const context = getDatabaseRlsContext();
      if (!context) return (basePrisma.$transaction as (...args: unknown[]) => unknown)(input, options);

      if (Array.isArray(input)) {
        return runWithBoundDatabaseTransaction(async () => {
          const [settingsResult, ...results] = await (basePrisma.$transaction as (...args: unknown[]) => Promise<unknown[]>)(
            [buildRlsSettingsQuery(basePrisma, context), ...input],
            options,
          );
          void settingsResult;
          return results;
        });
      }

      if (typeof input === "function") {
        return (basePrisma.$transaction as (...args: unknown[]) => Promise<unknown>)(
          async (transaction: Prisma.TransactionClient) => {
            await buildRlsSettingsQuery(transaction, context);
            return input(transaction);
          },
          options,
        );
      }

      throw new TypeError("Unsupported Prisma transaction input");
    };
  },
}) as PrismaClient;

export async function withRlsContextTransaction<T>(
  context: DatabaseRlsContext,
  callback: (transaction: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return runWithTenantDatabaseContext(context, () =>
    basePrisma.$transaction(async (transaction) => {
      await buildRlsSettingsQuery(transaction, context);
      return callback(transaction);
    }),
  );
}

export const withGymDatabaseTransaction = withRlsContextTransaction;

export async function withSystemDatabaseTransaction<T>(
  operation: SystemRlsContextKind,
  callback: (transaction: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return runWithSystemDatabaseContext(operation, () => {
    const context: DatabaseRlsContext = { kind: operation };
    return basePrisma.$transaction(async (transaction) => {
      await buildRlsSettingsQuery(transaction, context);
      return callback(transaction);
    });
  });
}

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = basePrisma;
}
