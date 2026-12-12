-- AJ-35: cancel/retur ke Accurate sesuai SOP. Additive only: replaces public.sync_accurate_action.
-- Does not change tables, does not touch public.batches or public.sales_lines, and does not update
-- order or sync rows. Queue membership (synced_at is null or content_updated_at > synced_at) is unchanged,
-- so the Oct–Nov orders already marked done (manual mark 4 Dec / 8 Dec) do NOT come back into the queue.
--
-- What changes: a CANCELED/RETURNED order no longer depends on p_ever_synced. Invoices are also created
-- outside the app (Finance / manual mark), so the app looks the invoice up in Accurate at sync time and
-- marks "Tidak ada faktur di Accurate" when it is missing. Labels:
--   cancel, before tutup buku  -> 'Hapus penjualan'
--   cancel, after tutup buku   -> 'Tidak diproses otomatis' (Abaikan only)
--   retur,  before tutup buku  -> 'Hapus penjualan'
--   retur,  after tutup buku   -> 'Buat Retur penjualan'
-- 'Tidak dikirim (cancel/retur sebelum sync)' is no longer returned.
--
-- public.sync_queue(jsonb) (0029) calls this function for the action filter and the action sort, so it
-- picks up the new labels without being replaced. Signature, volatility and grants stay the same.
-- Must stay aligned with accurateIntent (src/lib/domain/phase3.ts) and sqlAccurateAction
-- (src/lib/domain/sync-queue.ts); the parity test covers both.
--
-- Apply by hand in the Supabase SQL Editor before merging:
--   1. Paste this file and run it.
--   2. Confirm: select public.sync_accurate_action('CANCELED', false, date '2026-12-09', date '2026-09-30', false);
--      -> 'Hapus penjualan'

create or replace function public.sync_accurate_action(
  p_status text,
  p_ever_synced boolean,
  p_order_day date,
  p_ppn date,
  p_loss_sibling boolean
)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select case
    when upper(btrim(coalesce(p_status, ''))) in ('CANCELED', 'CANCELLED', 'CANCEL')
      and p_ppn is not null and p_order_day is not null and p_order_day <= p_ppn
      then 'Tidak diproses otomatis'
    when upper(btrim(coalesce(p_status, ''))) in ('CANCELED', 'CANCELLED', 'CANCEL')
      then 'Hapus penjualan'
    when upper(btrim(coalesce(p_status, ''))) = 'RETURNED'
      and p_ppn is not null and p_order_day is not null and p_order_day <= p_ppn
      then 'Buat Retur penjualan'
    when upper(btrim(coalesce(p_status, ''))) = 'RETURNED'
      then 'Hapus penjualan'
    when not coalesce(p_ever_synced, false) and coalesce(p_loss_sibling, false)
      then 'Buat penjualan (Barang Hilang)'
    when not coalesce(p_ever_synced, false)
      then 'Buat penjualan'
    else 'Ubah penjualan'
  end;
$$;

revoke all on function public.sync_accurate_action(text, boolean, date, date, boolean) from public, anon, authenticated;
grant execute on function public.sync_accurate_action(text, boolean, date, date, boolean) to service_role;
