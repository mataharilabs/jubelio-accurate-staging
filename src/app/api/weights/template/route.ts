import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { groupBundles } from "@/lib/domain/bundle-weight";
import { bundleDataWorkbook, bundleTemplateWorkbook } from "@/lib/domain/bundle-template";
import { contentDisposition } from "@/lib/export/files";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("weights.manage");
    const data = new URL(request.url).searchParams.get("data") === "1";
    const buffer = data ? bundleDataWorkbook(await currentBundles()) : bundleTemplateWorkbook();
    const filename = data ? "bobot-bundle.xlsx" : "template-bobot-bundle.xlsx";
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition(filename),
      },
    });
  } catch (error) {
    return fail(error);
  }
}

async function currentBundles() {
  const store = await getStore();
  const components = await store.listBundleComponents().catch(() => []);
  return groupBundles(components);
}
