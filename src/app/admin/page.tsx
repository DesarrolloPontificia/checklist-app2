"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ENTITY_LABELS, type EntityType } from "@/config/checklists";

interface AdminDoc {
  docId: string;
  rubro: string;
  archivoNombre: string;
  archivoUrl: string;
  fechaEmision: string;
  fechaVencimiento: string;
  estatusValidacion: string;
  aviso30d: string;
  aviso7d: string;
  avisoVencido: string;
}

interface AdminExpediente {
  id: string;
  tipo: string;
  razonSocial: string;
  rfc: string;
  correo: string;
  driveFolderId: string;
  driveFolderUrl: string;
  estatus: string;
  bajaMotivo?: string;
  bajaFecha?: string;
  fechaActualizacion: string;
  docs: AdminDoc[];
}

interface AdminInvite {
  jti: string;
  scope: string;
  tipo: string;
  rfc: string;
  correo: string;
  expedienteId: string;
  expiresAt: number;
  expiresLabel: string;
  status: string;
  createdAt: string;
  usedAt: string;
  uploadCount: number;
  note: string;
}

function getDaysUntil(expiryISO: string, todayISO: string): number | null {
  if (!expiryISO || !todayISO) return null;
  const e = new Date(`${expiryISO}T00:00:00Z`);
  const t = new Date(`${todayISO}T00:00:00Z`);
  if (Number.isNaN(e.getTime()) || Number.isNaN(t.getTime())) return null;
  return Math.round((e.getTime() - t.getTime()) / (1000 * 60 * 60 * 24));
}

