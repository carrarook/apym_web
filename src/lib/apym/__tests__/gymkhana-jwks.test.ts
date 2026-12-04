import {
  createGymkhanaOpenIdMetadata,
  parseGymkhanaPublicJwks,
} from "../gymkhana-jwks";

const publicKey = {
  kty: "EC",
  crv: "P-256",
  x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  y: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  kid: "gymkhana-2026-01",
  use: "sig",
  alg: "ES256",
  key_ops: ["verify"],
};

describe("Gymkhana public signing-key metadata", () => {
  it("publishes only public ES256 keys and permits an overlap set for rotation", () => {
    const result = parseGymkhanaPublicJwks({ keys: [publicKey, { ...publicKey, kid: "gymkhana-2025-12" }] });
    expect(result?.keys.map((key) => key.kid)).toEqual(["gymkhana-2026-01", "gymkhana-2025-12"]);
  });

  it("refuses private, non-ES256, and duplicate-kid keys", () => {
    expect(parseGymkhanaPublicJwks({ keys: [{ ...publicKey, d: "private" }] })).toBeNull();
    expect(parseGymkhanaPublicJwks({ keys: [{ ...publicKey, alg: "HS256" }] })).toBeNull();
    expect(parseGymkhanaPublicJwks({ keys: [publicKey, publicKey] })).toBeNull();
    expect(parseGymkhanaPublicJwks({ keys: [{ ...publicKey, kid: "   " }] })).toBeNull();
  });

  it("builds discovery metadata for the configured HTTPS issuer and its matching JWKS origin", () => {
    expect(createGymkhanaOpenIdMetadata(
      "https://gym.example.test",
      "https://gym.example.test/.well-known/jwks.json",
    )).toEqual({
      issuer: "https://gym.example.test",
      jwks_uri: "https://gym.example.test/.well-known/jwks.json",
    });
    expect(createGymkhanaOpenIdMetadata("http://gym.example.test/issuer", "http://gym.example.test/keys")).toBeNull();
    expect(createGymkhanaOpenIdMetadata("https://gym.example.test/integrations/apym", "https://gym.example.test/.well-known/jwks.json")?.issuer)
      .toBe("https://gym.example.test/integrations/apym");
    expect(createGymkhanaOpenIdMetadata("https://gym.example.test/issuer/", "https://gym.example.test/.well-known/jwks.json")).toBeNull();
    expect(createGymkhanaOpenIdMetadata("https://gym.example.test?issuer=other", "https://gym.example.test/.well-known/jwks.json")).toBeNull();
    expect(createGymkhanaOpenIdMetadata("https://gym.example.test", "https://other.example.test/.well-known/jwks.json")).toBeNull();
  });
});
