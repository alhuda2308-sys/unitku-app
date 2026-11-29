// ─────────────────────────────────────────────────────────────────────────────
// /api/invoices/[id] — EDIT KWITANSI (PATCH)
//
// Pemilik dapat membetulkan isi kwitansi langsung dari pratinjau kwitansi atau
// halaman Tagihan & Invoice — kasus nyata (Kamar 04-21, sewa 3 bulan): kwitansi
// lama mencatat tarif 1 bulan padahal yang dibayar 3 bulan sekaligus.
//
// Field yang dapat diubah (semua opsional — partial update):
//   keterangan  : teks rincian item utama ("Sewa Kamar" / "Sewa Kamar (3 Bulan)")
//   nominal     : nominal baris utama (Rp) — TOTAL pembayaran kwitansi
//   periodLabel : teks periode sewa ("28 Nov 2026 – 27 Feb 2027")
//   paidAt      : tanggal diterima/terbit ("yyyy-mm-dd" atau "29 Nov 2026")
//   extras      : [{ label, amount }] biaya tambahan — menggantikan seluruh
//                 baris non-utama; boleh 0 (catatan) & negatif (potongan diskon)
//
// SINKRONISASI BUKU KAS — invoice LUNAS selalu berpasangan dgn entri kas
// KM-AUTO-INV-<invoiceId> (id deterministik): nominal & tanggal entri diperbarui
// mengikuti kwitansi agar Buku Kas dan Kwitansi 100% sama tanpa duplikasi.
// Entri manual pemilik (KM-###/KX-/KAS-) tidak pernah tersentuh.
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth/server";
import { getOwnedPropertyIds, unauthorized } from "@/lib/auth/ownership";
import { toClientInvoice, invoiceCycleOfRoom, toClientCashEntry } from "@/lib/server/mappers";
import { autoCashId } from "@/lib/server/cash-sync";
import { parseDateLabel, wibDateLabel, wibMidnight } from "@/lib/kost-data";
import { dateSortFromLabel } from "@/lib/kost-cashflow";

export const dynamic = "force-dynamic";