function safeDriveUrl(url: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (
      parsed.protocol === "https:" &&
      (parsed.hostname === "drive.google.com" ||
        parsed.hostname === "docs.google.com")
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export default function AdminDashboardPage() {
  const [passwordInput, setPasswordInput] = useState("");
  const [checkingSession, setCheckingSession] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);

  const [showInactive, setShowInactive] = useState(false);
  const [bajaOpenId, setBajaOpenId] = useState<string | null>(null);
  const [bajaReason, setBajaReason] = useState("");

  const [expedientes, setExpedientes] = useState<AdminExpediente[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [todayISO, setTodayISO] = useState("");

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [onlyAlerts, setOnlyAlerts] = useState(false);

  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const [drafts, setDrafts] = useState<
    Record<string, { fechaVencimiento: string; estatusValidacion: string }>
  >({});

  const [reminderOpenId, setReminderOpenId] = useState<string | null>(null);
  const [reminderNotes, setReminderNotes] = useState<Record<string, string>>(
    {},
  );

  const [invites, setInvites] = useState<AdminInvite[]>([]);
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [showInvitesTable, setShowInvitesTable] = useState(false);

  const [newInviteType, setNewInviteType] =
    useState<EntityType>("proveedores_pm");
  const [newInviteRfc, setNewInviteRfc] = useState("");
  const [newInviteEmail, setNewInviteEmail] = useState("");
  const [newInviteTtl, setNewInviteTtl] = useState(168);
  const [newInviteNote, setNewInviteNote] = useState("");

  const [updateLinkExpId, setUpdateLinkExpId] = useState<string | null>(null);
  const [updateLinkTtl, setUpdateLinkTtl] = useState(168);

  const [generatedLink, setGeneratedLink] = useState<{
    url: string;
    label: string;
    expiresAt: number;
  } | null>(null);

  const resetClientSession = useCallback(() => {
    setAuthenticated(false);
    setExpedientes([]);
    setExpandedId(null);
    setDrafts({});
    setReminderOpenId(null);
    setReminderNotes({});
    setInvites([]);
    setGeneratedLink(null);
    setShowInviteForm(false);
    setUpdateLinkExpId(null);
    setBajaOpenId(null);
    setBajaReason("");
  }, []);

  const callAdminApi = useCallback(
    async (
      payload: Record<string, unknown>,
      options?: { ignoreUnauthorizedReset?: boolean },
    ) => {
      const res = await fetch("/api/admin", {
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
          `Respuesta inesperada del servidor (HTTP ${res.status}).`,
        );
      }

      if (res.status === 401 && !options?.ignoreUnauthorizedReset) {
        resetClientSession();
        throw new Error(
          String(data.error || "Tu sesión expiró. Vuelve a iniciar sesión."),
        );
      }

      if (!res.ok || !data.ok) {
        throw new Error(String(data.error || "Error en la solicitud."));
      }
      return data;
    },
    [resetClientSession],
  );

  const loadExpedientes = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const [expData, invData] = await Promise.all([
        callAdminApi({ action: "admin_list" }),
        callAdminApi({ action: "admin_list_invites" }),
      ]);
      const list = (expData.expedientes as AdminExpediente[]) || [];
      setExpedientes(list);
      setInvites((invData.invites as AdminInvite[]) || []);
      setAuthenticated(true);
      const firstActive =
        list.find((e) => e.estatus !== "Dado de baja")?.id ||
        list[0]?.id ||
        null;
      setExpandedId((curr) => curr ?? firstActive);
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Error al cargar.",
      });
    } finally {
      setLoading(false);
    }
  }, [callAdminApi]);

  useEffect(() => {
    setTodayISO(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
      }).format(new Date()),
    );

    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/admin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ action: "admin_session" }),
        });
        const data = await res.json();
        if (active && res.ok && data.ok && data.authenticated) {
          await loadExpedientes();
        }
      } catch {
        // Muestra login normalmente si falla la verificación inicial
      } finally {
        if (active) setCheckingSession(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [loadExpedientes]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwd = passwordInput.trim();
    if (!pwd) return;

    setLoading(true);
    setFeedback(null);
    try {
      await callAdminApi(
        { action: "admin_login", password: pwd },
        { ignoreUnauthorizedReset: true },
      );
      setPasswordInput("");
      await loadExpedientes();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "No se pudo iniciar sesión.",
      });
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ action: "admin_logout" }),
      });
    } finally {
      resetClientSession();
      setFeedback(null);
    }
  };

  const handleSaveDoc = async (expId: string, doc: AdminDoc) => {
    const key = `${expId}::${doc.docId}`;
    const draft = drafts[key] || {
      fechaVencimiento: doc.fechaVencimiento,
      estatusValidacion: doc.estatusValidacion,
    };

    setBusyKey(key);
    setFeedback(null);
    try {
      const data = await callAdminApi({
        action: "admin_update_doc",
        expedienteId: expId,
        docId: doc.docId,
        fechaVencimiento: draft.fechaVencimiento,
        estatusValidacion: draft.estatusValidacion,
      });

      const expiryChanged = draft.fechaVencimiento !== doc.fechaVencimiento;
      setExpedientes((prev) =>
        prev.map((exp) =>
          exp.id !== expId
            ? exp
            : {
                ...exp,
                estatus: String(data.expStatus || exp.estatus),
                docs: exp.docs.map((d) =>
                  d.docId !== doc.docId
                    ? d
                    : {
                        ...d,
                        fechaVencimiento: draft.fechaVencimiento,
                        estatusValidacion: draft.estatusValidacion,
                        ...(expiryChanged
                          ? { aviso30d: "", aviso7d: "", avisoVencido: "" }
                          : {}),
                      },
                ),
              },
        ),
      );
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      setFeedback({
        type: "ok",
        text: `Guardado "${doc.rubro}". Estatus del expediente: ${String(data.expStatus)}.`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "No se pudo guardar.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendReminder = async (exp: AdminExpediente) => {
    const key = `remind::${exp.id}`;
    const note = (reminderNotes[exp.id] || "").trim().slice(0, 500);

    setBusyKey(key);
    setFeedback(null);
    try {
      const docsToMention = exp.docs.filter((d) => {
        const days = getDaysUntil(d.fechaVencimiento, todayISO);
        return (
          d.estatusValidacion === "Rechazado" || (days !== null && days <= 30)
        );
      });

      await callAdminApi({
        action: "admin_send_reminder",
        expedienteId: exp.id,
        correo: exp.correo,
        razonSocial: exp.razonSocial,
        rfc: exp.rfc,
        nota: note,
        docs: docsToMention.length > 0 ? docsToMention : exp.docs,
      });

      setReminderOpenId(null);
      setReminderNotes((prev) => {
        const copy = { ...prev };
        delete copy[exp.id];
        return copy;
      });
      setFeedback({
        type: "ok",
        text: `Recordatorio enviado por correo a ${exp.correo} (con copia a contabilidad).`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error ? err.message : "No se pudo enviar el correo.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ type: "ok", text: "Enlace copiado al portapapeles." });
    } catch {
      setFeedback({
        type: "error",
        text: "No se pudo copiar automáticamente; selecciónalo y presiona Ctrl+C.",
      });
    }
  };

  const handleCreateNewInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey("create_invite");
    setFeedback(null);
    try {
      const data = await callAdminApi({
        action: "admin_create_invite",
        scope: "create",
        tipo: newInviteType,
        rfc: newInviteRfc.trim().toUpperCase(),
        correo: newInviteEmail.trim().toLowerCase(),
        ttlHours: newInviteTtl,
        note: newInviteNote.trim(),
      });
      const url = String(data.inviteUrl || "");
      setGeneratedLink({
        url,
        label: `Alta nueva · ${ENTITY_LABELS[newInviteType]}${data.rfc ? ` (${String(data.rfc)})` : ""}`,
        expiresAt: Number(data.expiresAt || 0),
      });
      setNewInviteRfc("");
      setNewInviteEmail("");
      setNewInviteNote("");
      setShowInviteForm(false);
      setShowInvitesTable(true);
      await loadExpedientes();
      setFeedback({
        type: "ok",
        text: "Enlace de alta generado. Cópialo ahora (no se almacena en Sheets).",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error ? err.message : "No se pudo crear el enlace.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateUpdateInvite = async (exp: AdminExpediente) => {
    const key = `upd_inv::${exp.id}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const data = await callAdminApi({
        action: "admin_create_invite",
        scope: "update",
        tipo: exp.tipo,
        expedienteId: exp.id,
        ttlHours: updateLinkTtl,
        note: `Actualización ${exp.rfc}`,
      });
      const url = String(data.inviteUrl || "");
      setGeneratedLink({
        url,
        label: `Actualización · ${exp.razonSocial} (${exp.rfc})`,
        expiresAt: Number(data.expiresAt || 0),
      });
      setUpdateLinkExpId(null);
      setShowInvitesTable(true);
      await loadExpedientes();
      setFeedback({
        type: "ok",
        text: `Enlace de actualización generado para ${exp.rfc}. Cópialo ahora.`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error ? err.message : "No se pudo crear el enlace.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeInvite = async (jti: string) => {
    if (
      !window.confirm(
        "¿Seguro que deseas revocar este enlace? Dejará de funcionar inmediatamente.",
      )
    ) {
      return;
    }
    const key = `revoke::${jti}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      await callAdminApi({ action: "admin_revoke_invite", jti });
      setInvites((prev) =>
        prev.map((inv) =>
          inv.jti === jti ? { ...inv, status: "Revocada" } : inv,
        ),
      );
      setFeedback({ type: "ok", text: "Enlace revocado correctamente." });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "No se pudo revocar.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetExpedienteStatus = async (
    exp: AdminExpediente,
    mode: "baja" | "reactivar",
  ) => {
    const cleanReason = bajaReason.trim();
    if (mode === "baja" && cleanReason.length < 5) {
      setFeedback({
        type: "error",
        text: "Escribe un motivo de baja (mínimo 5 caracteres).",
      });
      return;
    }

    const confirmMsg =
      mode === "baja"
        ? `¿Dar de baja a ${exp.razonSocial} (${exp.rfc})?\n\nSe revocarán sus enlaces activos y dejará de recibir alertas. Los archivos en Drive se conservarán.`
        : `¿Reactivar el expediente de ${exp.razonSocial} (${exp.rfc})?`;
    if (!window.confirm(confirmMsg)) return;

    const key = `status::${exp.id}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const data = await callAdminApi({
        action: "admin_set_expediente_status",
        expedienteId: exp.id,
        mode,
        reason: mode === "baja" ? cleanReason : "",
      });
      setBajaOpenId(null);
      setBajaReason("");
      await loadExpedientes();
      setFeedback({
        type: "ok",
        text:
          mode === "baja"
            ? `Expediente dado de baja. Enlaces revocados: ${Number(data.revokedInvites || 0)}.`
            : "Expediente reactivado correctamente.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "No se pudo actualizar el estatus del expediente.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const activeExpedientes = useMemo(
    () => expedientes.filter((exp) => exp.estatus !== "Dado de baja"),
    [expedientes],
  );

  const stats = useMemo(() => {
    let pendingDocs = 0;
    let expiringSoon = 0;
    let expired = 0;

    for (const exp of activeExpedientes) {
      for (const d of exp.docs) {
        if (d.estatusValidacion === "Por validar") pendingDocs++;
        const days = getDaysUntil(d.fechaVencimiento, todayISO);
        if (days !== null) {
          if (days <= 0) expired++;
          else if (days <= 30) expiringSoon++;
        }
      }
    }
    return {
      total: activeExpedientes.length,
      pendingDocs,
      expiringSoon,
      expired,
    };
  }, [activeExpedientes, todayISO]);

  const filteredExpedientes = useMemo(() => {
    const q = search.toLowerCase().trim();
    return expedientes.filter((exp) => {
      if (!showInactive && exp.estatus === "Dado de baja") return false;
      if (typeFilter !== "all" && exp.tipo !== typeFilter) return false;
      if (
        q &&
        !exp.razonSocial.toLowerCase().includes(q) &&
        !exp.rfc.toLowerCase().includes(q) &&
        !exp.correo.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (onlyAlerts) {
        if (exp.estatus === "Dado de baja") return false;
        const hasAlert = exp.docs.some((d) => {
          const days = getDaysUntil(d.fechaVencimiento, todayISO);
          return (
            d.estatusValidacion !== "Válido" || (days !== null && days <= 30)
          );
        });
        if (!hasAlert) return false;
      }
      return true;
    });
  }, [expedientes, showInactive, search, typeFilter, onlyAlerts, todayISO]);

  if (checkingSession) {
    return (
      <main className="mx-auto max-w-md p-8 pt-20 text-center text-sm text-black">
        Verificando sesión...
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="mx-auto max-w-md p-8 pt-20">
        <form
          onSubmit={handleLogin}
          className="rounded-md border border-slate-200 bg-white p-6 shadow-sm"
        >
          <h1 className="text-xl font-bold text-slate-900">
            Modo Administrador
          </h1>
          <p className="mt-1 text-xs text-black">
            Ingresa la contraseña de contabilidad para gestionar expedientes y
            vigencias.
          </p>
          <input
            type="password"
            required
            autoComplete="current-password"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="Contraseña de administrador"
            className="mt-4 w-full rounded-none border border-neutral-400 px-3 py-2 text-sm"
          />
          {feedback?.type === "error" && (
            <p className="mt-2 text-xs text-red-600">{feedback.text}</p>
          )}
          <button
            type="submit"
            disabled={loading}
            className="mt-4 w-full rounded-none bg-slate-900 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {loading ? "Verificando..." : "Entrar al panel"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full p-6 lg:max-w-6xl">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Panel de Administración de Expedientes
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={loadExpedientes}
            disabled={loading}
            className="rounded-none border border-neutral-400 bg-white px-3 py-2 text-xs font-medium text-black hover:bg-yellow-300"
          >
            {loading ? "Actualizando..." : "Recargar lista"}
          </button>
          <button
            type="button"
            onClick={() => setShowInviteForm((v) => !v)}
            className="rounded-none bg-black px-3 py-2 text-xs font-medium text-white hover:bg-green-600"
          >
            {showInviteForm ? "Cerrar invitación" : "+ Generar Invitación"}
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-none border border-neutral-400 bg-white px-3 py-2 text-xs font-medium text-black hover:bg-red-800 hover:text-white"
          >
            Cerrar sesión
          </button>
        </div>
      </header>

      {/* KPIs (solo expedientes activos) */}
      <section className="mt-5 grid gap-3 sm:grid-cols-2 md:grid-cols-4">
        <div className="rounded-md border border-slate-200 bg-white p-4">
          <p className="text-xs text-black">Total de Expedientes</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {stats.total}
          </p>
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-4">
          <p className="text-xs text-black">Documentos por validar</p>
          <p className="mt-1 text-2xl font-bold text-amber-600">
            {stats.pendingDocs}
          </p>
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-4">
          <p className="text-xs text-black">Por vencer (≤ 30 días)</p>
          <p className="mt-1 text-2xl font-bold text-orange-600">
            {stats.expiringSoon}
          </p>
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-4">
          <p className="text-xs text-black">Documentos vencidos</p>
          <p className="mt-1 text-2xl font-bold text-red-600">
            {stats.expired}
          </p>
        </div>
      </section>

      {feedback && (
        <div
          className={`mt-4 rounded-none border p-3 text-xs ${
            feedback.type === "ok"
              ? "border-green-600 bg-green-600 text-white"
              : "border-red-600 bg-red-600 text-white"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {generatedLink && (
        <section className="mt-4 rounded-md border border-slate-900 bg-slate-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-900">
              {generatedLink.label} — Expira:{" "}
              {new Intl.DateTimeFormat("es-MX", {
                timeZone: "America/Mexico_City",
                dateStyle: "medium",
                timeStyle: "short",
              }).format(new Date(generatedLink.expiresAt * 1000))}
            </p>
            <button
              type="button"
              onClick={() => setGeneratedLink(null)}
              className="text-xs text-black underline"
            >
              Ocultar
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              readOnly
              value={generatedLink.url}
              onFocus={(e) => e.target.select()}
              className="min-w-[260px] flex-1 rounded-none border border-neutral-400 bg-white px-3 py-1.5 font-mono text-xs"
            />
            <button
              type="button"
              onClick={() => void copyText(generatedLink.url)}
              className="rounded-none bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-green-600 disabled:opacity-50"
            >
              Copiar enlace
            </button>
          </div>
          <p className="mt-1 text-[11px] text-black">
            Por seguridad este enlace es único y no se guarda; cópialo
            ahora. Si lo pierdes, revócalo en la lista inferior y genera uno
            nuevo.
          </p>
        </section>
      )}

      {showInviteForm && (
        <form
          onSubmit={handleCreateNewInvite}
          className="mt-4 grid gap-3 rounded-md border border-neutral-400 bg-white p-4 md:grid-cols-5"
        >
          <p className="text-xs font-semibold text-black md:col-span-5">
            Generar enlace de alta nueva:
          </p>
          <select
            value={newInviteType}
            onChange={(e) => setNewInviteType(e.target.value as EntityType)}
            className="rounded-none border border-neutral-400 px-2 py-1.5 text-xs"
          >
            {(Object.keys(ENTITY_LABELS) as EntityType[]).map((key) => (
              <option key={key} value={key}>
                {ENTITY_LABELS[key]}
              </option>
            ))}
          </select>
          <input
            value={newInviteRfc}
            onChange={(e) => setNewInviteRfc(e.target.value.toUpperCase())}
            placeholder="RFC opcional (recomendado)"
            maxLength={13}
            className="rounded-none border border-neutral-400 px-2 py-1.5 text-xs uppercase"
          />
          <input
            type="email"
            value={newInviteEmail}
            onChange={(e) => setNewInviteEmail(e.target.value)}
            placeholder="Correo opcional"
            className="rounded-none border border-neutral-400 px-2 py-1.5 text-xs"
          />
          <select
            value={newInviteTtl}
            onChange={(e) => setNewInviteTtl(Number(e.target.value))}
            className="rounded-none border border-neutral-400 px-2 py-1.5 text-xs"
          >
            <option value={24}>Expira en 24 horas</option>
            <option value={72}>Expira en 3 días</option>
            <option value={168}>Expira en 7 días</option>
            <option value={336}>Expira en 14 días</option>
            <option value={720}>Expira en 30 días</option>
          </select>
          <button
            type="submit"
            disabled={busyKey === "create_invite"}
            className="rounded-none bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {busyKey === "create_invite" ? "Generando..." : "Generar enlace"}
          </button>
          <input
            value={newInviteNote}
            onChange={(e) => setNewInviteNote(e.target.value)}
            placeholder="Nota interna opcional (ej. Proveedor papelería)"
            maxLength={200}
            className="rounded-none border border-neutral-400 px-2 py-1.5 text-xs md:col-span-5"
          />
        </form>
      )}

      {/* Filtros */}
      <section className="mt-5 flex flex-wrap items-center gap-3 rounded-md border border-slate-200 bg-white p-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por RFC, Razón Social o correo..."
          className="min-w-[240px] flex-1 rounded-md border border-neutral-400 px-3 py-1.5 text-sm"
        />
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-md border border-neutral-400 px-3 py-1.5 text-sm"
        >
          <option value="all">Todos los tipos</option>
          {(Object.keys(ENTITY_LABELS) as EntityType[]).map((key) => (
            <option key={key} value={key}>
              {ENTITY_LABELS[key]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-xs font-medium text-black">
          <input
            type="checkbox"
            checked={onlyAlerts}
            onChange={(e) => setOnlyAlerts(e.target.checked)}
          />
          Solo pendientes o por vencer
        </label>
        <label className="flex items-center gap-2 text-xs font-medium text-black">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
          />
          Mostrar dados de baja
        </label>
      </section>

      {/* Lista de expedientes */}
      <section className="mt-4 space-y-3">
        {filteredExpedientes.length === 0 && (
          <div className="rounded-md border border-slate-200 bg-white p-8 text-center text-sm text-black">
            No se encontraron expedientes con los filtros actuales.
          </div>
        )}

        {filteredExpedientes.map((exp) => {
          const isOpen = expandedId === exp.id;
          const isInactive = exp.estatus === "Dado de baja";
          const folderHref = safeDriveUrl(exp.driveFolderUrl);
          const currentNote = reminderNotes[exp.id] || "";
          const badgeColor =
            exp.estatus === "Aprobado"
              ? "bg-lime-700 text-white"
              : exp.estatus === "Con alertas"
                ? "bg-red-800 text-white"
                : isInactive
                  ? "bg-neutral-200 text-neutral-700"
                  : "bg-amber-100 text-black";

          return (
            <div
              key={exp.id}
              className="overflow-hidden rounded-md border border-slate-200 bg-white"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? null : exp.id)}
                  className="text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">
                      {exp.razonSocial}
                    </span>
                    <span className="border px-2 py-0.5 font-mono text-xs text-black">
                      RFC: {exp.rfc}
                    </span>
                    <span
                      className={`border px-2 py-0.5 text-[11px] font-medium ${badgeColor}`}
                    >
                      {exp.estatus}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-bold text-black">
                    {ENTITY_LABELS[exp.tipo as EntityType] || exp.tipo}
                  </p>
                  <p className="mt-1 text-xs text-black">
                    {exp.correo} · {exp.docs.length} documento(s) · Última
                    actualización: {exp.fechaActualizacion}
                  </p>
                  {isInactive && exp.bajaMotivo && (
                    <p className="mt-1 text-xs text-neutral-600">
                      Baja ({exp.bajaFecha || "registrada"}): {exp.bajaMotivo}
                    </p>
                  )}
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  {folderHref ? (
                    <a
                      href={folderHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-none border border-neutral-400 px-3 py-1.5 text-xs font-medium text-black hover:bg-green-600 hover:text-white"
                    >
                      Carpeta Drive ↗
                    </a>
                  ) : (
                    <span className="rounded-none border border-neutral-300 px-3 py-1.5 text-xs text-neutral-500">
                      Enlace no válido
                    </span>
                  )}
                  {!isInactive && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setReminderOpenId(
                            reminderOpenId === exp.id ? null : exp.id,
                          )
                        }
                        className="bg-black px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-500"
                      >
                        Enviar correo
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setUpdateLinkExpId(
                            updateLinkExpId === exp.id ? null : exp.id,
                          )
                        }
                        className="rounded-none border border-neutral-400 bg-white px-3 py-1.5 text-xs font-medium text-black hover:bg-green-600 hover:text-white"
                      >
                        + Generar enlace de actualización
                      </button>
                    </>
                  )}
                  {isInactive ? (
                    <button
                      type="button"
                      disabled={busyKey === `status::${exp.id}`}
                      onClick={() =>
                        void handleSetExpedienteStatus(exp, "reactivar")
                      }
                      className="rounded-none border border-slate-900 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-900 hover:text-white disabled:opacity-50"
                    >
                      Reactivar
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setBajaOpenId(bajaOpenId === exp.id ? null : exp.id);
                        setBajaReason("");
                      }}
                      className="rounded-none border border-red-800 bg-white px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-800 hover:text-white"
                    >
                      Dar de baja
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : exp.id)}
                    className="px-2 py-1.5 text-xs text-black hover:bg-black hover:text-white"
                  >
                    {isOpen ? "Ocultar ▲" : "Ver documentos ▼"}
                  </button>
                </div>
              </div>

              {updateLinkExpId === exp.id && !isInactive && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 p-4">
                  <span className="text-xs font-medium text-black">
                    Generar enlace único para actualizar{" "}
                    <strong>{exp.rfc}</strong>:
                  </span>
                  <select
                    value={updateLinkTtl}
                    onChange={(e) => setUpdateLinkTtl(Number(e.target.value))}
                    className="rounded-none border border-neutral-400 bg-white px-2 py-1 text-xs"
                  >
                    <option value={24}>24 horas</option>
                    <option value={72}>3 días</option>
                    <option value={168}>7 días</option>
                    <option value={336}>14 días</option>
                  </select>
                  <button
                    type="button"
                    disabled={busyKey === `upd_inv::${exp.id}`}
                    onClick={() => handleCreateUpdateInvite(exp)}
                    className="rounded-none bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {busyKey === `upd_inv::${exp.id}`
                      ? "Generando..."
                      : "Generar y ver enlace"}
                  </button>
                </div>
              )}

              {bajaOpenId === exp.id && !isInactive && (
                <div className="flex flex-wrap items-center gap-2 border-t border-red-200 bg-red-50 p-4">
                  <input
                    value={bajaReason}
                    onChange={(e) => setBajaReason(e.target.value)}
                    maxLength={200}
                    placeholder="Motivo de la baja (ej. Fin de contrato / término de relación)"
                    className="min-w-[260px] flex-1 rounded-none border border-neutral-400 bg-white px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busyKey === `status::${exp.id}`}
                    onClick={() => void handleSetExpedienteStatus(exp, "baja")}
                    className="rounded-none bg-red-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-900 disabled:opacity-50"
                  >
                    {busyKey === `status::${exp.id}`
                      ? "Procesando..."
                      : "Confirmar baja"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBajaOpenId(null);
                      setBajaReason("");
                    }}
                    className="rounded-none border border-neutral-400 bg-white px-3 py-1.5 text-xs text-black"
                  >
                    Cancelar
                  </button>
                </div>
              )}

              {reminderOpenId === exp.id && !isInactive && (
                <div className="bg-stone-300/50 p-4">
                  <p className="text-xs font-medium text-black">
                    Enviar recordatorio a <strong>{exp.correo}</strong> (se
                    incluirán documentos rechazados o próximos a vencer):
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <input
                      maxLength={500}
                      value={currentNote}
                      onChange={(e) =>
                        setReminderNotes((prev) => ({
                          ...prev,
                          [exp.id]: e.target.value,
                        }))
                      }
                      placeholder="Nota opcional (ej. Favor de subir CSF del mes actual)"
                      className="min-w-[260px] flex-1 rounded-none border border-neutral-400 bg-white px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyKey === `remind::${exp.id}`}
                      onClick={() => handleSendReminder(exp)}
                      className="rounded-none bg-blue-500 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 hover:bg-blue-800"
                    >
                      {busyKey === `remind::${exp.id}`
                        ? "Enviando..."
                        : "Confirmar envío"}
                    </button>
                  </div>
                  <p className="mt-1 text-[10px] text-black">
                    {currentNote.length}/500 caracteres
                  </p>
                </div>
              )}

              {isOpen && (
                <div className="overflow-x-auto border-t border-slate-100">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2">Documento</th>
                        <th className="px-4 py-2">Emisión</th>
                        <th className="px-4 py-2">Vencimiento</th>
                        <th className="px-4 py-2">Validación</th>
                        <th className="px-4 py-2">Avisos enviados</th>
                        <th className="px-4 py-2 text-right">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {exp.docs.map((doc) => {
                        const key = `${exp.id}::${doc.docId}`;
                        const draft = drafts[key] || {
                          fechaVencimiento: doc.fechaVencimiento,
                          estatusValidacion: doc.estatusValidacion,
                        };
                        const isDirty =
                          draft.fechaVencimiento !== doc.fechaVencimiento ||
                          draft.estatusValidacion !== doc.estatusValidacion;

                        const days = getDaysUntil(
                          draft.fechaVencimiento,
                          todayISO,
                        );
                        const fileHref = safeDriveUrl(doc.archivoUrl);

                        return (
                          <tr key={doc.docId} className="hover:bg-slate-50/50">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-slate-900">
                                {doc.rubro}
                              </div>
                              {fileHref ? (
                                <a
                                  href={fileHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[11px] text-blue-600 hover:underline"
                                >
                                  {doc.archivoNombre} ↗
                                </a>
                              ) : (
                                <span className="text-[11px] text-neutral-500">
                                  {doc.archivoNombre} (enlace bloqueado)
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600">
                              {doc.fechaEmision || "—"}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <input
                                  type="date"
                                  value={draft.fechaVencimiento}
                                  onChange={(e) =>
                                    setDrafts((prev) => ({
                                      ...prev,
                                      [key]: {
                                        ...draft,
                                        fechaVencimiento: e.target.value,
                                      },
                                    }))
                                  }
                                  className="rounded border border-neutral-400 px-2 py-1 text-xs"
                                />
                                {days !== null && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                      days <= 0
                                        ? "bg-red-600 text-white"
                                        : days <= 30
                                          ? "bg-orange-600 text-white"
                                          : "border border-green-600 bg-green-600 text-white"
                                    }`}
                                  >
                                    {days <= 0 ? "Vencido" : `${days}d`}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-2.5">
                              <select
                                value={draft.estatusValidacion}
                                onChange={(e) =>
                                  setDrafts((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...draft,
                                      estatusValidacion: e.target.value,
                                    },
                                  }))
                                }
                                className="rounded border border-neutral-400 px-2 py-1 text-xs"
                              >
                                <option value="Por validar">Por validar</option>
                                <option value="Válido">Válido</option>
                                <option value="Rechazado">Rechazado</option>
                              </select>
                            </td>
                            <td className="px-4 py-2.5 text-[11px] text-black">
                              {[
                                doc.aviso30d ? `30d (${doc.aviso30d})` : "",
                                doc.aviso7d ? `7d (${doc.aviso7d})` : "",
                                doc.avisoVencido
                                  ? `Venc (${doc.avisoVencido})`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" · ") || "Ninguno"}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                disabled={!isDirty || busyKey === key}
                                onClick={() => handleSaveDoc(exp.id, doc)}
                                className="rounded-md bg-slate-900 px-3 py-1 text-xs font-medium text-white disabled:opacity-30"
                              >
                                {busyKey === key ? "..." : "Guardar"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </section>

      <section className="mt-6 rounded-md border border-slate-200 bg-white">
        <button
          type="button"
          onClick={() => setShowInvitesTable((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-900"
        >
          <span>Invitaciones generadas ({invites.length})</span>
          <span>{showInvitesTable ? "Ocultar ▲" : "Mostrar ▼"}</span>
        </button>
        {showInvitesTable && (
          <div className="overflow-x-auto border-t border-slate-100">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2">Alcance</th>
                  <th className="px-4 py-2">Tipo</th>
                  <th className="px-4 py-2">RFC / Correo</th>
                  <th className="px-4 py-2">Expira</th>
                  <th className="px-4 py-2">Estatus</th>
                  <th className="px-4 py-2">Cargas</th>
                  <th className="px-4 py-2 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invites.length === 0 && (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-4 text-center text-black"
                    >
                      Aún no se han generado invitaciones.
                    </td>
                  </tr>
                )}
                {invites.map((inv) => {
                  const statusStyle =
                    inv.status === "Activa" || inv.status === "En uso"
                      ? "bg-yellow-300 text-black"
                      : inv.status === "Completada"
                        ? "bg-green-800 text-white"
                        : "bg-red-800 text-white";
                  const canRevoke =
                    inv.status === "Activa" || inv.status === "En uso";
                  return (
                    <tr key={inv.jti}>
                      <td className="px-4 py-2 font-medium text-black">
                        {inv.scope === "update"
                          ? "Actualización"
                          : "Alta nueva"}
                      </td>
                      <td className="px-4 py-2 text-black">
                        {ENTITY_LABELS[inv.tipo as EntityType] || inv.tipo}
                      </td>
                      <td className="px-4 py-2 text-black">
                        <div className="font-mono">{inv.rfc || "Libre"}</div>
                        {inv.correo && (
                          <div className="text-[11px] text-neutral-600">
                            {inv.correo}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2 text-black">
                        {inv.expiresLabel}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-semibold ${statusStyle}`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-black">
                        {inv.uploadCount}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {canRevoke ? (
                          <button
                            type="button"
                            disabled={busyKey === `revoke::${inv.jti}`}
                            onClick={() => handleRevokeInvite(inv.jti)}
                            className="rounded-none border border-red-800 px-2.5 py-1 text-[11px] font-medium text-red-800 hover:bg-red-800 hover:text-white disabled:opacity-40"
                          >
                            Revocar
                          </button>
                        ) : (
                          <span className="text-[11px] text-neutral-400">
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
