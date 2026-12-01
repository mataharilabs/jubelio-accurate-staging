import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { deleteCalculatorScenario, listCalculatorScenarios, saveCalculatorScenario } from "@/lib/calculator/service";
import { fail, requirePermission } from "@/lib/http";
import { clampPageSize } from "@/lib/page-size";

export async function GET(request: Request) {
  try {
    await requirePermission("dashboard.view");
    const url = new URL(request.url);
    const pageSize = clampPageSize(url.searchParams.get("pageSize"), 25);
    const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
    const result = await listCalculatorScenarios(page * pageSize, pageSize);
    return NextResponse.json({ ...result, page, pageSize });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission("dashboard.view");
    const body = await request.json() as { name?: string; sku?: string; input?: unknown };
    const id = await saveCalculatorScenario({
      name: body.name ?? "",
      sku: body.sku ?? "",
      payload: body.input,
      actor: session.email,
    });
    await recordAudit({
      actorEmail: session.email,
      action: "calculator.save",
      entity: "calculator_scenario",
      entityId: id,
      before: null,
      after: { name: body.name ?? "", sku: body.sku ?? "" },
    });
    return NextResponse.json({ ok: true, id });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await requirePermission("dashboard.view");
    const body = await request.json() as { id?: string };
    const id = body.id ?? "";
    await deleteCalculatorScenario(id, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "calculator.delete",
      entity: "calculator_scenario",
      entityId: id,
      before: null,
      after: { id },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
