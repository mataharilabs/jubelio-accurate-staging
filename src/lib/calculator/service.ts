import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { decideScenarioSave } from "@/lib/calculator/scenario-save";
import { calculatorInputFromUnknown, parseCalculatorHistory, type CalculatorHistory, type CalculatorInput } from "@/lib/domain/profit-calculator";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

export type CalculatorProduct = { sku: string; name: string };

export type SavedScenario = {
  id: string;
  name: string;
  sku: string | null;
  payload: CalculatorInput;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  canDelete: boolean;
};

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function missingMigration(error: { message?: string; code?: string } | null): boolean {
  const text = error?.message ?? "";
  return error?.code === "PGRST202"
    || error?.code === "42883"
    || error?.code === "42P01"
    || error?.code === "PGRST205"
    || /calculator_history|calculator_scenarios|does not exist|schema cache/i.test(text);
}

function explain(error: { message?: string; code?: string } | null, action: string): never {
  if (missingMigration(error)) throw new AppError("Jalankan supabase/migrations/0025_calculator.sql di SQL Editor.");
  const message = error?.message ?? "";
  if (/invalid input syntax for type uuid/i.test(message)) throw new AppError("Skenario tidak ditemukan.");
  if (/Nama skenario|Data skenario|Skenario tidak ditemukan|boleh menghapus|Aksi tidak dikenal/.test(message)) {
    throw new AppError(message.replace(/^.*ERROR:\s*/, "").split("\n")[0]);
  }
  throw new AppError(message || `Gagal ${action}.`);
}

export async function searchCalculatorProducts(query: string): Promise<CalculatorProduct[]> {
  const q = query.trim().replace(/[\\%_,]/g, " ").replace(/\s+/g, " ").slice(0, 80);
  if (!q) return [];
  const { data, error } = await client()
    .from("products")
    .select("sku, name")
    .eq("active", true)
    .or(`sku.ilike.%${q}%,name.ilike.%${q}%`)
    .order("sku")
    .limit(20);
  if (error) explain(error, "mencari produk");
  return (data ?? []).map((row) => ({ sku: String(row.sku ?? ""), name: String(row.name ?? "") }));
}

export async function calculatorHistory(sku: string): Promise<CalculatorHistory> {
  const clean = sku.trim();
  if (!clean) throw new AppError("Pilih produk.");
  const { data, error } = await client().rpc("calculator_history", { p: { sku: clean } });
  if (error) explain(error, "membaca histori kalkulator");
  return parseCalculatorHistory(data);
}

export async function listCalculatorScenarios(offset: number, limit: number, access?: { actor: string; allowAny: boolean }, query = ""): Promise<{ rows: SavedScenario[]; total: number }> {
  const q = query.trim().slice(0, 80);
  const { data, error } = await client().rpc("calculator_scenarios", {
    p: { action: "list", offset: Math.max(0, offset), limit, q },
  });
  if (error) explain(error, "membaca skenario");
  const body = data && typeof data === "object" ? data as { rows?: unknown; total?: unknown } : {};
  const rows = Array.isArray(body.rows) ? body.rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const payload = calculatorInputFromUnknown(row.payload);
    const id = typeof row.id === "string" ? row.id : "";
    if (!id || !payload) return [];
    const createdBy = typeof row.createdBy === "string" ? row.createdBy : "";
    const canDelete = !access || access.allowAny || createdBy.toLowerCase() === access.actor.trim().toLowerCase();
    return [{
      id,
      name: typeof row.name === "string" ? row.name : "",
      sku: typeof row.sku === "string" && row.sku ? row.sku : null,
      payload,
      createdBy,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
      canDelete,
    }];
  }) : [];
  const total = typeof body.total === "number" ? body.total : Number(body.total ?? rows.length);
  return { rows, total: Number.isFinite(total) ? total : rows.length };
}

async function ownedNameMatches(actor: string, name: string): Promise<{ id: string }[]> {
  const { data, error } = await client()
    .from("calculator_scenarios")
    .select("id, name, created_by")
    .is("deleted_at", null)
    .ilike("created_by", actor.trim());
  if (error) explain(error, "membaca skenario");
  const wanted = name.trim().toLowerCase();
  return (data ?? []).flatMap((row) => {
    const rowName = String(row.name ?? "").trim().toLowerCase();
    const owner = String(row.created_by ?? "").trim().toLowerCase();
    if (rowName !== wanted || owner !== actor.trim().toLowerCase()) return [];
    const id = String(row.id ?? "");
    return id ? [{ id }] : [];
  });
}

export async function saveCalculatorScenario(input: {
  name: string;
  sku: string;
  payload: unknown;
  actor: string;
  mode?: "update" | "create";
  id?: string | null;
}): Promise<string> {
  const payload = calculatorInputFromUnknown(input.payload);
  if (!payload) throw new AppError("Data skenario tidak valid.");
  const name = input.name.trim();
  const mode = input.mode === "update" ? "update" : "create";
  const requestedId = input.id?.trim() || null;
  if (requestedId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedId)) {
    throw new AppError("Skenario tidak ditemukan.");
  }
  const sameName = name ? await ownedNameMatches(input.actor, name) : [];
  let loaded: { id: string; owned: boolean } | null = null;
  if (requestedId) {
    const { data, error } = await client()
      .from("calculator_scenarios")
      .select("id, created_by")
      .eq("id", requestedId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) explain(error, "membaca skenario");
    if (!data?.id) throw new AppError("Skenario tidak ditemukan.");
    loaded = {
      id: String(data.id),
      owned: String(data.created_by ?? "").trim().toLowerCase() === input.actor.trim().toLowerCase(),
    };
  }
  const decision = decideScenarioSave({ mode, name, loaded, sameName });
  if (decision.action === "reject") throw new AppError(decision.message);
  const saveId = decision.action === "update" ? decision.id : undefined;
  const { data, error } = await client().rpc("calculator_scenarios", {
    p: { action: "save", name, sku: input.sku.trim(), input: payload, actor: input.actor, id: saveId ?? "" },
  });
  if (error) explain(error, "menyimpan skenario");
  const id = data && typeof data === "object" ? String((data as { id?: string }).id ?? "") : "";
  if (!id) throw new AppError("Gagal menyimpan skenario.");
  return id;
}

export async function deleteCalculatorScenario(id: string, actor: string, allowAny = false): Promise<void> {
  if (!id.trim()) throw new AppError("Skenario tidak ditemukan.");
  const { error } = await client().rpc("calculator_scenarios", {
    p: { action: "delete", id, actor, allowAny: allowAny ? "true" : "false" },
  });
  if (error) explain(error, "menghapus skenario");
}
