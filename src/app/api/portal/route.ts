import { NextRequest, NextResponse } from "next/server";

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;
const APPS_SCRIPT_SECRET = process.env.APPS_SCRIPT_SECRET;

export async function POST(req: NextRequest) {
  if (!APPS_SCRIPT_URL || !APPS_SCRIPT_SECRET) {
    return NextResponse.json(
      { ok: false, error: "Faltan variables de entorno de Apps Script." },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    const allowedActions = new Set(["init", "upload_file", "finalize"]);

    if (!allowedActions.has(body?.action)) {
      return NextResponse.json(
        { ok: false, error: "Acción no permitida." },
        { status: 400 }
      );
    }

    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        ...body,
        secret: APPS_SCRIPT_SECRET,
      }),
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Apps Script no devolvió JSON. Verifica que el despliegue tenga acceso para 'Cualquier persona'.",
        },
        { status: 502 }
      );
    }

    return NextResponse.json(parsed, { status: parsed.ok ? 200 : 400 });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Error de conexión.",
      },
      { status: 500 }
    );
  }
}