/** "yyyy-mm-dd" ATAU label "29 Nov 2026" → Date lokal; null = tidak valid */
function parsePaidAt(raw: string): Date | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const label = parseDateLabel(raw.trim());
  return Number.isNaN(label.getTime()) ? null : label;
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getAuthUser();
    if (!user) return unauthorized();
    const { id: rawId } = await params;
    // id mengandung "#" (#INV-…) — ternormalisasi bila klien mengirim ter-encode
    let invoiceId = rawId.trim();
    try {
      invoiceId = decodeURIComponent(invoiceId);
    } catch {
      /* sudah decoded */
    }
    const body = (await request.json().catch(() => ({}))) as {
      keterangan?: unknown;
      nominal?: unknown;
      periodLabel?: unknown;
      paidAt?: unknown;
      extras?: unknown;
    };

    // Isolasi multi-tenant — kwitansi milik properti owner yang login
    const invoice = await db.invoice.findFirst({
      where: { id: invoiceId, propertyId: { in: await getOwnedPropertyIds(user) } },
      include: { lines: { orderBy: { id: "asc" as const } } },
    });
    if (!invoice) {
      return NextResponse.json({ error: "Kwitansi tidak ditemukan." }, { status: 404 });
    }

    // ── Baris utama (sewa) — default: rincian yang sudah ada ────────────────
    const currentPrimary =
      invoice.lines.find((l) => l.label.startsWith("Sewa Kamar")) ??
      invoice.lines[0] ?? { label: "Sewa Kamar", amount: invoice.total };
    const primaryLabel =
      typeof body.keterangan === "string" && body.keterangan.trim()
        ? body.keterangan.trim().slice(0, 80)
        : currentPrimary.label;
    let primaryAmount = currentPrimary.amount;
    if (body.nominal !== undefined) {
      const n = Number(body.nominal);
      if (!Number.isFinite(n) || n < 0) {
        return NextResponse.json(
          { error: "Nominal dibayar tidak valid — masukkan angka ≥ 0." },
          { status: 400 },
        );
      }
      primaryAmount = Math.round(n);
    }
    const primary = { label: primaryLabel, amount: primaryAmount };

    // ── Baris non-utama: biaya tambahan / catatan / potongan ─────────────────
    let others: { label: string; amount: number }[] = invoice.lines
      .filter((l) => l.label !== currentPrimary.label)
      .map((l) => ({ label: l.label, amount: l.amount }));
    if (body.extras !== undefined) {
      if (!Array.isArray(body.extras)) {
        return NextResponse.json(
          { error: "Biaya tambahan harus berupa daftar { label, amount }." },
          { status: 400 },
        );
      }
      others = [];
      const seen = new Set<string>();
      for (const raw of body.extras) {
        const item = raw as { label?: unknown; amount?: unknown };
        const label = typeof item.label === "string" ? item.label.trim() : "";
        const amount = Number(item.amount);
        if (!label || label.length > 80) {
          return NextResponse.json(
            { error: "Nama biaya/catatan wajib diisi (maks. 80 karakter)." },
            { status: 400 },
          );
        }
        if (!Number.isFinite(amount)) {
          return NextResponse.json(
            { error: `Nominal "${label}" tidak valid.` },
            { status: 400 },
          );
        }
        const key = label.toLowerCase();
        if (seen.has(key)) {
          return NextResponse.json(
            { error: `Nama biaya "${label}" duplikat — gunakan nama berbeda.` },
            { status: 400 },
          );
        }
        seen.add(key);
        // amount 0 = catatan saja; negatif = potongan/diskon (kwitansi edit)
        others.push({ label, amount: Math.round(amount) });
      }
    }

    const total = primary.amount + others.reduce((a, l) => a + l.amount, 0);
    if (total < 0) {
      return NextResponse.json(
        { error: "Total kwitansi tidak boleh negatif — periksa potongan diskonnya." },
        { status: 400 },
      );
    }

    // ── Teks periode & tanggal terbit ────────────────────────────────────────
    const data: {
      total: number;
      lines: { deleteMany: Record<string, never>; create: { label: string; amount: number }[] };
      periodLabel?: string;
      paidAt?: Date;
    } = {
      total,
      lines: { deleteMany: {}, create: [primary, ...others] },
    };
    if (typeof body.periodLabel === "string" && body.periodLabel.trim()) {
      data.periodLabel = body.periodLabel.trim().slice(0, 120);
    }
    let paidAtDate: Date | null = null;
    if (typeof body.paidAt === "string" && body.paidAt.trim()) {
      paidAtDate = parsePaidAt(body.paidAt);
      if (!paidAtDate) {
        return NextResponse.json(
          { error: "Tanggal diterima tidak valid — gunakan format yyyy-mm-dd." },
          { status: 400 },
        );
      }
      data.paidAt = wibMidnight(paidAtDate);
    }

    const updated = await db.invoice.update({
      where: { id: invoice.id },
      data,
      include: { lines: { orderBy: { id: "asc" as const } } },
    });

    // ── SINKRONISASI BUKU KAS — kwitansi lunas = satu pembayaran ────────────
    // Entri pasangan KM-AUTO-INV-<invoiceId> diperbarui: nominal = total
    // kwitansi & tanggal = tanggal diterima. Dedup/atribusi tak terganggu —
    // deskripsi (kunci kamar + periode) TIDAK diubah.
    let cashEntryJson: ReturnType<typeof toClientCashEntry> | null = null;
    if (invoice.status === "lunas") {
      const paired = await db.cashEntry
        .findUnique({ where: { id: autoCashId(invoice.id) } })
        .catch(() => null);
      if (paired) {
        const entryData: {
          amount: number;
          entryDate?: Date;
          dateLabel?: string;
          dateSort?: number;
        } = { amount: total };
        if (paidAtDate) {
          const label = wibDateLabel(wibMidnight(paidAtDate));
          entryData.entryDate = wibMidnight(paidAtDate);
          entryData.dateLabel = label;
          entryData.dateSort = dateSortFromLabel(label);
        }
        const entry = await db.cashEntry.update({
          where: { id: paired.id },
          data: entryData,
        });
        cashEntryJson = toClientCashEntry(entry);
      }
    }

    // Siklus penghuni — dasar label periode sadar-siklus (bila relevan)
    const roomRow = await db.room.findUnique({
      where: { id: invoice.roomId },
      select: {
        nomor: true,
        nextBillingDate: true,
        contractDuration: true,
        tenant: { select: { moveInAt: true } },
      },
    });

    return NextResponse.json({
      invoice: toClientInvoice(
        updated,
        roomRow?.nomor?.trim() || invoice.roomId,
        roomRow ? invoiceCycleOfRoom(roomRow) : null,
      ),
      ...(cashEntryJson ? { cashEntry: cashEntryJson } : {}),
    });
  } catch (err) {
    console.error("[api/invoices/[id]] edit kwitansi gagal:", err);
    return NextResponse.json(
      { error: "Gagal menyimpan perubahan kwitansi." },
      { status: 500 },
    );
  }
}
