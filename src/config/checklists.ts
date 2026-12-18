export type EntityType =
  | "proveedores_pm"
  | "proveedores_pf"
  | "donantes"
  | "colaboradores";

export type DateInputMode =
  | "emission_90d" // Pide fecha de emisión; calcula vencimiento automático (+90 días)
  | "year_only" // Pide solo año de vigencia (INE) -> guarda YYYY-12-31
  | "optional_expiry" // Permite elegir "Indefinido" o fecha límite (Poder notarial)
  | "exact_expiry" // Pide fecha exacta de vencimiento (Pasaporte / pólizas)
  | "none"; // Sin vigencia (Acta constitutiva, CURP, Carátula bancaria)

export interface PortalDocConfig {
  id: string;
  label: string;
  helper: string;
  required: boolean;
  dateMode: DateInputMode;
}

export const ENTITY_LABELS: Record<EntityType, string> = {
  proveedores_pm: "Proveedor Persona Moral",
  proveedores_pf: "Proveedor Persona Física",
  donantes: "Donante",
  colaboradores: "Colaborador",
};

export const PORTAL_CHECKLISTS: Record<EntityType, PortalDocConfig[]> = {
  proveedores_pm: [
    {
      id: "csf",
      label: "Constancia de Situación Fiscal (CSF)",
      helper:
        "Antigüedad máxima de 3 meses. Captura la fecha de emisión del SAT.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "opinion_32d",
      label: "Opinión de Cumplimiento (32-D)",
      helper: "En sentido positivo, antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "comprobante_domicilio",
      label: "Comprobante de Domicilio",
      helper: "Luz, agua o teléfono con antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "ine_rep_legal",
      label: "Identificación Oficial del Representante Legal (INE)",
      helper: "Indica el año de vigencia impreso en la credencial.",
      required: true,
      dateMode: "year_only",
    },
    {
      id: "poder_notarial",
      label: "Poder Notarial del Representante Legal",
      helper: "Indica si el poder tiene vigencia indefinida o fecha límite.",
      required: true,
      dateMode: "optional_expiry",
    },
    {
      id: "acta_constitutiva",
      label: "Acta Constitutiva (con sello RPPC)",
      helper: "Documento permanente, no requiere vigencia.",
      required: true,
      dateMode: "none",
    },
    {
      id: "caratula_bancaria",
      label: "Carátula de Estado de Cuenta (CLABE)",
      helper: "Visible razón social y CLABE de 18 dígitos.",
      required: true,
      dateMode: "none",
    },
  ],
  proveedores_pf: [
    {
      id: "csf",
      label: "Constancia de Situación Fiscal (CSF)",
      helper: "Captura la fecha de emisión que aparece en la primera página.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "opinion_32d",
      label: "Opinión de Cumplimiento (32-D)",
      helper: "En sentido positivo, antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "ine",
      label: "Identificación Oficial (INE)",
      helper: "Selecciona el año de vigencia impreso en la credencial.",
      required: true,
      dateMode: "year_only",
    },
    {
      id: "curp",
      label: "CURP Certificada",
      helper: "Documento permanente.",
      required: true,
      dateMode: "none",
    },
    {
      id: "comprobante_domicilio",
      label: "Comprobante de Domicilio",
      helper: "Antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "caratula_bancaria",
      label: "Carátula Bancaria (CLABE)",
      helper: "Visible titular y CLABE de 18 dígitos.",
      required: true,
      dateMode: "none",
    },
  ],
  donantes: [
    {
      id: "csf",
      label: "Constancia de Situación Fiscal (CSF)",
      helper: "Antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "ine",
      label: "Identificación Oficial Vigente",
      helper: "Año de vigencia de la INE.",
      required: true,
      dateMode: "year_only",
    },
    {
      id: "comprobante_domicilio",
      label: "Comprobante de Domicilio",
      helper: "Antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
  ],
  colaboradores: [
    {
      id: "ine",
      label: "Identificación Oficial (INE)",
      helper: "Año de vigencia impreso en la credencial.",
      required: true,
      dateMode: "year_only",
    },
    {
      id: "curp",
      label: "CURP",
      helper: "Documento permanente.",
      required: true,
      dateMode: "none",
    },
    {
      id: "csf",
      label: "Constancia de Situación Fiscal (CSF)",
      helper: "Antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
    {
      id: "comprobante_domicilio",
      label: "Comprobante de Domicilio",
      helper: "Antigüedad máxima de 3 meses.",
      required: true,
      dateMode: "emission_90d",
    },
  ],
};
export function findDocConfig(tipo: EntityType, docId: string) {
  return PORTAL_CHECKLISTS[tipo].find((doc) => doc.id === docId) ?? null;
}

export const DOC_LABEL_FALLBACK: Record<string, string> = Object.values(
  PORTAL_CHECKLISTS,
)
  .flat()
  .reduce<Record<string, string>>((acc, doc) => {
    if (!acc[doc.id]) acc[doc.id] = doc.label;
    return acc;
  }, {});
