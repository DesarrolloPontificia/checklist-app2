"use client";

import { useMemo, useState } from "react";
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

const MAX_FILE_MB = 3; // Sube a 8 si despliegas fuera de Vercel Hobby

function addDaysISO(isoDate: string, days: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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
  const [entityType, setEntityType] = useState<EntityType>("proveedores_pm");
  const [razonSocial, setRazonSocial] = useState("");
  const [rfc, setRfc] = useState("");
  const [correo, setCorreo] = useState("");
  const [entries, setEntries] = useState<Record<string, DocEntry>>({});

  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [doneInfo, setDoneInfo] = useState<{
    expedienteId: string;
    totalUploaded: number;
  } | null>(null);

  const docsConfig = useMemo(() => PORTAL_CHECKLISTS[entityType], [entityType]);
  const currentYear = new Date().getFullYear();
  const yearOptions = Array.from({ length: 15 }, (_, i) => String(currentYear + i));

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    const cleanRfc = rfc.toUpperCase().replace(/[^A-ZÑ&0-9]/g, "");
    if (cleanRfc.length !== 12 && cleanRfc.length !== 13) {
      setErrorMsg("Captura un RFC válido de 12 o 13 caracteres.");
      return;
    }

    const docsToUpload = docsConfig.filter((cfg) => entries[cfg.id]?.file);
    if (docsToUpload.length === 0) {
      setErrorMsg("Adjunta al menos un documento para enviar tu expediente.");
      return;
    }

    for (const cfg of docsToUpload) {
      const entry = entries[cfg.id];
      const file = entry?.file;
      if (file && file.size > MAX_FILE_MB * 1024 * 1024) {
        setErrorMsg(`El archivo de "${cfg.label}" supera los ${MAX_FILE_MB} MB.`);
        return;
      }

      const { fechaEmision, fechaVencimiento } = resolveDocDates(cfg, entry);
      if (cfg.dateMode === "emission_90d" && !fechaEmision) {
        setErrorMsg(`Captura la fecha de emisión para "${cfg.label}".`);
        return;
      }
      if (cfg.dateMode === "year_only" && !fechaVencimiento) {
        setErrorMsg(`Selecciona el año de vigencia para "${cfg.label}".`);
        return;
      }
      if (cfg.dateMode === "optional_expiry" && !entry.indefinido && !fechaVencimiento) {
        setErrorMsg(`Indica la fecha límite para "${cfg.label}" o márcalo como indefinido.`);
        return;
      }
    }

    setSubmitting(true);
    try {
      // 1. Crear o ubicar carpeta en Drive y registrar expediente
      setProgressText("Creando carpeta en Google Drive...");
      const initRes = await fetch("/api/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "init",
          tipo: entityType,
          razonSocial: razonSocial.trim(),
          rfc: cleanRfc,
          correo: correo.trim(),
        }),
      });
      const initData = await initRes.json();
      if (!initRes.ok || !initData.ok) {
        throw new Error(initData.error || "No se pudo iniciar el expediente.");
      }

      const docsSummary: Array<{
        rubro: string;
        fechaEmision: string;
        fechaVencimiento: string;
      }> = [];

      // 2. Subir archivos uno por uno
      for (let i = 0; i < docsToUpload.length; i++) {
        const cfg = docsToUpload[i];
        const entry = entries[cfg.id];
        const file = entry.file!;
        const { fechaEmision, fechaVencimiento } = resolveDocDates(cfg, entry);

        setProgressText(
          `Subiendo ${i + 1} de ${docsToUpload.length}: ${cfg.label}...`
        );

        const base64 = await fileToBase64(file);
        const upRes = await fetch("/api/portal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upload_file",
            expedienteId: initData.expedienteId,
            folderId: initData.folderId,
            rfc: cleanRfc,
            razonSocial: razonSocial.trim(),
            correo: correo.trim(),
            docId: cfg.id,
            rubro: cfg.label,
            originalName: file.name,
            mimeType: file.type || "application/pdf",
            base64,
            fechaEmision,
            fechaVencimiento,
          }),
        });
        const upData = await upRes.json();
        if (!upRes.ok || !upData.ok) {
          throw new Error(upData.error || `Falló la carga de ${cfg.label}.`);
        }

        docsSummary.push({
          rubro: cfg.label,
          fechaEmision,
          fechaVencimiento,
        });
      }

      // 3. Notificar al contador y al proveedor
      setProgressText("Enviando notificaciones...");
      const finRes = await fetch("/api/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "finalize",
          tipo: ENTITY_LABELS[entityType],
          razonSocial: razonSocial.trim(),
          rfc: cleanRfc,
          correo: correo.trim(),
          folderUrl: initData.folderUrl,
          docsSummary,
        }),
      });
      const finData = await finRes.json();
      if (!finRes.ok || !finData.ok) {
        throw new Error(finData.error || "No se pudieron enviar las notificaciones.");
      }

      setDoneInfo({
        expedienteId: initData.expedienteId,
        totalUploaded: docsSummary.length,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error inesperado.");
    } finally {
      setSubmitting(false);
      setProgressText("");
    }
  };

  if (doneInfo) {
    return (
      <main className="mx-auto max-w-2xl p-8">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6">
          <h1 className="text-xl font-semibold text-emerald-900">
            Expediente enviado correctamente
          </h1>
          <p className="mt-2 text-sm text-emerald-800">
            Folio: <strong>{doneInfo.expedienteId}</strong> ·{" "}
            {doneInfo.totalUploaded} documento(s) recibidos. Enviamos un correo de
            confirmación y notificamos al área de contabilidad para su validación.
          </p>
          <button
            type="button"
            onClick={() => {
              setDoneInfo(null);
              setEntries({});
            }}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white"
          >
            Subir otro expediente
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl p-6 md:p-10">
      <h1 className="text-2xl font-bold text-slate-900">
        Portal de Carga de Expedientes
      </h1>
      <p className="mt-1 text-sm text-slate-600">
        Adjunta tus documentos y captura únicamente la fecha solicitada en cada rubro.
        Si estás actualizando un documento vencido, usa el mismo RFC y sube solo ese archivo.
      </p>

      <form onSubmit={handleSubmit} className="mt-6 space-y-6">
        <section className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 md:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Tipo de registro
            </label>
            <select
              value={entityType}
              onChange={(e) => {
                setEntityType(e.target.value as EntityType);
                setEntries({});
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {(Object.keys(ENTITY_LABELS) as EntityType[]).map((key) => (
                <option key={key} value={key}>
                  {ENTITY_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">
              RFC *
            </label>
            <input
              required
              value={rfc}
              onChange={(e) => setRfc(e.target.value.toUpperCase())}
              placeholder="Ej. PAM781201CW0"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Razón Social o Nombre Completo *
            </label>
            <input
              required
              value={razonSocial}
              onChange={(e) => setRazonSocial(e.target.value)}
              placeholder="Ej. PRODUCTOS ALIMENTICIOS LA MODERNA, S.A. DE C.V."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Correo de contacto (recibirá alertas de vigencia) *
            </label>
            <input
              required
              type="email"
              value={correo}
              onChange={(e) => setCorreo(e.target.value)}
              placeholder="contacto@empresa.com"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </section>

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
                key={cfg.id}
                className="rounded-xl border border-slate-200 bg-white p-4"
              >
                <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      {cfg.label}
                    </h2>
                    <p className="text-xs text-slate-500">{cfg.helper}</p>
                  </div>
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    onChange={(e) =>
                      updateEntry(cfg.id, { file: e.target.files?.[0] || null })
                    }
                    className="text-xs text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:font-medium hover:file:bg-slate-200"
                  />
                </div>

                {entry.file && cfg.dateMode !== "none" && (
                  <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3">
                    {cfg.dateMode === "emission_90d" && (
                      <>
                        <label className="text-xs text-slate-700">
                          Fecha de emisión:
                          <input
                            type="date"
                            value={entry.fechaEmision}
                            onChange={(e) =>
                              updateEntry(cfg.id, { fechaEmision: e.target.value })
                            }
                            className="ml-2 rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                        </label>
                        {computed.fechaVencimiento && (
                          <span className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-700">
                            Vence automáticamente:{" "}
                            <strong>{computed.fechaVencimiento}</strong>
                          </span>
                        )}
                      </>
                    )}

                    {cfg.dateMode === "year_only" && (
                      <label className="text-xs text-slate-700">
                        Año de vigencia:
                        <select
                          value={entry.yearOnly}
                          onChange={(e) =>
                            updateEntry(cfg.id, { yearOnly: e.target.value })
                          }
                          className="ml-2 rounded border border-slate-300 px-2 py-1 text-xs"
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
                        <label className="flex items-center gap-1.5 text-xs text-slate-700">
                          <input
                            type="checkbox"
                            checked={entry.indefinido}
                            onChange={(e) =>
                              updateEntry(cfg.id, { indefinido: e.target.checked })
                            }
                          />
                          Vigencia indefinida
                        </label>
                        {!entry.indefinido && (
                          <label className="text-xs text-slate-700">
                            Fecha límite:
                            <input
                              type="date"
                              value={entry.fechaVencimiento}
                              onChange={(e) =>
                                updateEntry(cfg.id, {
                                  fechaVencimiento: e.target.value,
                                })
                              }
                              className="ml-2 rounded border border-slate-300 px-2 py-1 text-xs"
                            />
                          </label>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </section>

        {errorMsg && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-between gap-4">
          <span className="text-xs text-slate-600">{progressText}</span>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {submitting ? "Enviando..." : "Enviar expediente"}
          </button>
        </div>
      </form>
    </main>
  );
}