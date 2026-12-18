import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { PORTAL_CHECKLISTS, type EntityType } from "@/config/checklists";

export type InviteScope = "create" | "update";

export interface InviteTokenPayload {
  v: 1;
  jti: string;
  scope: InviteScope;
  tipo: EntityType;
  rfc?: string;
  correo?: string;
  expedienteId?: string;
  iat: number;
  exp: number;
}

const ALLOWED_ENTITY_TYPES = new Set<string>(Object.keys(PORTAL_CHECKLISTS));
export const ALLOWED_INVITE_TTL_HOURS = new Set<number>([24, 72, 168, 336, 720]);

function getInviteSigningKey(): string {
  const explicit = process.env.INVITE_TOKEN_SECRET;
  if (explicit && explicit.length >= 16) return explicit;

  const fallbackBase = process.env.APPS_SCRIPT_SECRET;
  if (!fallbackBase) {
    throw new Error("Falta INVITE_TOKEN_SECRET o APPS_SCRIPT_SECRET.");
  }
  return createHmac("sha256", fallbackBase)
    .update("upm-invite-token-v1")
    .digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export function generateInviteJti(): string {
  return randomBytes(16).toString("hex");
}

export function signInviteToken(input: {
  jti: string;
  scope: InviteScope;
  tipo: EntityType;
  rfc?: string;
  correo?: string;
  expedienteId?: string;
  ttlHours: number;
}): { token: string; payload: InviteTokenPayload } {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + input.ttlHours * 3600;

  const payload: InviteTokenPayload = {
    v: 1,
    jti: input.jti,
    scope: input.scope,
    tipo: input.tipo,
    ...(input.rfc ? { rfc: input.rfc } : {}),
    ...(input.correo ? { correo: input.correo } : {}),
    ...(input.expedienteId ? { expedienteId: input.expedienteId } : {}),
    iat,
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", getInviteSigningKey())
    .update(encoded)
    .digest("base64url");

  return { token: `${encoded}.${sig}`, payload };
}

export function verifyInviteToken(
  token: unknown,
):
  | { ok: true; payload: InviteTokenPayload }
  | { ok: false; reason: "missing" | "invalid" | "expired" } {
  if (typeof token !== "string" || !token.trim()) {
    return { ok: false, reason: "missing" };
  }
  const clean = token.trim();
  if (clean.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(clean)) {
    return { ok: false, reason: "invalid" };
  }

  const [encoded, sig] = clean.split(".");
  let expectedSig: string;
  try {
    expectedSig = createHmac("sha256", getInviteSigningKey())
      .update(encoded)
      .digest("base64url");
  } catch {
    return { ok: false, reason: "invalid" };
  }

  if (!safeEqual(sig, expectedSig)) {
    return { ok: false, reason: "invalid" };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Record<string, unknown>;

    if (
      parsed.v !== 1 ||
      typeof parsed.jti !== "string" ||
      !/^[a-f0-9]{32}$/.test(parsed.jti) ||
      (parsed.scope !== "create" && parsed.scope !== "update") ||
      typeof parsed.tipo !== "string" ||
      !ALLOWED_ENTITY_TYPES.has(parsed.tipo) ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      !Number.isInteger(parsed.exp)
    ) {
      return { ok: false, reason: "invalid" };
    }

    if (parsed.scope === "update") {
      if (
        typeof parsed.expedienteId !== "string" ||
        !parsed.expedienteId ||
        typeof parsed.rfc !== "string" ||
        !parsed.rfc
      ) {
        return { ok: false, reason: "invalid" };
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return { ok: false, reason: "expired" };
    }

    return { ok: true, payload: parsed as unknown as InviteTokenPayload };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

export function maskEmail(email: string): string {
  const clean = email.trim();
  const at = clean.indexOf("@");
  if (at <= 0) return "";
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}