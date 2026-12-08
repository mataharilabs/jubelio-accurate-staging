"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import { canMaintainMaster } from "@/lib/auth/permissions";
import { rp } from "@/lib/format";

type Lookup = {
  found: boolean;
  channel?: string;
  storeName?: string;
  net?: number;
  cancelled?: boolean;
  paidVia?: "settlement" | "manual" | null;
  unpaid?: boolean;
};

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusText(lookup: Lookup | null): string {
  if (!lookup?.found) return "";
  if (lookup.cancelled) return "Dibatalkan";
  if (lookup.paidVia === "settlement") return "Sudah ada settlement";
  if (lookup.paidVia === "manual") return "Sudah lunas (manual)";
  if (lookup.unpaid) return "Belum ada pembayaran";
  if ((lookup.net ?? 0) === 0) return "Lunas (revenue nol)";
  return "";
}

export function PaymentEntry({ onSaved }: { onSaved?: () => void }) {
  const [canWrite, setCanWrite] = useState(false);
  const [noPesanan, setNoPesanan] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [paidAt, setPaidAt] = useState(today());
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ role?: string; permissions?: string[] }>("/api/auth/me").then((me) => {
      setCanWrite(canMaintainMaster(me.role ?? "", me.permissions ?? [], "fees.manage"));
    }).catch(() => setCanWrite(false));
  }, []);

  async function checkOrder(value = noPesanan) {
    const key = value.trim();
    if (!key) {
      setLookup(null);
      return;
    }
    const result = await api<Lookup>(`/api/fees/payments?noPesanan=${encodeURIComponent(key)}`);
    setLookup(result);
    if (result.found && result.net != null && amount === "") setAmount(String(result.net));
  }

  async function save() {
    if (!lookup?.found || lookup.cancelled) throw new Error("Nomor pesanan tidak bisa dicatat pembayarannya.");
    const nominal = Number(amount);
    if (!Number.isFinite(nominal)) throw new Error("Isi nominal.");
    await api("/api/fees/payments", {
      method: "POST",
      body: JSON.stringify({
        source: "manual",
        rows: [{ noPesanan: noPesanan.trim(), paidAt, amountRp: nominal, method, note }],
      }),
    });
    setNoPesanan("");
    setLookup(null);
    setAmount("");
    setMethod("");
    setNote("");
    reportedOk("Settlement manual disimpan.");
    onSaved?.();
  }

  return (
    <div>
      <p className="small mut">Untuk pesanan di luar marketplace, atau pesanan mana pun yang tidak punya file settlement. Nominal yang dicatat bukan biaya dan tidak mengurangi profit. Menyimpan lagi untuk pesanan yang sama mengganti catatan sebelumnya.</p>
      {error ? <div className="warnbox">{error}</div> : null}
      {canWrite ? (
        <div className="grid g2 mt">
          <div className="f"><label>No pesanan</label>
            <input value={noPesanan} onChange={(event) => setNoPesanan(event.target.value)} onBlur={() => checkOrder().catch((err: Error) => setError(reported(err)))} />
            {lookup ? <div className="small mut">{lookup.found ? `${lookup.channel || "—"} · ${lookup.storeName || "—"} · revenue ${rp(lookup.net ?? 0)} · ${statusText(lookup)}` : "Tidak ditemukan"}</div> : null}
          </div>
          <div className="f"><label>Tanggal bayar</label><input type="date" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} /></div>
          <div className="f"><label>Nominal</label><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></div>
          <div className="f"><label>Metode</label><input value={method} onChange={(event) => setMethod(event.target.value)} placeholder="Transfer, tunai, …" /></div>
          <div className="f"><label>Catatan</label><input value={note} onChange={(event) => setNote(event.target.value)} /></div>
          <div className="f"><label>&nbsp;</label>
            <ActionButton className="btn pri" onClick={() => save().catch((err: Error) => setError(reported(err, "Gagal menyimpan.")))}>Simpan settlement</ActionButton>
          </div>
        </div>
      ) : <p className="small mut">Mencatat settlement hanya untuk yang punya izin kelola biaya.</p>}
    </div>
  );
}
