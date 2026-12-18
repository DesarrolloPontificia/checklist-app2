"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  ENTITY_LABELS,
  PORTAL_CHECKLISTS,
  type EntityType,
  type PortalDocConfig,
} from "@/config/checklists";

interface DocEntry {
  file: File | null;
  fechaEmision: string;
  fechaVencimiento: string;
  yearOnly: string;
  indefinido: boolean;
}

interface VerifiedInvite {
  scope: "create" | "update";
  tipo: EntityType;
  rfc: string;
  rfcLocked: boolean;
  correoLocked: boolean;
  correo: string;
  maskedEmail: string;
  expiresAt: number;
}

const MAX_FILE_MB = 3;

const ENTITY_FIELD_CONFIG: Record<
  EntityType,
  {
    rfcPlaceholder: string;
    rfcMaxLength: number;
    nameLabel: string;
    namePlaceholder: string;
    emailPlaceholder: string;
  }
> = {
  proveedores_pm: {
    rfcPlaceholder: "Ej. PAM781201CW0 (12 caracteres)",
    rfcMaxLength: 12,
    nameLabel: "Razón Social *",
    namePlaceholder: "Ej. PRODUCTOS ALIMENTICIOS LA MODERNA, S.A. DE C.V.",
    emailPlaceholder: "facturacion@empresa.com",
  },
  proveedores_pf: {
    rfcPlaceholder: "Ej. GOMA850412AB1 (13 caracteres)",
    rfcMaxLength: 13,
    nameLabel: "Nombre Completo *",
    namePlaceholder: "Ej. MARÍA GONZÁLEZ MARTÍNEZ",
    emailPlaceholder: "maria.gonzalez@correo.com",
  },
  donantes: {
    rfcPlaceholder: "Ej. FUN100520XY1 o PERJ900815CD2",
    rfcMaxLength: 13,
    nameLabel: "Nombre Completo o Razón Social *",
    namePlaceholder: "Ej. FUNDACIÓN EJEMPLO, A.C. o JUAN PÉREZ LÓPEZ",
    emailPlaceholder: "donante@correo.com",
  },
  colaboradores: {
    rfcPlaceholder: "Ej. PERJ900815CD2 (13 caracteres)",
    rfcMaxLength: 13,
    nameLabel: "Nombre Completo *",
    namePlaceholder: "Ej. JUAN PÉREZ LÓPEZ",
    emailPlaceholder: "juan.perez@pontificia.edu.mx",
  },
};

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

function isValidRfcForType(rfc: string, tipo: EntityType): boolean {
  if (!/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) return false;
  if (tipo === "proveedores_pm") return rfc.length === 12;
  if (tipo === "proveedores_pf" || tipo === "colaboradores") {
    return rfc.length === 13;
  }
  return rfc.length === 12 || rfc.length === 13;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@<>(),;:"'\r\n]+@[^\s@<>(),;:"'\r\n]+\.[^\s@<>(),;:"'\r\n]+$/.test(
    email,
  );
}

