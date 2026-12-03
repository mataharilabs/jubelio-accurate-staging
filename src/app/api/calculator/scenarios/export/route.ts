import { NextResponse } from "next/server";
import { scenarioWorkbookBuffer, type ScenarioExportSource } from "@/lib/calculator/scenario-sheet";
import { contentDisposition } from "@/lib/export/files";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";

export async function POST(request: Request) {
  try {
    await requirePermission("dashboard.view");
    const body = await request.json() as { rows?: ScenarioExportSource[] };
    if (Array.isArray(body.rows) && body.rows.length > 200) {
      throw new AppError("Maksimal 200 skenario per export.");
    }
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const sources = rows.flatMap((row) => {
      if (!row || typeof row !== "object" || typeof row.name !== "string") return [];
      return [{ name: row.name, sku: typeof row.sku === "string" ? row.sku : null, payload: row.payload }];
    });
    if (!sources.length) throw new AppError("Pilih minimal satu skenario.");
    let buffer: Buffer;
    try {
      buffer = scenarioWorkbookBuffer(sources);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Tidak ada skenario yang bisa diekspor")) {
        throw new AppError(error.message);
      }
      throw error;
    }
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition("skenario-kalkulator.xlsx"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
