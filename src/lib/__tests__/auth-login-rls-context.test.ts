import { findUserByLoginIdentifier } from "@/lib/auth/provision-owner";
import { prisma } from "@/lib/prisma";
import { databaseRlsSettings, getDatabaseRlsContext } from "@/lib/tenant-db-context";

jest.mock("@/lib/prisma", () => ({
  prisma: { user: { findFirst: jest.fn() } },
}));

const findFirst = prisma.user.findFirst as unknown as jest.Mock;

describe("findUserByLoginIdentifier RLS context", () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    {
      label: "trims a phone identifier",
      input: " 55500004204 ",
      contextIdentifier: "55500004204",
      where: { OR: [{ contactNumber: "55500004204" }] },
    },
    {
      label: "normalizes an email identifier",
      input: "  Owner@Example.COM ",
      contextIdentifier: "owner@example.com",
      where: { OR: [
        { contactNumber: "Owner@Example.COM" },
        { email: "owner@example.com" },
        { contactNumber: "e:owner@example.com" },
      ] },
    },
  ])("sets identity_login before lookup and $label", async ({ input, contextIdentifier, where }) => {
    let contextDuringLookup: ReturnType<typeof getDatabaseRlsContext>;
    let queryDuringLookup: unknown;
    findFirst.mockImplementation(async (query: unknown) => {
      contextDuringLookup = getDatabaseRlsContext();
      queryDuringLookup = query;
      return null;
    });

    await expect(findUserByLoginIdentifier(input)).resolves.toBeNull();

    expect(contextDuringLookup).toMatchObject({
      kind: "identity_login",
      loginIdentifier: contextIdentifier,
    });
    expect(databaseRlsSettings(contextDuringLookup!)).toContainEqual([
      "apym.login_identifier",
      contextIdentifier,
    ]);
    expect(queryDuringLookup).toEqual({ where });
  });
});
