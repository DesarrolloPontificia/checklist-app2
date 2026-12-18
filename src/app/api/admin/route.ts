import { PORTAL_CHECKLISTS, type EntityType } from "@/config/checklists";
import {
  ALLOWED_INVITE_TTL_HOURS,
  generateInviteJti,
  signInviteToken,
  type InviteScope,
} from "@/lib/invite-token";

import { createHash, createHmac, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;
const APPS_SCRIPT_SECRET = process.env.APPS_SCRIPT_SECRET;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const COOKIE_NAME = "upm_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 2; // 2 horas
const MAX_LOGIN_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutos
const ALLOWED_STATUSES = new Set(["Por validar", "Válido", "Rechazado"]);

const ALLOWED_ENTITY_TYPES = new Set<string>(Object.keys(PORTAL_CHECKLISTS));

function isValidEmail(email: string): boolean {
  return /^[^\s@<>(),;:"'\r\n]+@[^\s@<>(),;:"'\r\n]+\.[^\s@<>(),;:"'\r\n]+$/.test(
    email,
  );
}

function isValidRfcForType(rfc: string, tipo: EntityType): boolean {
  if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) return false;
  if (tipo === "proveedores_pm") return rfc.length === 12;
  if (tipo === "proveedores_pf" || tipo === "colaboradores") {
    return rfc.length === 13;
  }
  return rfc.length === 12 || rfc.length === 13;
}

function resolvePortalBaseUrl(req: NextRequest): string {
  const configured = process.env.PORTAL_BASE_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // cae al origen de la petición validado
    }
  }
  return req.nextUrl.origin;
}

// Rate limit en memoria (en serverless/multi-instancia usa Upstash Redis o WAF)
const failedLogins = new Map<string, { count: number; resetAt: number }>();

function getSessionSigningKey(): string {
  if (process.env.ADMIN_SESSION_SECRET) {
    return process.env.ADMIN_SESSION_SECRET;
  }
  return createHmac("sha256", APPS_SCRIPT_SECRET || "")
    .update(`${ADMIN_PASSWORD || ""}:upm-admin-v1`)
    .digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

function createSessionToken(): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ exp, v: 1 })).toString(
    "base64url",
  );
  const sig = createHmac("sha256", getSessionSigningKey())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function verifySessionToken(token?: string): boolean {
  if (!token || !token.includes(".")) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;

  const expectedSig = createHmac("sha256", getSessionSigningKey())
    .update(payload)
    .digest("base64url");
  if (!safeEqual(sig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    return (
      typeof parsed?.exp === "number" &&
      parsed.exp > Math.floor(Date.now() / 1000)
    );
  } catch {
    return false;
  }
}

function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // clientes no-browser o mismo origen sin header
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0].trim() ||
    req.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  // Limpieza oportunista para no inflar memoria
  if (failedLogins.size > 500) {
    for (const [k, v] of failedLogins.entries()) {
      if (v.resetAt <= now) failedLogins.delete(k);
    }
  }
  const entry = failedLogins.get(ip);
  if (!entry || entry.resetAt <= now) return true;
  return entry.count < MAX_LOGIN_ATTEMPTS;
}

