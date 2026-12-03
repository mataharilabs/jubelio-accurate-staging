import { NextResponse } from "next/server";
import { listUsers, recordAudit } from "@/lib/access/store";
import { deleteCalculatorScenario, listCalculatorScenarios, saveCalculatorScenario } from "@/lib/calculator/service";
import { ADMIN_ROLE, SUPER_ADMIN_ROLE } from "@/lib/auth/permissions";
import type { Session } from "@/lib/auth/session";
import { fail, requirePermission } from "@/lib/http";
import { clampPageSize } from "@/lib/page-size";

async function scenarioAccess(session: Session): Promise<{ actor: string; allowAny: boolean }> {
  const users = await listUsers().catch(() => []);
  const role = users.find((user) => user.email.toLowerCase() === session.email.toLowerCase())?.roleName ?? "";
  return { actor: session.email, allowAny: role === SUPER_ADMIN_ROLE || role === ADMIN_ROLE };
}

export async function GET(request: Request) {
  try {
    const session = await requirePermission("dashboard.view");
    const access = await scenarioAccess(session);
    const url = new URL(request.url);
    const pageSize = clampPageSize(url.searchParams.get("pageSize"), 25);
    const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
    const result = await listCalculatorScenarios(page * pageSize, pageSize, access, q);
    return NextResponse.json({ ...result, page, pageSize });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission("dashboard.view");
    const body = await request.json() as { name?: string; sku?: string; input?: unknown; mode?: string; id?: string };
    const id = await saveCalculatorScenario({
      name: body.name ?? "",
      sku: body.sku ?? "",
      payload: body.input,
      actor: session.email,
      mode: body.mode === "update" ? "update" : "create",
      id: body.id ?? null,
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
    const access = await scenarioAccess(session);
    const body = await request.json() as { id?: string };
    const id = body.id ?? "";
    await deleteCalculatorScenario(id, access.actor, access.allowAny);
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
