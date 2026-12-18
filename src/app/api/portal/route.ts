import { NextRequest, NextResponse } from "next/server";
import { PORTAL_CHECKLISTS, type EntityType } from "@/config/checklists";
import { maskEmail, verifyInviteToken } from "@/lib/invite-token";

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;
const APPS_SCRIPT_SECRET = process.env.APPS_SCRIPT_SECRET;

const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_REQUEST_BYTES = 4_400_000;
const UPSTREAM_TIMEOUT_MS = 25_000;

const RATE_WINDOW_MS = 10 * 60 * 1000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMITS = {
  global: 60,
  verify: 30,
  lifecycle: 12,
  upload: 35,
} as const;

function noStoreJson(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

function consumeRateLimit(
  bucket: keyof typeof RATE_LIMITS,
  ip: string,
): boolean {
  const now = Date.now();
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const key = `${bucket}:${ip}`;
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMITS[bucket]) return false;
  entry.count += 1;
  return true;
}

function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return process.env.NODE_ENV !== "production";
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

function isSafeAppsScriptUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "script.google.com" &&
      parsed.pathname.startsWith("/macros/s/")
    );
  } catch {
    return false;
  }
}

function sanitizeText(val: unknown, maxLen: number): string {
  return String(val ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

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

function isValidExpedienteId(id: string): boolean {
  return /^EXP-[A-ZÑ&0-9]{12,13}-[A-Z0-9]{4,12}$/.test(id);
}

function isValidIsoDate(val: string): boolean {
  const m = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

function getCdmxTodayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
  }).format(new Date());
}

function hasAllowedFileSignature(buffer: Buffer): boolean {
  if (buffer.length < 8) return false;
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return true;
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }
  return false;
}

