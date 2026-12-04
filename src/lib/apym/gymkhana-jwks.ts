import { z } from "zod";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";

const PublicEcKeySchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  y: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  kid: z.string().min(1).max(128).refine((value) => value.trim().length > 0),
  use: z.literal("sig"),
  alg: z.literal("ES256"),
  key_ops: z.array(z.literal("verify")).optional(),
}).strict();

const PublicJwksSchema = z.object({
  keys: z.array(PublicEcKeySchema).min(1).max(5),
}).strict().refine((jwks) => new Set(jwks.keys.map((key) => key.kid)).size === jwks.keys.length);

export type GymkhanaPublicJwks = z.infer<typeof PublicJwksSchema>;

export function parseGymkhanaPublicJwks(input: unknown): GymkhanaPublicJwks | null {
  const parsed = PublicJwksSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function getGymkhanaPublicJwks(env: NodeJS.ProcessEnv = process.env): GymkhanaPublicJwks | null {
  const source = env.GYMKHANA_PUBLIC_JWKS_JSON;
  if (!source) return null;
  try {
    return parseGymkhanaPublicJwks(JSON.parse(source));
  } catch {
    return null;
  }
}

/** Only serves keys when the configured active public key matches its private signer. */
export async function getValidatedGymkhanaPublicJwks(env: NodeJS.ProcessEnv = process.env): Promise<GymkhanaPublicJwks | null> {
  const jwks = getGymkhanaPublicJwks(env);
  const kid = env.GYMKHANA_INTEGRATION_KID?.trim();
  const keyPath = env.GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH?.trim();
  if (!jwks || !kid || !keyPath) return null;
  try {
    const configured = jwks.keys.find((key) => key.kid === kid);
    if (!configured) return null;
    const privateKey = createPrivateKey(await readFile(keyPath, "utf8"));
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    const publicKey = createPublicKey(privateKey).export({ format: "jwk" });
    if (publicKey.x !== configured.x || publicKey.y !== configured.y) return null;
    return jwks;
  } catch {
    return null;
  }
}

export function createGymkhanaOpenIdMetadata(issuer: string, jwksUri: string) {
  try {
    const issuerUrl = new URL(issuer);
    const jwksUrl = new URL(jwksUri);
    if (issuerUrl.protocol !== "https:" || jwksUrl.protocol !== "https:") return null;
    if (issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash
      || issuer.endsWith("/") || issuerUrl.toString().replace(/\/$/, "") !== issuer) return null;
    if (jwksUrl.origin !== issuerUrl.origin || jwksUrl.pathname !== "/.well-known/jwks.json"
      || jwksUrl.search || jwksUrl.hash || jwksUri !== jwksUrl.toString()) return null;
    return {
      issuer,
      jwks_uri: jwksUri,
    };
  } catch {
    return null;
  }
}

export function getGymkhanaOpenIdMetadata(env: NodeJS.ProcessEnv = process.env) {
  const issuer = env.GYMKHANA_INTEGRATION_ISSUER;
  const jwksUri = env.GYMKHANA_INTEGRATION_JWKS_URI;
  if (!issuer || !jwksUri) return null;
  return createGymkhanaOpenIdMetadata(issuer, jwksUri);
}