function addDaysISO(isoDate: string, days: number): string {
  if (!isValidIsoDate(isoDate)) return "";
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

async function detectAllowedFileSignature(
  file: File,
): Promise<"pdf" | "jpg" | "png" | null> {
  if (file.size < 8) return null;
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (
    header[0] === 0x25 &&
    header[1] === 0x50 &&
    header[2] === 0x44 &&
    header[3] === 0x46 &&
    header[4] === 0x2d
  ) {
    return "pdf";
  }
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "jpg";
  }
  if (
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return "png";
  }
  return null;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = () => reject(new Error(`No se pudo leer ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function postPortal(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetch("/api/portal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });

  const rawText = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(
      res.status === 413
        ? "El archivo enviado supera el límite permitido por el servidor."
        : res.status === 429
          ? "Demasiadas solicitudes. Espera unos minutos e intenta de nuevo."
          : `Respuesta inesperada del servidor (HTTP ${res.status}).`,
    );
  }

  if (!res.ok || !data.ok) {
    throw new Error(String(data.error || "No se pudo completar la solicitud."));
  }
  return data;
}

function resolveDocDates(cfg: PortalDocConfig, entry?: DocEntry) {
  if (!entry) return { fechaEmision: "", fechaVencimiento: "" };

  switch (cfg.dateMode) {
    case "emission_90d":
      return {
        fechaEmision: entry.fechaEmision,
        fechaVencimiento: entry.fechaEmision
          ? addDaysISO(entry.fechaEmision, 90)
          : "",
      };
    case "year_only":
      return {
        fechaEmision: "",
        fechaVencimiento: entry.yearOnly ? `${entry.yearOnly}-12-31` : "",
      };
    case "optional_expiry":
      return {
        fechaEmision: "",
        fechaVencimiento: entry.indefinido ? "" : entry.fechaVencimiento,
      };
    case "exact_expiry":
      return {
        fechaEmision: "",
        fechaVencimiento: entry.fechaVencimiento,
      };
    default:
      return { fechaEmision: "", fechaVencimiento: "" };
  }
}

export default function PortalRegistroPage() {
  const [inviteToken, setInviteToken] = useState("");
  const [inviteState, setInviteState] = useState<
    "checking" | "missing" | "invalid" | "valid"
  >("checking");
  const [inviteError, setInviteError] = useState("");
  const [inviteInfo, setInviteInfo] = useState<VerifiedInvite | null>(null);
  const [expiresLabel, setExpiresLabel] = useState("");

  const [entityType, setEntityType] = useState<EntityType>("proveedores_pm");
  const [razonSocial, setRazonSocial] = useState("");
  const [rfc, setRfc] = useState("");
  const [correo, setCorreo] = useState("");
  const [entries, setEntries] = useState<Record<string, DocEntry>>({});
  const [privacyAccepted, setPrivacyAccepted] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [doneInfo, setDoneInfo] = useState<{
    expedienteId: string;
    totalUploaded: number;
    existing: boolean;
  } | null>(null);

  const [currentYear, setCurrentYear] = useState(2026);
  const [todayISO, setTodayISO] = useState("");

  useEffect(() => {
    const cdmxToday = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Mexico_City",
    }).format(new Date());
    setTodayISO(cdmxToday);
    setCurrentYear(Number(cdmxToday.slice(0, 4)));

    const tokenParam = new URLSearchParams(window.location.search)
      .get("token")
      ?.trim();
    if (!tokenParam) {
      setInviteState("missing");
      return;
    }

    setInviteToken(tokenParam);
    let active = true;
    (async () => {
      try {
        const data = await postPortal({
          action: "verify_invite",
          token: tokenParam,
        });
        if (!active) return;

        const verified: VerifiedInvite = {
          scope: data.scope === "update" ? "update" : "create",
          tipo: (data.tipo as EntityType) || "proveedores_pm",
          rfc: String(data.rfc || ""),
          rfcLocked: Boolean(data.rfcLocked),
          correoLocked: Boolean(data.correoLocked),
          correo: String(data.correo || ""),
          maskedEmail: String(data.maskedEmail || ""),
          expiresAt: Number(data.expiresAt || 0),
        };

        setInviteInfo(verified);
        setEntityType(verified.tipo);
        if (verified.rfc) setRfc(verified.rfc);
        if (verified.scope === "create" && verified.correo) {
          setCorreo(verified.correo);
        }
        if (verified.expiresAt) {
          setExpiresLabel(
            new Intl.DateTimeFormat("es-MX", {
              timeZone: "America/Mexico_City",
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(verified.expiresAt * 1000)),
          );
        }
        setInviteState("valid");
      } catch (err) {
        if (!active) return;
        setInviteError(
          err instanceof Error
            ? err.message
            : "Enlace de invitación no válido.",
        );
        setInviteState("invalid");
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const docsConfig = useMemo(() => PORTAL_CHECKLISTS[entityType], [entityType]);
  const fieldConfig = ENTITY_FIELD_CONFIG[entityType];
  const yearOptions = useMemo(
    () => Array.from({ length: 15 }, (_, i) => String(currentYear + i)),
    [currentYear],
  );

  const updateEntry = (docId: string, patch: Partial<DocEntry>) => {
    setEntries((prev) => ({
      ...prev,
      [docId]: {
        file: null,
        fechaEmision: "",
        fechaVencimiento: "",
        yearOnly: "",
        indefinido: true,
        ...prev[docId],
        ...patch,
      },
    }));
  };

  const handleFileSelect = async (
    cfg: PortalDocConfig,
    input: HTMLInputElement,
  ) => {
    const file = input.files?.[0] || null;
    setErrorMsg("");

    if (!file) {
      updateEntry(cfg.id, { file: null });
      return;
    }
    if (file.size === 0) {
      input.value = "";
      updateEntry(cfg.id, { file: null });
      setErrorMsg(`El archivo de "${cfg.label}" está vacío.`);
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      input.value = "";
      updateEntry(cfg.id, { file: null });
      setErrorMsg(
        `El archivo de "${cfg.label}" supera el máximo de ${MAX_FILE_MB} MB.`,
      );
      return;
    }
    const sig = await detectAllowedFileSignature(file);
    if (!sig) {
      input.value = "";
      updateEntry(cfg.id, { file: null });
      setErrorMsg(
        `El archivo de "${cfg.label}" no es un PDF, JPG o PNG válido.`,
      );
      return;
    }
    updateEntry(cfg.id, { file });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !inviteInfo || !inviteToken) return;
    setErrorMsg("");

    if (!privacyAccepted) {
      setErrorMsg(
        "Debes aceptar el Aviso de Privacidad antes de enviar tus documentos.",
      );
      return;
    }

    const cleanRfc = rfc.toUpperCase().replace(/[^A-ZÑ&0-9]/g, "");
    const cleanName = razonSocial.trim().slice(0, 180);
    const cleanEmail = correo.trim().toLowerCase().slice(0, 160);

    if (inviteInfo.scope === "create") {
      if (!isValidRfcForType(cleanRfc, entityType)) {
        setErrorMsg(
          entityType === "proveedores_pm"
            ? "El RFC de Persona Moral debe tener formato SAT válido de 12 caracteres."
            : entityType === "donantes"
              ? "Captura un RFC con formato SAT válido de 12 o 13 caracteres."
              : "El RFC de Persona Física debe tener formato SAT válido de 13 caracteres.",
        );
        return;
      }
      if (cleanName.length < 3) {
        setErrorMsg("Captura un nombre o razón social válido.");
        return;
      }
      if (!isValidEmail(cleanEmail)) {
        setErrorMsg("Captura un correo electrónico válido.");
        return;
      }
    }

    const docsToUpload = docsConfig.filter((cfg) => entries[cfg.id]?.file);
    if (docsToUpload.length === 0) {
      setErrorMsg("Adjunta al menos un documento para enviar tu expediente.");
      return;
    }

    for (const cfg of docsToUpload) {
      const entry = entries[cfg.id];
      const file = entry?.file;
      if (!file || file.size === 0 || file.size > MAX_FILE_MB * 1024 * 1024) {
        setErrorMsg(`Revisa el archivo adjunto de "${cfg.label}".`);
        return;
      }

      const { fechaEmision, fechaVencimiento } = resolveDocDates(cfg, entry);
      if (cfg.dateMode === "emission_90d") {
        if (!fechaEmision || !isValidIsoDate(fechaEmision)) {
          setErrorMsg(
            `Captura una fecha de emisión válida para "${cfg.label}".`,
          );
          return;
        }
        if (todayISO && fechaEmision > todayISO) {
          setErrorMsg(
            `La fecha de emisión de "${cfg.label}" no puede ser futura.`,
          );
          return;
        }
      }
      if (
        cfg.dateMode === "year_only" &&
        (!entry.yearOnly || !yearOptions.includes(entry.yearOnly))
      ) {
        setErrorMsg(`Selecciona el año de vigencia para "${cfg.label}".`);
        return;
      }
      if (
        cfg.dateMode === "optional_expiry" &&
        !entry.indefinido &&
        (!fechaVencimiento || !isValidIsoDate(fechaVencimiento))
      ) {
        setErrorMsg(
          `Indica una fecha límite válida para "${cfg.label}" o márcalo como indefinido.`,
        );
        return;
      }
      if (
        cfg.dateMode === "exact_expiry" &&
        (!fechaVencimiento || !isValidIsoDate(fechaVencimiento))
      ) {
        setErrorMsg(
          `Captura una fecha de vencimiento válida para "${cfg.label}".`,
        );
        return;
      }
    }

    setSubmitting(true);
    let uploadedCount = 0;
    try {
      for (const cfg of docsToUpload) {
        const sig = await detectAllowedFileSignature(entries[cfg.id].file!);
        if (!sig) {
          throw new Error(
            `El archivo de "${cfg.label}" no corresponde a un PDF, JPG o PNG válido.`,
          );
        }
      }

      setProgressText("Validando invitación y preparando expediente...");
      const initPayload: Record<string, unknown> =
        inviteInfo.scope === "update"
          ? { action: "init", token: inviteToken }
          : {
              action: "init",
              token: inviteToken,
              razonSocial: cleanName,
              rfc: cleanRfc,
              correo: cleanEmail,
            };

      const initData = await postPortal(initPayload);
      const expedienteId = String(initData.expedienteId || "");
      if (!expedienteId) {
        throw new Error("El servidor no devolvió un folio de expediente.");
      }

      for (let i = 0; i < docsToUpload.length; i++) {
        const cfg = docsToUpload[i];
        const entry = entries[cfg.id];
        const { fechaEmision, fechaVencimiento } = resolveDocDates(cfg, entry);

        setProgressText(
          `Subiendo ${i + 1} de ${docsToUpload.length}: ${cfg.label}...`,
        );

        const base64 = await fileToBase64(entry.file!);
        await postPortal({
          action: "upload_file",
          token: inviteToken,
          expedienteId,
          docId: cfg.id,
          base64,
          fechaEmision,
          fechaVencimiento,
        });
        uploadedCount += 1;
      }

      setProgressText("Cerrando enlace y enviando notificaciones...");
      await postPortal({
        action: "finalize",
        token: inviteToken,
        expedienteId,
      });

      setDoneInfo({
        expedienteId,
        totalUploaded: uploadedCount,
        existing: Boolean(initData.existing),
      });
      setRazonSocial("");
      setCorreo("");
      setEntries({});
      setPrivacyAccepted(false);
    } catch (err) {
      const baseMsg = err instanceof Error ? err.message : "Error inesperado.";
      setErrorMsg(
        uploadedCount > 0
          ? `${baseMsg} (${uploadedCount} documento(s) ya quedaron cargados; puedes reintentar.)`
          : baseMsg,
      );
    } finally {
      setSubmitting(false);
      setProgressText("");
    }
  };

  if (inviteState === "checking") {
    return (
      <main className="mx-auto max-w-2xl p-8 pt-20 text-center text-sm text-black">
        Verificando enlace de invitación...
      </main>
    );
  }

  if (inviteState === "missing" || inviteState === "invalid") {
    return (
      <main className="mx-auto max-w-xl p-8 pt-20">
        <div className="rounded-md border border-neutral-700 bg-white p-6">
          <h1 className="text-xl font-bold text-black">
            Acceso solo por invitación
          </h1>
          <p className="mt-2 text-sm text-black">
            {inviteState === "missing"
              ? "Solicita autorización por el área de Contabilidad."
              : inviteError}
          </p>
        </div>
      </main>
    );
  }

  if (doneInfo) {
    return (
      <main className="mx-auto max-w-2xl p-8 flex flex-col justify-center">
        <div className="mx-auto max-w-2xl text-center">
          <div className="rounded-md bg-green-600 p-6">
            <h1 className="text-xl font-semibold text-white">
              {doneInfo.existing
                ? "Actualización recibida correctamente"
                : "Expediente enviado correctamente"}
            </h1>
            <p className="mt-2 text-sm text-white">
              Folio: <strong>{doneInfo.expedienteId}</strong> ·{" "}
              {doneInfo.totalUploaded} documento(s) recibidos. Enviamos
              confirmación al correo registrado y notificamos a Contabilidad. <br />
              <strong>Por seguridad, este enlace de un solo uso ya quedó cerrado.</strong>
            </p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="bg-[#9a2643] min-h-screen p-4 md:p-8 flex flex-col justify-center">
      <div className="mx-auto max-w-2xl text-center">
        <Image
          src="/upm-logo.png"
          alt="Logo UPM"
          width={200}
          height={200}
          className="mx-auto mb-4 select-none pointer-events-none"
        />
      </div>
      <div className="mx-auto max-w-3xl p-6 md:p-10 bg-white rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-black">
            {inviteInfo?.scope === "update"
              ? "Actualización de Expediente - UPM"
              : "Portal de Carga de Expedientes"}
          </h1>
          {expiresLabel && (
            <span className="border px-2.5 py-1 text-xs font-medium text-black">
              Enlace válido hasta: {expiresLabel}
            </span>
          )}
        </div>
        <p className="mt-1 text-sm text-black">
          {inviteInfo?.scope === "update"
            ? "Adjunta únicamente el o los documentos que deseas actualizar."
            : "Adjunta tus documentos y captura únicamente la fecha solicitada en cada rubro."}
        </p>

        <form onSubmit={handleSubmit} className="mt-6">
          <fieldset disabled={submitting} className="space-y-6">
            {inviteInfo?.scope === "update" ? (
              <section className="grid gap-3 rounded-md border p-5 text-sm md:grid-cols-3">
                <div>
                  <p className="text-xs font-semibold text-black">Tipo</p>
                  <p className="font-medium text-black">
                    {ENTITY_LABELS[inviteInfo.tipo]}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-black">RFC</p>
                  <p className="font-mono font-medium text-black">
                    {inviteInfo.rfc}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-black">
                    Correo registrado
                  </p>
                  <p className="font-medium text-black">
                    {inviteInfo.maskedEmail || "Registrado"}
                  </p>
                </div>
              </section>
            ) : (
              <section className="grid gap-4 rounded-md border border-neutral-700 p-5 md:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-black">
                    Tipo de registro
                  </label>
                  <select
                    disabled
                    value={entityType}
                    className="mt-1 w-full rounded-sm border border-neutral-600 px-3 py-2 text-sm text-black"
                  >
                    <option value={entityType}>
                      {ENTITY_LABELS[entityType]}
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-black">
                    RFC *
                  </label>
                  <input
                    required
                    disabled={inviteInfo?.rfcLocked}
                    maxLength={fieldConfig.rfcMaxLength}
                    spellCheck={false}
                    autoComplete="off"
                    value={rfc}
                    onChange={(e) =>
                      setRfc(
                        e.target.value
                          .toUpperCase()
                          .replace(/[^A-ZÑ&0-9]/g, ""),
                      )
                    }
                    placeholder={fieldConfig.rfcPlaceholder}
                    className="mt-1 w-full rounded-sm border border-neutral-600 px-3 py-2 text-sm uppercase disabled:bg-slate-100 disabled:text-black"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-black">
                    {fieldConfig.nameLabel}
                  </label>
                  <input
                    required
                    maxLength={180}
                    autoComplete="organization"
                    value={razonSocial}
                    onChange={(e) => setRazonSocial(e.target.value)}
                    placeholder={fieldConfig.namePlaceholder}
                    className="mt-1 w-full rounded-sm border border-neutral-600 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-black">
                    Correo de contacto (recibirá alertas de vigencia) *
                  </label>
                  <input
                    required
                    disabled={inviteInfo?.correoLocked}
                    type="email"
                    maxLength={160}
                    autoComplete="email"
                    value={correo}
                    onChange={(e) => setCorreo(e.target.value)}
                    placeholder={fieldConfig.emailPlaceholder}
                    className="mt-1 w-full rounded-sm border border-neutral-600 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-black"
                  />
                </div>
              </section>
            )}

            <section className="space-y-3">
              {docsConfig.map((cfg) => {
                const entry = entries[cfg.id] || {
                  file: null,
                  fechaEmision: "",
                  fechaVencimiento: "",
                  yearOnly: "",
                  indefinido: true,
                };
                const computed = resolveDocDates(cfg, entry);

                return (
                  <div
                    key={`${entityType}-${cfg.id}`}
                    className="rounded-md border border-neutral-700 bg-white p-4"
                  >
                    <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
                      <div>
                        <h2 className="text-sm font-semibold text-black">
                          {cfg.label}
                        </h2>
                        <p className="text-xs text-slate-500">{cfg.helper}</p>
                      </div>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png"
                        onChange={(e) => void handleFileSelect(cfg, e.target)}
                        className="text-xs text-black file:mr-3 file:rounded-md file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:font-medium hover:file:bg-zinc-600 hover:file:text-white"
                      />
                    </div>

                    {entry.file && cfg.dateMode !== "none" && (
                      <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3">
                        {cfg.dateMode === "emission_90d" && (
                          <>
                            <label className="text-xs text-black">
                              Fecha de emisión:
                              <input
                                type="date"
                                max={todayISO || undefined}
                                value={entry.fechaEmision}
                                onChange={(e) =>
                                  updateEntry(cfg.id, {
                                    fechaEmision: e.target.value,
                                  })
                                }
                                className="ml-2 rounded border border-neutral-700 px-2 py-1 text-xs"
                              />
                            </label>
                            {computed.fechaVencimiento && (
                              <span className="rounded bg-slate-100 px-2 py-1 text-xs text-black">
                                Vence automáticamente:{" "}
                                <strong>{computed.fechaVencimiento}</strong>
                              </span>
                            )}
                          </>
                        )}

                        {cfg.dateMode === "year_only" && (
                          <label className="text-xs text-black">
                            Año de vigencia:
                            <select
                              value={entry.yearOnly}
                              onChange={(e) =>
                                updateEntry(cfg.id, {
                                  yearOnly: e.target.value,
                                })
                              }
                              className="ml-2 rounded border border-neutral-700 px-2 py-1 text-xs"
                            >
                              <option value="">Selecciona año</option>
                              {yearOptions.map((y) => (
                                <option key={y} value={y}>
                                  {y}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        {cfg.dateMode === "optional_expiry" && (
                          <>
                            <label className="flex items-center gap-1.5 text-xs text-black">
                              <input
                                type="checkbox"
                                checked={entry.indefinido}
                                onChange={(e) =>
                                  updateEntry(cfg.id, {
                                    indefinido: e.target.checked,
                                  })
                                }
                              />
                              Vigencia indefinida
                            </label>
                            {!entry.indefinido && (
                              <label className="text-xs text-black">
                                Fecha límite:
                                <input
                                  type="date"
                                  value={entry.fechaVencimiento}
                                  onChange={(e) =>
                                    updateEntry(cfg.id, {
                                      fechaVencimiento: e.target.value,
                                    })
                                  }
                                  className="ml-2 rounded border border-neutral-700 px-2 py-1 text-xs"
                                />
                              </label>
                            )}
                          </>
                        )}

                        {cfg.dateMode === "exact_expiry" && (
                          <label className="text-xs text-black">
                            Fecha de vencimiento:
                            <input
                              type="date"
                              value={entry.fechaVencimiento}
                              onChange={(e) =>
                                updateEntry(cfg.id, {
                                  fechaVencimiento: e.target.value,
                                })
                              }
                              className="ml-2 rounded border border-neutral-700 px-2 py-1 text-xs"
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>

            <label className="flex items-start gap-2.5 rounded-md bg-yellow-100 p-4 text-xs text-black">
              <input
                type="checkbox"
                required
                checked={privacyAccepted}
                onChange={(e) => setPrivacyAccepted(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                He leído y acepto el{" "}
                <a
                  href="https://pontificia.edu.mx/politica-privacidad/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-500 underline"
                >
                  Aviso de Privacidad institucional
                </a>{" "}
                y autorizo el tratamiento de los documentos enviados
                exclusivamente para la integración y validación de mi
                expediente.
              </span>
            </label>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-sm border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-black">{progressText}</span>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-sm bg-black px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {submitting
                  ? "Enviando..."
                  : inviteInfo?.scope === "update"
                    ? "Enviar actualización"
                    : "Enviar expediente"}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </main>
  );
}