export async function POST(req: NextRequest) {
  if (
    !APPS_SCRIPT_URL ||
    !APPS_SCRIPT_SECRET ||
    !isSafeAppsScriptUrl(APPS_SCRIPT_URL)
  ) {
    return noStoreJson(
      { ok: false, error: "Configuración de servidor inválida." },
      500,
    );
  }

  const ip = getClientIp(req);
  if (!consumeRateLimit("global", ip)) {
    return noStoreJson(
      {
        ok: false,
        error:
          "Demasiadas solicitudes. Espera unos minutos e intenta de nuevo.",
      },
      429,
    );
  }

  if (!isSameOrigin(req)) {
    return noStoreJson({ ok: false, error: "Origen no permitido." }, 403);
  }

  const contentType = req.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return noStoreJson(
      { ok: false, error: "Tipo de contenido no permitido." },
      415,
    );
  }

  const contentLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return noStoreJson(
      { ok: false, error: "La solicitud excede el tamaño máximo permitido." },
      413,
    );
  }

  let body: Record<string, unknown>;
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_REQUEST_BYTES) {
      return noStoreJson(
        { ok: false, error: "La solicitud excede el tamaño máximo permitido." },
        413,
      );
    }
    const parsedBody = JSON.parse(rawBody);
    if (
      !parsedBody ||
      typeof parsedBody !== "object" ||
      Array.isArray(parsedBody)
    ) {
      throw new Error("invalid");
    }
    body = parsedBody as Record<string, unknown>;
  } catch {
    return noStoreJson({ ok: false, error: "Cuerpo JSON inválido." }, 400);
  }

  // Capa 1: verifica HMAC-SHA256 y expiración ANTES de consumir cuota de Apps Script
  const tokenCheck = verifyInviteToken(body.token);
  if (!tokenCheck.ok) {
    const msg =
      tokenCheck.reason === "expired"
        ? "Este enlace de invitación ha expirado. Solicita uno nuevo a Contabilidad."
        : tokenCheck.reason === "missing"
          ? "Se requiere un enlace de invitación válido para acceder a este portal."
          : "El enlace de invitación no es válido o fue alterado.";
    return noStoreJson({ ok: false, error: msg }, 401);
  }
  const invite = tokenCheck.payload;

  const action = String(body.action || "");
  let forwardPayload: Record<string, unknown>;

  switch (action) {
    case "verify_invite": {
      if (!consumeRateLimit("verify", ip)) {
        return noStoreJson(
          { ok: false, error: "Demasiadas verificaciones. Intenta más tarde." },
          429,
        );
      }
      forwardPayload = {
        action: "invite_check",
        inviteJti: invite.jti,
      };
      break;
    }

    case "init": {
      if (!consumeRateLimit("lifecycle", ip)) {
        return noStoreJson(
          {
            ok: false,
            error: "Límite de registros alcanzado. Intenta más tarde.",
          },
          429,
        );
      }

      if (invite.scope === "update") {
        forwardPayload = {
          action: "init",
          inviteJti: invite.jti,
        };
        break;
      }

      const rfc = sanitizeText(body.rfc, 20)
        .toUpperCase()
        .replace(/[^A-ZÑ&0-9]/g, "");
      if (!isValidRfcForType(rfc, invite.tipo)) {
        return noStoreJson(
          { ok: false, error: "El RFC no coincide con el tipo de registro." },
          400,
        );
      }
      if (invite.rfc && invite.rfc !== rfc) {
        return noStoreJson(
          { ok: false, error: "Este enlace está asignado a otro RFC." },
          403,
        );
      }

      const razonSocial = sanitizeText(body.razonSocial, 180);
      if (razonSocial.length < 3) {
        return noStoreJson(
          { ok: false, error: "Razón social o nombre inválido." },
          400,
        );
      }

      const correo = sanitizeText(body.correo, 160).toLowerCase();
      if (!isValidEmail(correo)) {
        return noStoreJson(
          { ok: false, error: "Correo electrónico inválido." },
          400,
        );
      }
      if (invite.correo && invite.correo !== correo) {
        return noStoreJson(
          { ok: false, error: "Este enlace está asignado a otro correo." },
          403,
        );
      }

      forwardPayload = {
        action: "init",
        inviteJti: invite.jti,
        tipo: invite.tipo,
        razonSocial,
        rfc,
        correo,
      };
      break;
    }

    case "upload_file": {
      if (!consumeRateLimit("upload", ip)) {
        return noStoreJson(
          {
            ok: false,
            error: "Límite de carga alcanzado. Intenta en unos minutos.",
          },
          429,
        );
      }

      const expedienteId = sanitizeText(body.expedienteId, 40).toUpperCase();
      if (!isValidExpedienteId(expedienteId)) {
        return noStoreJson(
          { ok: false, error: "Folio de expediente inválido." },
          400,
        );
      }
      if (invite.scope === "update" && invite.expedienteId !== expedienteId) {
        return noStoreJson(
          { ok: false, error: "Este enlace no corresponde a ese expediente." },
          403,
        );
      }

      // Valida docId y obtiene rubro oficial strictly desde PORTAL_CHECKLISTS[invite.tipo]
      const docId = sanitizeText(body.docId, 50);
      const docCfg = PORTAL_CHECKLISTS[invite.tipo].find((d) => d.id === docId);
      if (!docCfg) {
        return noStoreJson(
          { ok: false, error: "Rubro documental no permitido para este tipo." },
          400,
        );
      }

      const fechaEmision = sanitizeText(body.fechaEmision, 10);
      const fechaVencimiento = sanitizeText(body.fechaVencimiento, 10);

      if (
        fechaEmision &&
        (!isValidIsoDate(fechaEmision) || fechaEmision > getCdmxTodayIso())
      ) {
        return noStoreJson(
          { ok: false, error: "Fecha de emisión inválida o futura." },
          400,
        );
      }
      if (fechaVencimiento && !isValidIsoDate(fechaVencimiento)) {
        return noStoreJson(
          { ok: false, error: "Fecha de vencimiento inválida." },
          400,
        );
      }

      if (typeof body.base64 !== "string") {
        return noStoreJson({ ok: false, error: "Archivo faltante." }, 400);
      }

      const cleanBase64 = body.base64.replace(/\s+/g, "");
      const maxBase64Len = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4;
      if (
        !cleanBase64 ||
        cleanBase64.length > maxBase64Len ||
        cleanBase64.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64)
      ) {
        return noStoreJson(
          {
            ok: false,
            error: "Archivo inválido o demasiado grande (máximo 3 MB).",
          },
          400,
        );
      }

      const buffer = Buffer.from(cleanBase64, "base64");
      if (buffer.length < 8 || buffer.length > MAX_FILE_BYTES) {
        return noStoreJson(
          { ok: false, error: "El archivo está vacío o excede 3 MB." },
          400,
        );
      }

      if (!hasAllowedFileSignature(buffer)) {
        return noStoreJson(
          {
            ok: false,
            error:
              "Tipo de archivo no permitido. Solo se aceptan PDF, JPG o PNG reales.",
          },
          400,
        );
      }

      forwardPayload = {
        action: "upload_file",
        inviteJti: invite.jti,
        expedienteId,
        docId: docCfg.id,
        rubro: docCfg.label,
        base64: cleanBase64,
        fechaEmision,
        fechaVencimiento,
      };
      break;
    }

    case "finalize": {
      if (!consumeRateLimit("lifecycle", ip)) {
        return noStoreJson(
          {
            ok: false,
            error: "Límite de envíos alcanzado. Intenta más tarde.",
          },
          429,
        );
      }

      const expedienteId = sanitizeText(body.expedienteId, 40).toUpperCase();
      if (!isValidExpedienteId(expedienteId)) {
        return noStoreJson(
          { ok: false, error: "Folio de expediente inválido." },
          400,
        );
      }
      if (invite.scope === "update" && invite.expedienteId !== expedienteId) {
        return noStoreJson(
          { ok: false, error: "Este enlace no corresponde a ese expediente." },
          403,
        );
      }

      forwardPayload = {
        action: "finalize",
        inviteJti: invite.jti,
        expedienteId,
      };
      break;
    }

    default:
      return noStoreJson({ ok: false, error: "Acción no permitida." }, 400);
  }

  try {
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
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
            "Apps Script no devolvió una respuesta JSON válida. Verifica el despliegue.",
        },
        502,
      );
    }

    if (!parsed.ok) {
      if (parsed.error === "No autorizado") {
        console.error("[api/portal] Secreto rechazado por Apps Script.");
        return noStoreJson(
          {
            ok: false,
            error: "Error de autenticación con el servicio de almacenamiento.",
          },
          502,
        );
      }
      return noStoreJson(
        {
          ok: false,
          error:
            typeof parsed.error === "string"
              ? parsed.error
              : "La solicitud fue rechazada.",
        },
        400,
      );
    }

    if (action === "verify_invite") {
      const correo = String(parsed.correo || invite.correo || "");
      return noStoreJson({
        ok: true,
        scope: invite.scope,
        tipo: invite.tipo,
        rfc: String(parsed.rfc || invite.rfc || ""),
        rfcLocked: Boolean(parsed.rfc || invite.rfc),
        correoLocked: Boolean(correo),
        correo: invite.scope === "create" ? correo : "",
        maskedEmail: correo ? maskEmail(correo) : "",
        expiresAt: Number(parsed.expiresAt || invite.exp),
      });
    }
    if (action === "init") {
      return noStoreJson({
        ok: true,
        expedienteId: String(parsed.expedienteId || ""),
        existing: Boolean(parsed.existing),
      });
    }
    if (action === "upload_file") {
      return noStoreJson({
        ok: true,
        fileName: String(parsed.fileName || ""),
      });
    }
    return noStoreJson({ ok: true });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return noStoreJson(
      {
        ok: false,
        error: isTimeout
          ? "El servicio de almacenamiento tardó demasiado en responder. Intenta nuevamente."
          : "No se pudo conectar con el servicio de almacenamiento.",
      },
      isTimeout ? 504 : 502,
    );
  }
}
