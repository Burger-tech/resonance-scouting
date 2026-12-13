/** HS256 JWTs and HMAC helpers on WebCrypto (works in Workers and Node). */

const enc = new TextEncoder();

export function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

/** The shared secret is base64 (the format CouchDB's [jwt_keys] hmac:_default expects). */
export const secretBytes = (base64: string) => Uint8Array.from(atob(base64.trim()), (c) => c.charCodeAt(0));

async function hmacKey(secret: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function hmac(secret: Uint8Array, data: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(data));
  return b64url(new Uint8Array(sig));
}

export async function hmacVerify(secret: Uint8Array, data: string, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify("HMAC", await hmacKey(secret), b64urlDecode(sig), enc.encode(data));
  } catch {
    return false;
  }
}

export async function signJwt(secret: Uint8Array, payload: Record<string, unknown>): Promise<string> {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  return `${head}.${body}.${await hmac(secret, `${head}.${body}`)}`;
}

export async function verifyJwt(secret: Uint8Array, token: string, now = Date.now()): Promise<Record<string, unknown> | null> {
  const [head, body, sig] = token.split(".");
  if (!head || !body || !sig) return null;
  if (!(await hmacVerify(secret, `${head}.${body}`, sig))) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(head))) as { alg?: string };
    if (header.alg !== "HS256") return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as Record<string, unknown>;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}
