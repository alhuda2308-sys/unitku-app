"use client";

// ─────────────────────────────────────────────────────────────────────────────
// UnitKu — Modal EDIT KWITANSI
//
// Permintaan pemilik ("Kalo bisa dibuatkan edit kwitansi aja kak, biar kita yg
// ngisi nya"): perbaiki isi kwitansi langsung — keterangan/rincian item, periode
// sewa, nominal dibayar, tanggal diterima, dan biaya tambahan/catatan opsional
// (listrik, laundry, potongan diskon — nominal 0 = catatan, negatif = potongan).
//
// Simpan → PATCH /api/invoices/[id]: invoice diperbarui di database, pratinjau
// kwitansi diperbarui langsung, dan bila invoice LUNAS entri Buku Kas pasangannya
// (KM-AUTO-INV-<id>) ikut disinkronkan (nominal & tanggal) — kas & kwitansi
// selalu 100% sama tanpa duplikasi.
// ─────────────────────────────────────────────────────────────────────────────

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RupiahInput } from "./rupiah-input";
import { cn } from "@/lib/utils";
import { formatIDR, MONTH_NAMES } from "@/lib/kost-data";
import type { Invoice } from "@/lib/kost-invoices";
import type { CashEntry } from "@/lib/kost-cashflow";

interface KwitansiEditModalProps {
  invoice: Invoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Invoice terbaru hasil PATCH (bila disimpan) — parent memperbarui state */
  onSaved?: (invoice: Invoice, cash?: CashEntry) => void;
}

/** Label tanggal "29 Nov 2026" → "2026-11-29" (input type=date); "" bila tak terbaca */
function labelToISO(label?: string): string {
  if (!label) return "";
  const m = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(label.trim());
  if (!m) return "";
  const target = m[2].toLowerCase();
  const idx = MONTH_NAMES.findIndex(
    (n) => n.toLowerCase() === target || n.toLowerCase().startsWith(target),
  );
  if (idx < 0) return "";
  return `${m[3]}-${String(idx + 1).padStart(2, "0")}-${String(Number(m[1])).padStart(2, "0")}`;
}

/** Baris biaya tambahan/catatan — nominal disimpan sbg teks agar mendukung
 *  potongan negatif ("-50000") & catatan 0. */
interface ExtraRow {
  key: number;
  label: string;
  amountText: string;
}