function recordFailedLogin(ip: string) {
  const now = Date.now();
  const entry = failedLogins.get(ip);
  if (!entry || entry.resetAt <= now) {
    failedLogins.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function isIsoDate(val: unknown): val is string {
  if (val === "") return true;
  if (typeof val !== "string") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function sanitizeText(val: unknown, maxLen: number): string {
  return String(val ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function noStoreJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  if (!APPS_SCRIPT_URL || !APPS_SCRIPT_SECRET || !ADMIN_PASSWORD) {
    return noStoreJson(
      { ok: false, error: "Faltan variables de entorno de servidor." },
      500,
    );
  }

  if (!isSameOrigin(req)) {
    return noStoreJson({ ok: false, error: "Origen no permitido." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== "object") throw new Error("invalid");
  } catch {
    return noStoreJson({ ok: false, error: "JSON inválido." }, 400);
  }

  const action = String(body.action || "");

  if (action === "admin_session") {
    const token = req.cookies.get(COOKIE_NAME)?.value;
    return noStoreJson({ ok: true, authenticated: verifySessionToken(token) });
  }

  if (action === "admin_logout") {
    const res = noStoreJson({ ok: true });
    res.cookies.set(COOKIE_NAME, "", {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/api/admin",
      maxAge: 0,
    });
    return res;
  }

  if (action === "admin_login") {
    const ip = getClientIp(req);
    if (!checkRateLimit(ip)) {
      return noStoreJson(
        {
          ok: false,
          error:
            "Demasiados intentos fallidos. Espera 15 minutos antes de volver a intentar.",
        },
        429,
      );
    }

    const pwd = typeof body.password === "string" ? body.password : "";
    if (!pwd || !safeEqual(pwd, ADMIN_PASSWORD)) {
      recordFailedLogin(ip);
      return noStoreJson(
        { ok: false, error: "Contraseña de administrador incorrecta." },
        401,
      );
    }

    failedLogins.delete(ip);
    const res = noStoreJson({ ok: true });
    res.cookies.set(COOKIE_NAME, createSessionToken(), {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/api/admin",
      maxAge: SESSION_TTL_SECONDS,
    });
    return res;
  }

  const token = req.cookies.get(COOKIE_NAME)?.value;
  if (!verifySessionToken(token)) {
    return noStoreJson(
      { ok: false, error: "Sesión expirada o no autorizada." },
      401,
    );
  }

  let forwardPayload: Record<string, unknown>;
  switch (action) {
    case "admin_list":
      forwardPayload = { action: "admin_list" };
      break;

    case "admin_run_daily_check":
      forwardPayload = { action: "admin_run_daily_check" };
      break;

    case "admin_update_doc": {
      const expedienteId = sanitizeText(body.expedienteId, 80);
      const docId = sanitizeText(body.docId, 50);
      const fechaVencimiento = sanitizeText(body.fechaVencimiento, 10);
      const estatusValidacion = sanitizeText(body.estatusValidacion, 20);

      if (!expedienteId || !/^[a-z0-9_-]{1,50}$/i.test(docId)) {
        return noStoreJson(
          { ok: false, error: "Identificadores inválidos." },
          400,
        );
      }
      if (!isIsoDate(fechaVencimiento)) {
        return noStoreJson(
          { ok: false, error: "Fecha de vencimiento inválida." },
          400,
        );
      }
      if (!ALLOWED_STATUSES.has(estatusValidacion)) {
        return noStoreJson({ ok: false, error: "Estatus inválido." }, 400);
      }

      forwardPayload = {
        action: "admin_update_doc",
        expedienteId,
        docId,
        fechaVencimiento,
        estatusValidacion,
      };
      break;
    }

    case "admin_send_reminder": {
      const correo = sanitizeText(body.correo, 160).toLowerCase();
      const razonSocial = sanitizeText(body.razonSocial, 180);
      const rfc = sanitizeText(body.rfc, 20).toUpperCase();
      const nota = String(body.nota ?? "")
        .trim()
        .slice(0, 500);
      const rawDocs = Array.isArray(body.docs) ? body.docs.slice(0, 25) : [];

      if (!correo || !rfc) {
        return noStoreJson(
          { ok: false, error: "Datos de destinatario incompletos." },
          400,
        );
      }

      const docs = rawDocs.map((d) => {
        const obj = (d && typeof d === "object" ? d : {}) as Record<
          string,
          unknown
        >;
        return {
          rubro: sanitizeText(obj.rubro, 140),
          estatusValidacion: sanitizeText(obj.estatusValidacion, 30),
          fechaVencimiento: isIsoDate(obj.fechaVencimiento)
            ? String(obj.fechaVencimiento || "")
            : "",
        };
      });

      forwardPayload = {
        action: "admin_send_reminder",
        correo,
        razonSocial,
        rfc,
        nota,
        docs,
      };
      break;
    }
    case "admin_list_invites":
      forwardPayload = { action: "admin_list_invites" };
      break;

    case "admin_revoke_invite": {
      const jti = sanitizeText(body.jti, 32).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(jti)) {
        return noStoreJson(
          { ok: false, error: "Identificador inválido." },
          400,
        );
      }
      forwardPayload = { action: "admin_revoke_invite", jti };
      break;
    }

    case "admin_create_invite": {
      const scope = sanitizeText(body.scope, 10) as InviteScope;
      const tipo = sanitizeText(body.tipo, 30) as EntityType;
      const ttlHours = Number(body.ttlHours || 168);
      const note = sanitizeText(body.note, 200);

      if (scope !== "create" && scope !== "update") {
        return noStoreJson({ ok: false, error: "Alcance inválido." }, 400);
      }
      if (!ALLOWED_ENTITY_TYPES.has(tipo)) {
        return noStoreJson({ ok: false, error: "Tipo inválido." }, 400);
      }
      if (!ALLOWED_INVITE_TTL_HOURS.has(ttlHours)) {
        return noStoreJson(
          { ok: false, error: "Vigencia del enlace no permitida." },
          400,
        );
      }

      const jti = generateInviteJti();
      const expiresAt = Math.floor(Date.now() / 1000) + ttlHours * 3600;

      if (scope === "update") {
        const expedienteId = sanitizeText(body.expedienteId, 40).toUpperCase();
        if (!expedienteId) {
          return noStoreJson(
            { ok: false, error: "Falta el folio de expediente." },
            400,
          );
        }
        forwardPayload = {
          action: "admin_register_invite",
          jti,
          scope,
          tipo,
          expedienteId,
          expiresAt,
          note,
        };
      } else {
        const rfc = sanitizeText(body.rfc, 20)
          .toUpperCase()
          .replace(/[^A-ZÑ&0-9]/g, "");
        const correo = sanitizeText(body.correo, 160).toLowerCase();

        if (rfc && !isValidRfcForType(rfc, tipo)) {
          return noStoreJson(
            {
              ok: false,
              error: "El RFC opcional no cumple el formato SAT para ese tipo.",
            },
            400,
          );
        }
        if (correo && !isValidEmail(correo)) {
          return noStoreJson(
            { ok: false, error: "El correo opcional no es válido." },
            400,
          );
        }

        forwardPayload = {
          action: "admin_register_invite",
          jti,
          scope,
          tipo,
          rfc,
          correo,
          expiresAt,
          note,
        };
      }

      // Guarda en Sheets y verifica el expediente real antes de firmar y devolver la URL
      try {
        const regRes = await fetch(APPS_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "follow",
          signal: AbortSignal.timeout(25_000),
          body: JSON.stringify({
            ...forwardPayload,
            secret: APPS_SCRIPT_SECRET,
          }),
        });
        const regRaw = await regRes.text();
        let regParsed: Record<string, unknown>;
        try {
          regParsed = JSON.parse(regRaw);
        } catch {
          return noStoreJson(
            { ok: false, error: "Apps Script no devolvió JSON válido." },
            502,
          );
        }
        if (!regParsed.ok) {
          return noStoreJson(
            {
              ok: false,
              error:
                typeof regParsed.error === "string"
                  ? regParsed.error
                  : "No se pudo registrar la invitación.",
            },
            400,
          );
        }

        const { token, payload } = signInviteToken({
          jti,
          scope,
          tipo,
          rfc: String(regParsed.rfc || "") || undefined,
          correo: String(regParsed.correo || "") || undefined,
          expedienteId: String(regParsed.expedienteId || "") || undefined,
          ttlHours,
        });

        const inviteUrl = `${resolvePortalBaseUrl(req)}/?token=${encodeURIComponent(token)}`;
        return noStoreJson({
          ok: true,
          jti,
          scope,
          tipo,
          rfc: payload.rfc || "",
          correo: payload.correo || "",
          expedienteId: payload.expedienteId || "",
          expiresAt: payload.exp,
          inviteUrl,
        });
      } catch {
        return noStoreJson(
          { ok: false, error: "Error de conexión con Apps Script." },
          502,
        );
      }
    }
    case "admin_set_expediente_status": {
      const expedienteId = sanitizeText(body.expedienteId, 40).toUpperCase();
      const mode = sanitizeText(body.mode, 15);
      const reason = sanitizeText(body.reason, 200);

      if (!/^EXP-[A-ZÑ&0-9]{12,13}-[A-Z0-9]{4,12}$/.test(expedienteId)) {
        return noStoreJson(
          { ok: false, error: "Folio de expediente inválido." },
          400,
        );
      }
      if (mode !== "baja" && mode !== "reactivar") {
        return noStoreJson({ ok: false, error: "Operación inválida." }, 400);
      }
      if (mode === "baja" && reason.length < 5) {
        return noStoreJson(
          {
            ok: false,
            error: "Indica un motivo de baja de al menos 5 caracteres.",
          },
          400,
        );
      }

      forwardPayload = {
        action: "admin_set_expediente_status",
        expedienteId,
        mode,
        reason,
      };
      break;
    }
    default:
      return noStoreJson(
        { ok: false, error: "Acción de administrador no permitida." },
        400,
      );
  }

  try {
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        ...forwardPayload,
        secret: APPS_SCRIPT_SECRET,
      }),
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return noStoreJson(
        {
          ok: false,
          error:
            "Apps Script no devolvió JSON. Verifica que hayas publicado una Nueva versión.",
        },
        502,
      );
    }

    return noStoreJson(parsed, parsed.ok ? 200 : 400);
  } catch {
    return noStoreJson(
      { ok: false, error: "Error de conexión con Apps Script." },
      502,
    );
  }
}
