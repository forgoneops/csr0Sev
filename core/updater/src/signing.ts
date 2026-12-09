import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import type { ReleasePayload, SignedRelease } from "./types.ts";

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function canonicalPayloadBytes(payload: ReleasePayload): Buffer {
  return Buffer.from(JSON.stringify(payload), "utf8");
}

export function generateReleaseKeypair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export function signRelease(payload: ReleasePayload, privateKeyPem: string, keyId: string): SignedRelease {
  const sig = sign(null, canonicalPayloadBytes(payload), privateKeyPem).toString("base64");
  return { payload, keyId, signature: sig };
}

/**
 * A-081: Strict release signature and integrity verification.
 * Intentionally provides NO environment-variable bypass and NO skip flag.
 */
export function verifySignedRelease(
  release: SignedRelease | null | undefined,
  trustedPublicKeys: Readonly<Record<string, string>>,
): { ok: true } | { ok: false; code: string; reason: string } {
  if (!release || typeof release !== "object" || !release.payload) {
    return { ok: false, code: "invalid_release", reason: "Release envelope is missing payload." };
  }
  if (typeof release.signature !== "string" || !release.signature.trim()) {
    return { ok: false, code: "unsigned_release", reason: "Unsigned release is refused; signatures are mandatory." };
  }
  const pubKey = typeof release.keyId === "string" && Object.hasOwn(trustedPublicKeys, release.keyId) ? trustedPublicKeys[release.keyId] : undefined;
  if (!pubKey) {
    return { ok: false, code: "untrusted_key", reason: `Signing key '${release.keyId}' is not trusted.` };
  }

  let validSig = false;
  try {
    validSig = verify(null, canonicalPayloadBytes(release.payload), pubKey, Buffer.from(release.signature, "base64"));
  } catch {
    validSig = false;
  }
  if (!validSig) {
    return { ok: false, code: "invalid_signature", reason: "Release signature verification failed." };
  }

  if (!Array.isArray(release.payload.files)) {
    return { ok: false, code: "invalid_release", reason: "Release payload files must be an array." };
  }
  for (const file of release.payload.files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string" || typeof file.sha256 !== "string") {
      return { ok: false, code: "invalid_release", reason: "Release file entries need path, content and sha256." };
    }
    if (!file.path || file.path.startsWith("/") || file.path.includes("..") || file.path.includes("\\") || file.path.includes("\0") || file.path.split("/").some((seg) => seg === "" || seg === ".")) {
      return { ok: false, code: "unsafe_release_path", reason: `Unsafe release file path '${file.path}'.` };
    }
    if (sha256(file.content) !== file.sha256) {
      return { ok: false, code: "checksum_mismatch", reason: `Checksum mismatch for '${file.path}'.` };
    }
  }

  return { ok: true };
}