const parseAmountText = (text: string): number => {
  const cleaned = text.replace(/[^\d-]/g, "");
  const n = Number(cleaned === "-" ? "-0" : cleaned);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

function EditKwitansiBody({
  invoice,
  onClose,
  onSaved,
  saving,
  setSaving,
}: {
  invoice: Invoice;
  onClose: () => void;
  onSaved?: (invoice: Invoice, cash?: CashEntry) => void;
  saving: boolean;
  setSaving: (v: boolean) => void;
}) {
  // Baris utama (sewa) — keterangan & nominal yang dapat diubah pemilik
  const primary = invoice.lines.find((l) => l.label.startsWith("Sewa Kamar")) ?? invoice.lines[0];
  const [keterangan, setKeterangan] = useState(primary?.label ?? "Sewa Kamar");
  const [nominal, setNominal] = useState(primary?.amount ?? invoice.total);
  const [periodLabel, setPeriodLabel] = useState(invoice.periodLabel ?? "");
  const [paidAtISO, setPaidAtISO] = useState(labelToISO(invoice.paidAt));
  // Biaya tambahan / catatan — salinan baris non-utama yang dapat diedit
  const [extras, setExtras] = useState<ExtraRow[]>(() =>
    invoice.lines
      .filter((l) => l !== primary)
      .map((l, i) => ({ key: i, label: l.label, amountText: String(l.amount) })),
  );
  const [nextKey, setNextKey] = useState(100);

  const extrasTotal = extras.reduce((a, r) => a + parseAmountText(r.amountText), 0);
  const total = nominal + extrasTotal;

  const addExtra = () => {
    setExtras((prev) => [...prev, { key: nextKey, label: "", amountText: "0" }]);
    setNextKey((k) => k + 1);
  };
  const removeExtra = (key: number) =>
    setExtras((prev) => prev.filter((r) => r.key !== key));

  const handleSave = () => {
    const keteranganTrim = keterangan.trim();
    if (!keteranganTrim) {
      toast.error("Keterangan rincian wajib diisi.");
      return;
    }
    if (nominal < 0) {
      toast.error("Nominal dibayar tidak boleh negatif.");
      return;
    }
    for (const row of extras) {
      if (!row.label.trim() && parseAmountText(row.amountText) !== 0) {
        toast.error("Ada biaya tambahan tanpa nama — isi nama atau hapus barisnya.");
        return;
      }
    }
    setSaving(true);
    api
      .updateKwitansi(invoice.id, {
        keterangan: keteranganTrim,
        nominal,
        ...(periodLabel.trim() ? { periodLabel: periodLabel.trim() } : {}),
        ...(paidAtISO ? { paidAt: paidAtISO } : {}),
        extras: extras
          .filter((r) => r.label.trim())
          .map((r) => ({ label: r.label.trim(), amount: parseAmountText(r.amountText) })),
      })
      .then(({ invoice: updated, cashEntry }) => {
        toast.success(`Kwitansi ${updated.id} diperbarui`, {
          description: cashEntry
            ? `Nominal ${formatIDR(updated.total)} — entri Buku Kas pasangannya ikut disinkronkan.`
            : `Nominal ${formatIDR(updated.total)} · periode ${updated.periodLabel}.`,
        });
        onSaved?.(updated, cashEntry);
        onClose();
      })
      .catch((err: unknown) => {
        const message =
          err instanceof Error ? err.message : "Gagal menyimpan perubahan kwitansi.";
        toast.error("Gagal menyimpan kwitansi", { description: message });
      })
      .finally(() => setSaving(false));
  };

  return (
    <>
      <DialogHeader className="border-b border-border p-4">
        <DialogTitle className="text-[15px] font-bold tracking-tight text-zinc-900">
          Edit Kwitansi — Kamar {invoice.roomNomor ?? invoice.roomId}
        </DialogTitle>
        <DialogDescription className="text-[12.5px] tabular-nums text-zinc-700">
          {invoice.id} · perubahan tersimpan permanen
          {invoice.status === "lunas" && " & entri Buku Kas pasangannya ikut disinkronkan"}
        </DialogDescription>
      </DialogHeader>

      <div className="max-h-[62vh] space-y-4 overflow-y-auto p-4 scrollbar-thin">
        {/* Keterangan / rincian item utama */}
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-700">
            Keterangan / Rincian Item
          </span>
          <Input
            value={keterangan}
            onChange={(e) => setKeterangan(e.target.value)}
            placeholder="Sewa Kamar (3 Bulan)"
            maxLength={80}
            className="h-9 bg-white text-[13px]"
            aria-label="Keterangan rincian item kwitansi"
          />
          <span className="mt-1 block text-[11.5px] text-zinc-700">
            Mis. “Sewa Kamar” / “Sewa Kamar (3 Bulan)”
          </span>
        </label>

        {/* Nominal dibayar */}
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-700">
            Nominal Dibayar
          </span>
          <RupiahInput
            value={nominal}
            onChange={setNominal}
            ariaLabel="Nominal dibayar (rupiah)"
            size="lg"
          />
        </label>

        {/* Periode sewa */}
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-700">
            Periode Sewa
          </span>
          <Input
            value={periodLabel}
            onChange={(e) => setPeriodLabel(e.target.value)}
            placeholder="28 Nov 2026 – 27 Feb 2027"
            maxLength={120}
            className="h-9 bg-white text-[13px] tabular-nums"
            aria-label="Periode sewa kwitansi"
          />
        </label>

        {/* Tanggal diterima / terbit */}
        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-700">
            Tanggal Diterima / Terbit
          </span>
          <Input
            type="date"
            value={paidAtISO}
            onChange={(e) => setPaidAtISO(e.target.value)}
            className="h-9 bg-white text-[13px] tabular-nums"
            aria-label="Tanggal diterima kwitansi"
          />
        </label>

        {/* Biaya tambahan / catatan opsional */}
        <section className="rounded-lg border border-border bg-white p-3" aria-label="Biaya tambahan atau catatan">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-zinc-700">
              Biaya Tambahan / Catatan
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addExtra}
              className="h-7 border-zinc-200 bg-white px-2 text-[12px] font-medium text-zinc-700 shadow-none hover:bg-zinc-50"
            >
              <Plus className="size-3" strokeWidth={2} />
              Tambah
            </Button>
          </div>
          {extras.length === 0 ? (
            <p className="rounded-md border border-dashed border-zinc-200 px-2.5 py-3 text-center text-xs text-zinc-700">
              Tidak ada biaya tambahan — tambahkan listrik, laundry, atau catatan.
            </p>
          ) : (
            <ul role="list" className="space-y-2">
              {extras.map((row) => (
                <li key={row.key} className="flex items-center gap-2">
                  <Input
                    value={row.label}
                    onChange={(e) =>
                      setExtras((prev) =>
                        prev.map((r) => (r.key === row.key ? { ...r, label: e.target.value } : r)),
                      )
                    }
                    placeholder="Listrik / Laundry / Catatan…"
                    maxLength={80}
                    className="h-9 flex-1 bg-white text-[13px]"
                    aria-label="Nama biaya tambahan"
                  />
                  <input
                    inputMode="text"
                    value={row.amountText}
                    onChange={(e) =>
                      setExtras((prev) =>
                        prev.map((r) => (r.key === row.key ? { ...r, amountText: e.target.value } : r)),
                      )
                    }
                    placeholder="0"
                    className={cn(
                      "h-9 w-24 rounded-md border border-border bg-white px-2.5 text-right text-[13px] font-medium tabular-nums text-zinc-900 placeholder:text-zinc-600 focus:border-zinc-300 focus:outline-none focus:ring-2 focus:ring-zinc-900/5",
                      parseAmountText(row.amountText) < 0 && "text-rose-600",
                    )}
                    aria-label="Nominal biaya tambahan (negatif = potongan)"
                  />
                  <button
                    type="button"
                    onClick={() => removeExtra(row.key)}
                    className="rounded p-1.5 text-zinc-700 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    aria-label={`Hapus baris ${row.label || "biaya tambahan"}`}
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11.5px] leading-snug text-zinc-700">
            Nominal 0 = catatan saja · negatif = potongan/diskon.
          </p>
        </section>
      </div>

      <DialogFooter className="border-t border-border p-4 sm:justify-between">
        <div className="text-left">
          <p className="text-xs text-zinc-700">
            {invoice.status === "lunas" ? "Total Dibayar" : "Total Tagihan"}
          </p>
          <p className="text-[15px] font-bold tabular-nums text-zinc-900">{formatIDR(total)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={onClose}
            className="h-9 border-zinc-200 bg-white text-[13px] font-medium text-zinc-700 shadow-none hover:bg-zinc-50"
          >
            Batal
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving}
            className={cn(
              "h-9 bg-zinc-900 px-4 text-[13px] font-semibold text-white shadow-none hover:bg-zinc-800",
              saving && "opacity-70",
            )}
          >
            {saving ? "Menyimpan…" : "Simpan Kwitansi"}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

export function KwitansiEditModal({ invoice, open, onOpenChange, onSaved }: KwitansiEditModalProps) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[540px] gap-0 p-0" aria-describedby={undefined}>
        {invoice && (
          <EditKwitansiBody
            key={invoice.id}
            invoice={invoice}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
            saving={saving}
            setSaving={setSaving}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
