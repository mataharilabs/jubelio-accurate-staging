import type { Metadata } from "next";
import { isAllowedDatabaseId } from "@/lib/accurate/allowlist";
import { readAllowedDatabaseIds } from "@/lib/accurate/allowed-databases";
import { validDatabaseId } from "@/lib/accurate/database-id";
import { canManageAccurateSettings } from "@/lib/accurate/integration-access";
import { APP_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: "Integrasi Accurate",
  description: `Halaman pendaftaran ${APP_NAME} di Accurate. Hanya untuk admin internal AsiaCommerce.`,
};

export const dynamic = "force-dynamic";

const INTERNAL = "Aplikasi ini hanya untuk penggunaan internal AsiaCommerce.";

export default async function IntegrasiAccuratePage({
  searchParams,
}: {
  searchParams: Promise<{ databaseId?: string | string[] }>;
}) {
  const params = await searchParams;
  const raw = Array.isArray(params.databaseId) ? params.databaseId[0] : params.databaseId;
  const databaseId = validDatabaseId(raw);
  const admin = await canManageAccurateSettings();
  const allowed = admin && databaseId ? isAllowedDatabaseId(databaseId, await readAllowedDatabaseIds()) : false;

  if (!admin || !allowed || !databaseId) {
    return (
      <>
        <h1>Integrasi Accurate</h1>
        <p className="lede">{INTERNAL}</p>
        {admin ? <p>Database tidak diizinkan.</p> : null}
      </>
    );
  }

  return (
    <>
      <h1>Integrasi Accurate</h1>
      <p className="lede">{INTERNAL}</p>
      <section>
        <h2>Database</h2>
        <p>ID database dari tautan ini:</p>
        <p className="pub-id">{databaseId}</p>
        <p>Lanjutkan ke Koneksi Accurate untuk memeriksa koneksi. Halaman ini tidak menulis data ke Accurate.</p>
        <p><a className="btn pri" href={`/api/accurate/continue?databaseId=${databaseId}`}>Lanjutkan Integrasi</a></p>
      </section>
    </>
  );
}
