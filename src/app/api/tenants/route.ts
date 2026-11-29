// ─────────────────────────────────────────────────────────────────────────────
// /api/tenants — siklus hidup penyewa (Supabase, atomik per langkah)
//
// POST  : check-in penyewa baru ke kamar kosong — membuat Tenant + token portal
//         unik (magic link /portal?token=…), mengunci kontrak & deposit di kamar,
//         dan menerbitkan invoice pertama (status lunas) beserta rinciannya.
//         Pembayaran pertama = pemasukan → otomatis tercatat di Buku Kas.
// PATCH : perbarui data penyewa/kontrak — perpanjang endDate, ubah deposit;
//         perpanjangan dgn flag recordIncome (= pembayaran periode baru)
//         menerbitkan invoice LUNAS per siklus periode baru (kwitansi siap
//         di Tagihan & Invoice, paidAt = hari aksi) dan mencatat pemasukan
//         per invoice ke Buku Kas (siklus × harga sewa, tanggal hari ini)
// DELETE: check-out penyewa (?roomId=…) — kamar dikosongkan, kontrak dilepas;
//         riwayat tagihan dipertahankan sebagai arsip
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse, type NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/prisma";
import { ensureSeedForUser } from "@/lib/server/seed";
import { toClientCashEntry, toClientInvoice, toClientRoom, invoiceCycleOfRoom } from "@/lib/server/mappers";
import { autoCashId, renewalCashId, renewalIncomeDescription, rentalIncomeDescription } from "@/lib/server/cash-sync";
import { getAuthUser } from "@/lib/auth/server";
import { getOwnedPropertyIds, unauthorized } from "@/lib/auth/ownership";
import { MONTH_NAMES, newPortalToken, parseDateLabel, addMonths, diffNights, formatDateLabel, wibDateLabel, wibMidnight } from "@/lib/kost-data";
import { dateSortFromLabel } from "@/lib/kost-cashflow";
import { monthsPerCycle, periodKeyOf, periodLabelFromKey, periodShortLabel, rangePeriodLabel, sewaLineLabel } from "@/lib/kost-invoices";
import { advanceOneCycle } from "@/lib/room-status";

export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;

/** Batas ukuran string gambar KTP (dataURL base64) — foto terkompresi 1024px
 *  JPEG ≈ 80–300 ribu karakter; 1,5 juta = aman dgn margin besar. */
const KTP_IMAGE_MAX_CHARS = 1_500_000;

/** Sanitasi gambar KTP dari body request — terima dataURL image/ ATAU URL
 *  https. "" = hapus (→ null). Selain itu ditolak (null penanda invalid). */
function sanitizeKtpImage(raw: unknown): string | null | "invalid" {
  if (typeof raw !== "string") return "invalid";
  const v = raw.trim();
  if (!v) return null; // hapus foto
  if (v.length > KTP_IMAGE_MAX_CHARS) return "invalid";
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v)) return v;
  if (/^https:\/\/[^\s]+$/i.test(v) || /^\/[^\s]*$/.test(v)) return v; // URL storage / path publik
  return "invalid";
}

/** "8123456789" → "+62 812-3456-7890" — format tampilan konsisten dgn dataset */
function formatPhoneDisplay(digits: string): string {
  if (digits.length <= 4) return `+62 ${digits}`;
  const head = digits.slice(0, 3);
  const rest = digits.slice(3);
  const groups = rest.match(/.{1,4}/g) ?? [];
  return `+62 ${[head, ...groups].join("-")}`;
}

/** "2026-10-01" → Date lokal tengah malam (deterministik lintas timezone) */
function parseIsoDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

// ── POST (check-in) ──────────────────────────────────────────────────────────

interface CheckinBody {
  roomId?: unknown;
  name?: unknown;
  phone?: unknown; // digits tanpa +62
  emergencyName?: unknown;
  emergencyPhone?: unknown;
  tanggalMasuk?: unknown; // "yyyy-mm-dd"
  siklus?: unknown; // Harian | Mingguan | Bulanan | Per 3 Bulan | Tahunan
  hargaSewa?: unknown;
  deposit?: unknown;
  addons?: unknown; // string[]
  totalPerBulan?: unknown;
  // ── Foto dokumen KTP (dataURL terkompresi / URL) — persist ke tenants.ktpImage
  ktpImage?: unknown;
  // ── Sewa harian (siklus Harian)
  tanggalCheckout?: unknown; // "yyyy-mm-dd"
  durasiHari?: unknown; // jumlah malam (verifikasi dari klien, dihitung ulang server)
  totalTagihan?: unknown; // harga per hari × durasi
}

const ADDON_PRICE: Record<string, number> = {
  "Parkir Motor": 50_000,
  "Parkir Mobil": 150_000,
};

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return unauthorized();
    await ensureSeedForUser(user);
    const propertyIds = await getOwnedPropertyIds(user);
    const body = (await request.json().catch(() => ({}))) as CheckinBody;

    const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const phoneDigits = typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
    const hargaSewa = Number(body.hargaSewa);
    const totalPerBulan = Number(body.totalPerBulan);
    const deposit = Number.isFinite(Number(body.deposit)) ? Math.max(0, Math.round(Number(body.deposit))) : 0;
    const siklus =
      body.siklus === "Harian" ||
      body.siklus === "Mingguan" ||
      body.siklus === "Per 3 Bulan" ||
      body.siklus === "Tahunan"
        ? body.siklus
        : "Bulanan";
    const moveIn = typeof body.tanggalMasuk === "string" ? parseIsoDate(body.tanggalMasuk) : null;
    const isHarian = siklus === "Harian";
    const checkOut = isHarian && typeof body.tanggalCheckout === "string"
      ? parseIsoDate(body.tanggalCheckout)
      : null;

    if (!roomId || !name || !moveIn) {
      return NextResponse.json(
        { error: "Kamar, nama penyewa, dan tanggal masuk wajib diisi." },
        { status: 400 },
      );
    }
    if (isHarian && (!checkOut || checkOut.getTime() <= moveIn.getTime())) {
      return NextResponse.json(
        { error: "Tanggal check-out harus minimal 1 malam setelah tanggal check-in." },
        { status: 400 },
      );
    }
    if (!Number.isFinite(hargaSewa) || !Number.isFinite(totalPerBulan) || totalPerBulan <= 0) {
      return NextResponse.json({ error: "Nominal sewa tidak valid." }, { status: 400 });
    }

    // Isolasi: hanya kamar milik properti owner yang bisa dihuni
    const room = await db.room.findFirst({
      where: { id: roomId, propertyId: { in: propertyIds } },
      include: { tenant: true },
    });
    if (!room) {
      return NextResponse.json({ error: `Kamar "${roomId}" tidak ditemukan.` }, { status: 404 });
    }
    if (room.tenant) {
      return NextResponse.json(
        { error: `Kamar ${roomId} sudah dihuni ${room.tenant.name}.` },
        { status: 409 },
      );
    }

    // Kontrak: Harian → berakhir di tanggal check-out; Mingguan → +7 hari;
    // periodik bulanan → months bulan.
    const nights = isHarian
      ? Math.max(1, diffNights(String(body.tanggalMasuk), String(body.tanggalCheckout)))
      : 0;
    const totalHarian = isHarian ? Math.round(hargaSewa) * nights : 0;
    const months = siklus === "Per 3 Bulan" ? 3 : siklus === "Tahunan" ? 12 : 1;
    const contractEnd = isHarian
      ? checkOut!
      : siklus === "Mingguan"
        ? new Date(moveIn.getTime() + 7 * DAY_MS)
        : addMonths(moveIn, months);
    // Jatuh tempo tagihan berikutnya — TERPISAH dari kontrak (siklus
    // pembayaran berulang). Default saat penghuni baru:
    //   Bulanan/Per 3 Bulan/Tahunan → tanggal_masuk + 1 siklus
    //   Mingguan                    → tanggal_masuk + 7 hari
    //   Harian                      → tanggal check-out (menginap dibayar di
    //     muka; default 1 malam = tanggal_masuk + 1 hari sesuai siklus harian)
    const nextBilling = isHarian ? checkOut! : advanceOneCycle(moveIn, siklus);
    const monthName = MONTH_NAMES[moveIn.getMonth()];
    const lastDay = new Date(moveIn.getFullYear(), moveIn.getMonth() + 1, 0).getDate();
    const phoneDisplay = formatPhoneDisplay(phoneDigits || "000");
    const addons = isHarian
      ? [] // add-on rutin berorientasi bulanan — tidak berlaku utk sewa harian
      : Array.isArray(body.addons)
        ? (body.addons.filter((a): a is string => typeof a === "string"))
        : [];

    // 1) Penghuni + token portal unik — terikat properti kamar (isolasi cabang)
    // Foto KTP (bila diunggah di form check-in) langsung tersimpan permanen.
    const ktpImage = body.ktpImage !== undefined ? sanitizeKtpImage(body.ktpImage) : null;
    if (ktpImage === "invalid") {
      return NextResponse.json(
        { error: "Format foto KTP tidak didukung — gunakan JPG/PNG." },
        { status: 400 },
      );
    }
    const tenant = await db.tenant.create({
      data: {
        roomId: room.id,
        propertyId: room.propertyId,
        name,
        phone: phoneDisplay,
        moveInAt: moveIn,
        emergencyName: typeof body.emergencyName === "string" && body.emergencyName.trim() ? body.emergencyName.trim() : null,
        emergencyPhone:
          typeof body.emergencyPhone === "string" && body.emergencyPhone.trim()
            ? body.emergencyPhone.trim()
            : null,
        ...(ktpImage ? { ktpImage } : {}),
        portalToken: newPortalToken(room.id),
      },
    });

    // 2) Kunci kontrak di kamar + status lunas (pembayaran pertama diterima)
    // Harian: harga kamar tersimpan = tarif per hari (Villa/Homestay).
    const updatedRoom = await db.room.update({
      where: { id: room.id },
      data: {
        status: "lunas",
        price: Math.round(isHarian ? hargaSewa : totalPerBulan),
        contractDuration: siklus,
        contractStart: moveIn,
        contractEnd,
        nextBillingDate: nextBilling,
        deposit,
        depositHeld: true,
        depositStatus: "ditahan", // deposit wajib ditahan selama masa sewa
      },
      include: { tenant: true, invoices: { orderBy: { periodKey: "desc" } } },
    });

    // 3) Invoice pertama (bulan masuk — lunas saat check-in)
    // Satu invoice per kamar per periode (@@unique roomId+periodKey): bila kamar
    // sudah punya invoice periode sama (arsip penyewa sebelumnya), perbarui
    // invoice itu menjadi milik penyewa baru; jika belum ada, buat dengan ID unik.
    // Harian: rincian check-in/check-out & durasi (malam) ikut tersimpan agar
    // template tagihan/kwitansi WA menampilkannya secara otomatis.
    const periodKey = `${moveIn.getFullYear()}-${String(moveIn.getMonth() + 1).padStart(2, "0")}`;
    // ── Sewa MULTI-BULAN (Per 3 Bulan / Tahunan dibayar lunas di muka) ──
    // Nominal invoice = tarif kamar × jumlah bulan kontrak + add-on — satu
    // kwitansi mencatat pembayaran SEPERTI ADANYA (Rp1.700.000 × 3 =
    // Rp5.100.000), rincian berlabel "Sewa Kamar (3 Bulan)".
    const sewaTotal = Math.round(hargaSewa) * months;
    const addonTotal = addons.reduce((a, x) => a + (ADDON_PRICE[x] ?? 0), 0);
    const invoiceLines = isHarian
      ? [{ label: "Sewa Harian", amount: Math.round(hargaSewa) }]
      : [
          { label: sewaLineLabel(months), amount: sewaTotal },
          ...addons.map((a) => ({ label: a, amount: ADDON_PRICE[a] ?? 0 })),
        ];
    const invoiceData = {
      tenantName: name,
      tenantPhone: phoneDisplay,
      roomType: room.type,
      periodLabel: isHarian
        ? `${formatDateLabel(String(body.tanggalMasuk))} – ${formatDateLabel(String(body.tanggalCheckout))} (${nights} Malam)`
        : months > 1
          ? // Rentang siklus penuh utk kontrak multi-bulan ("28 Nov 2026 –
            // 27 Feb 2027") — sinkron dgn "Tagihan Berikutnya − 1 hari".
            rangePeriodLabel(moveIn, months)
          : `1 ${monthName} – ${lastDay} ${monthName} ${moveIn.getFullYear()}`,
      dueDate: moveIn,
      status: "lunas",
      // Pembayaran pertama terjadi SAAT CHECK-IN (= tanggal masuk), bukan hari
      // eksekusi API — check-in mundur (penghuni lama didata, masuk berbulan-
      // bulan lalu) tidak boleh tercatat "membayar hari ini" agar arsip &
      // kwitansi WA tetap jujur. Status kamar dinamis (room-status.ts) murni
      // tanggal: kontrak lewat tetap tampil "Menunggak" apa pun paidAt.
      paidAt: moveIn,
      total: isHarian ? totalHarian : sewaTotal + addonTotal,
      checkIn: isHarian ? moveIn : null,
      checkOut: isHarian ? checkOut : null,
      nights: isHarian ? nights : null,
    };
    const reused = await db.invoice.findUnique({
      where: { roomId_periodKey: { roomId: room.id, periodKey } },
      include: { lines: true },
    });
    let invoice;
    if (reused) {
      await db.invoiceLine.deleteMany({ where: { invoiceId: reused.id } });
      invoice = await db.invoice.update({
        where: { id: reused.id },
        data: { ...invoiceData, lines: { create: invoiceLines } },
        include: { lines: true },
      });
    } else {
      const baseInvoiceId = `#INV-${periodKey.replace("-", "")}-${room.id}`;
      let invoiceId = baseInvoiceId;
      let seq = 2;
      while (await db.invoice.findUnique({ where: { id: invoiceId } })) {
        invoiceId = `${baseInvoiceId}-${seq}`;
        seq += 1;
      }
      invoice = await db.invoice.create({
        data: {
          id: invoiceId,
          roomId: room.id,
          propertyId: room.propertyId,
          periodKey,
          ...invoiceData,
          lines: { create: invoiceLines },
        },
        include: { lines: true },
      });
    }

    // 4) Pembayaran pertama = PEMASUKAN → Buku Kas. Invoice pertama lahir
    //    berstatus lunas (bayar di tempat saat check-in) — pemasukannya wajib
    //    tercatat agar Total Pemasukan tidak Rp0. Tanggal entri = tanggal
    //    check-in (paidAt invoice) — check-in mundur (didata belakangan) tetap
    //    tercatat jujur di bulan kejadian, bukan hari eksekusi API. Id
    //    deterministik dari invoice → retry tidak pernah mendobelkan.
    let cashEntryJson: ReturnType<typeof toClientCashEntry> | null = null;
    try {
      const paidAt = invoice.paidAt ?? moveIn;
      const dateLabel = wibDateLabel(paidAt);
      const description = isHarian
        ? `${rentalIncomeDescription(updatedRoom.nomor?.trim() || room.id, name, null)} · ${nights} malam`
        : rentalIncomeDescription(updatedRoom.nomor?.trim() || room.id, name, periodKey, months);
      const entry = await db.cashEntry.create({
        data: {
          id: autoCashId(invoice.id),
          type: "masuk",
          category: "Sewa Kamar",
          description,
          amount: invoice.total,
          entryDate: wibMidnight(paidAt),
          dateLabel,
          dateSort: dateSortFromLabel(dateLabel),
          // Isolasi multi-cabang — pemasukan milik properti kamar
          propertyId: room.propertyId,
        },
      });
      cashEntryJson = toClientCashEntry(entry);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        console.log("[api/tenants] pemasukan check-in invoice", invoice.id, "sudah tercatat di kas");
      } else {
        // Check-in tidak digagalkan oleh pencatatan kas — self-heal GET /api/cash
        // akan mem-backfill entri ini otomatis dari invoice lunas.
        console.error("[api/tenants] pencatatan kas check-in gagal (self-heal akan mem-backfill):", err);
      }
    }

    return NextResponse.json(
      {
        room: toClientRoom(updatedRoom),
        invoice: toClientInvoice(
          invoice,
          updatedRoom.nomor ?? updatedRoom.id,
          // Siklus masuk penghuni — kwitansi check-in tgl 2-31 memakai label
          // periode sadar-siklus ("25 Okt 2026 – 24 Nov 2026").
          invoiceCycleOfRoom(updatedRoom),
        ),
        tenantId: tenant.id,
        ...(cashEntryJson ? { cashEntry: cashEntryJson } : {}),
      },
      { status: 201 },
    );
  } catch (err) {
    console.error("[api/tenants POST]", err);
    return NextResponse.json(
      { error: "Gagal memproses check-in penyewa." },
      { status: 500 },
    );
  }
}

// ── PATCH (perpanjang kontrak / ubah deposit / edit data penghuni) ───────────

/** Baris kolom kustom JSONB — sanitasi ketat sebelum masuk database */
function sanitizeCustomFields(raw: unknown): Prisma.InputJsonValue {
  if (!Array.isArray(raw)) return [];
  const clean = raw
    .map((item) => {
      if (typeof item !== "object" || item === null) return null;
      const rec = item as Record<string, unknown>;
      const label = typeof rec.label === "string" ? rec.label.trim().slice(0, 80) : "";
      const value = typeof rec.value === "string" ? rec.value.trim().slice(0, 300) : "";
      return label ? { label, value } : null;
    })
    .filter((v): v is { label: string; value: string } => v !== null)
    .slice(0, 25);
  return clean as unknown as Prisma.InputJsonValue;
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return unauthorized();
    await ensureSeedForUser(user);
    const propertyIds = await getOwnedPropertyIds(user);
    const body = (await request.json().catch(() => ({}))) as {
      roomId?: unknown;
      contractEnd?: unknown; // label "30 Mar 2026"
      deposit?: unknown;
      // Status deposit eksplisit — "ditahan" | "dikembalikan" | "dipotong".
      // Di-set bersama depositHeld (held = "ditahan") agar fitur lama tetap benar.
      depositStatus?: unknown;
      // true HANYA dari aksi "Perpanjang Sewa" (dialog durasi) — pembayaran
      // periode baru → pemasukan dicatat ke Buku Kas. Konfirmasi "Perpanjang
      // Masa Kontrak" pasca-Tandai Lunas TIDAK mengirim flag ini (pemasukan
      // periode tersebut sudah tercatat oleh PATCH /api/invoices — anti-dobel).
      recordIncome?: unknown;
      // ── Edit Data Penghuni (profil penyewa — kolom tabel tenants) ──
      name?: unknown;
      phone?: unknown;
      occupation?: unknown;
      maritalStatus?: unknown;
      guardianName?: unknown;
      emergencyPhone?: unknown;
      addressKtp?: unknown;
      notes?: unknown;
      customFields?: unknown; // [{ label, value }]
      // ── Foto dokumen KTP (dataURL terkompresi / URL) — "" = hapus foto ──
      ktpImage?: unknown;
    };
    const roomId = typeof body.roomId === "string" ? body.roomId : "";
    const room = await db.room.findFirst({
      where: { id: roomId, propertyId: { in: propertyIds } },
      include: { tenant: true },
    });
    if (!room) {
      return NextResponse.json({ error: `Kamar "${roomId}" tidak ditemukan.` }, { status: 404 });
    }
    if (!room.tenant) {
      return NextResponse.json({ error: `Kamar ${roomId} tidak memiliki penghuni aktif.` }, { status: 409 });
    }

    const data: Prisma.RoomUpdateInput = {};
    let newEndDate: Date | null = null; // akhir kontrak baru (perpanjangan)
    if (typeof body.contractEnd === "string" && body.contractEnd.trim()) {
      const parsed = parseDateLabel(body.contractEnd.trim());
      if (Number.isNaN(parsed.getTime())) {
        return NextResponse.json({ error: "Format tanggal kontrak tidak valid." }, { status: 400 });
      }
      data.contractEnd = parsed;
      newEndDate = parsed;
      // DECOUPLED billing: perpanjangan kontrak (pembayaran periode baru)
      // ikut memajukan penanda jatuh tempo tagihan — TIDAK PERNAH mundur.
      // Kamar lama tanpa nextBillingDate diinisialisasi dari contractEnd lama.
      const currentBilling = room.nextBillingDate ?? room.contractEnd;
      if (!currentBilling || parsed.getTime() > currentBilling.getTime()) {
        data.nextBillingDate = parsed;
      }
      // Perpanjangan kontrak menonaktifkan alarm "Jatuh Tempo/Menunggak" yang
      // bersumber dari kontrak/billing LAMA yang sudah kedaluwarsa — kamar
      // kembali "lunas" (aksi eksplisit pemilik, bukan penurunan otomatis).
      // Derive dinamis (room-status-sync) kembali menaikkan status bila
      // siklus berikutnya benar-benar lewat tempo.
      if (
        (room.status === "menunggak" || room.status === "jatuhTempo") &&
        (room.nextBillingDate ?? room.contractEnd) &&
        (room.nextBillingDate ?? room.contractEnd)!.getTime() <= Date.now()
      ) {
        data.status = "lunas";
      }
    }
    if (Number.isFinite(Number(body.deposit))) data.deposit = Math.max(0, Math.round(Number(body.deposit)));

    // ── Status deposit (Ditahan / Dikembalikan / Dipotong) — sinkron dua arah
    // dgn depositHeld boolean (fitur lama): "ditahan" → held true, selain itu
    // false. "dipotong" berarti deposit dilunasi sebagian/semua saat checkout
    // (nominalnya tetap tersimpan utk arsip & perhitungan refund).
    if (
      body.depositStatus === "ditahan" ||
      body.depositStatus === "dikembalikan" ||
      body.depositStatus === "dipotong"
    ) {
      data.depositStatus = body.depositStatus;
      data.depositHeld = body.depositStatus === "ditahan";
    }

    // ── Profil penyewa — partial update: hanya kolom yang dikirim yang berubah
    const tenantData: Prisma.TenantUpdateInput = {};
    if (typeof body.name === "string") {
      const n = body.name.trim().slice(0, 120);
      if (!n) {
        return NextResponse.json({ error: "Nama lengkap penyewa tidak boleh kosong." }, { status: 400 });
      }
      tenantData.name = n;
    }
    if (typeof body.phone === "string") {
      // Terima bentuk apa pun ("+62 812-…", "0812…", "812…") → tampilan konsisten
      let digits = body.phone.replace(/\D/g, "");
      if (digits.startsWith("62")) digits = digits.slice(2);
      else if (digits.startsWith("0")) digits = digits.slice(1);
      if (!digits) {
        return NextResponse.json({ error: "Nomor WhatsApp tidak valid." }, { status: 400 });
      }
      tenantData.phone = formatPhoneDisplay(digits);
    }
    if (typeof body.occupation === "string") tenantData.occupation = body.occupation.trim().slice(0, 120) || null;
    if (typeof body.maritalStatus === "string") tenantData.maritalStatus = body.maritalStatus.trim().slice(0, 40) || null;
    if (typeof body.guardianName === "string") tenantData.guardianName = body.guardianName.trim().slice(0, 120) || null;
    if (typeof body.emergencyPhone === "string") {
      const digits = body.emergencyPhone.replace(/\D/g, "");
      tenantData.emergencyPhone = digits ? body.emergencyPhone.trim().slice(0, 40) : null;
    }
    if (typeof body.addressKtp === "string") tenantData.addressKtp = body.addressKtp.trim().slice(0, 400) || null;
    if (typeof body.notes === "string") tenantData.notes = body.notes.trim().slice(0, 1000) || null;
    if (body.customFields !== undefined) tenantData.customFields = sanitizeCustomFields(body.customFields);
    // Foto KTP: string valid → simpan; "" → hapus (null); invalid → tolak 400.
    if (body.ktpImage !== undefined) {
      const ktp = sanitizeKtpImage(body.ktpImage);
      if (ktp === "invalid") {
        return NextResponse.json(
          { error: "Format foto KTP tidak didukung — gunakan JPG/PNG (≤2 MB)." },
          { status: 400 },
        );
      }
      tenantData.ktpImage = ktp;
    }

    if (Object.keys(data).length === 0 && Object.keys(tenantData).length === 0) {
      return NextResponse.json({ error: "Tidak ada perubahan yang dikirim." }, { status: 400 });
    }

    if (Object.keys(data).length > 0) {
      await db.room.update({ where: { id: roomId }, data });
    }
    if (Object.keys(tenantData).length > 0) {
      // roomId @unique → update by roomId; keberadaan tenant sudah dipastikan di atas
      await db.tenant.update({ where: { roomId }, data: tenantData });
    }

    // ── Perpanjangan sewa = pembayaran periode baru → Invoice Lunas + Buku Kas ─
    // WAJIB setiap aksi "Perpanjang Sewa" (1 bulan maupun multi-bulan): untuk
    // SETIAP siklus yang dibayar — dari anchor tempo lama (nextBillingDate/
    // contractEnd) menuju akhir kontrak baru — sistem menerbitkan invoice
    // berstatus "lunas" utk periode siklus tsb (paidAt = hari aksi) — kwitansi
    // langsung tersedia di Tagihan & Invoice walau pembayaran terjadi jauh
    // sebelum jatuh tempo. Pemasukan dicatat per invoice ke Buku Kas
    // (KM-AUTO-INV-…, id deterministik → idempoten): tanggal = hari uang
    // diterima, deskripsi menyebut PERIODE siklusnya ("(Sewa Des 2026)") agar
    // atribusi bulan Buku Kas selaras dgn Tagihan & Invoice. Invoice periode
    // yang sudah ada: draft/unpaid → langsung dilunasi; sudah lunas → dilewati
    // (jangan dobelkan pemasukan). Siklus pendek (Mingguan/Harian) tetap
    // memakai satu entri agregat legacy (KM-AUTO-RENEW-…) karena periode
    // invoice berbasis bulan kalender.
    let cashEntryJson: ReturnType<typeof toClientCashEntry> | null = null;
    const cashEntryJsons: ReturnType<typeof toClientCashEntry>[] = [];
    const ensuredInvoiceJsons: ReturnType<typeof toClientInvoice>[] = [];
    if (body.recordIncome === true && newEndDate) {
      const nomor = room.nomor?.trim() || roomId;
      const price = Math.max(0, Math.round(room.price));
      // Tanggal jatuh tempo SETIAP siklus yang dibayar (nominal × tarif/siklus;
      // meliputi tunggakan sekaligus periode baru bila kamar sempat menunggak).
      const anchor = room.nextBillingDate ?? room.contractEnd ?? null;
      const cycleDues: Date[] = [];
      if (!anchor || anchor.getTime() >= newEndDate.getTime()) {
        cycleDues.push(anchor ?? newEndDate); // niat bayar eksplisit — minimal satu siklus
      } else {
        let cursor = new Date(anchor);
        let guard = 0;
        while (cursor.getTime() < newEndDate.getTime() && guard < 120) {
          cycleDues.push(new Date(cursor.getTime()));
          cursor = advanceOneCycle(cursor, room.contractDuration);
          guard += 1;
        }
        if (cycleDues.length === 0) cycleDues.push(new Date(anchor.getTime()));
      }
      /** Fallback legacy — SATU entri agregat perpanjangan (tanpa invoice):
       *  dipakai utk siklus pendek & bila penerbitan invoice gagal total. */
      const recordLegacyRenewEntry = async (): Promise<void> => {
        const cycles = Math.max(1, cycleDues.length);
        const amount = price * cycles;
        if (amount <= 0) return;
        const cycleLabels = cycleDues.map((due) => periodShortLabel(periodKeyOf(due)));
        // Rentang siklus "Okt 2026 – Des 2026" (awal–akhir) — format kanonik
        // yang terbaca periodMonthsFromDescription utk atribusi PASS 2.
        const periodSpan =
          cycleLabels.length === 0
            ? null
            : cycleLabels.length === 1
              ? cycleLabels[0]
              : `${cycleLabels[0]} – ${cycleLabels[cycleLabels.length - 1]}`;
        const dateLabel = wibDateLabel();
        const entry = await db.cashEntry.create({
          data: {
            id: renewalCashId(roomId, newEndDate),
            type: "masuk",
            category: "Sewa Kamar",
            description:
              renewalIncomeDescription(nomor, room.tenant?.name, periodSpan) +
              (cycles > 1 ? ` · ${cycles} siklus` : ""),
            amount,
            entryDate: wibMidnight(),
            dateLabel,
            dateSort: dateSortFromLabel(dateLabel),
            // Isolasi multi-cabang — pemasukan milik properti kamar
            propertyId: room.propertyId,
          },
        });
        const json = toClientCashEntry(entry);
        cashEntryJsons.push(json);
        if (!cashEntryJson) cashEntryJson = json;
      };

      try {
        const shortCycle =
          room.contractDuration === "Mingguan" || room.contractDuration === "Harian";
        if (shortCycle || price <= 0) {
          await recordLegacyRenewEntry();
        } else {
          // ── KWITANSI KONSOLIDASI MULTI-BULAN ──
          // Semua siklus yang dibayar (dari anchor tempo lama s.d. akhir
          // kontrak baru) direkam sebagai SATU invoice lunas: total = tarif
          // kamar × jumlah bulan, rincian "Sewa Kamar (N Bulan)", periode =
          // rentang siklus pertama s.d. terakhir. Kwitansi & Buku Kas mencatat
          // pembayaran SEPERTI ADANYA (bukan dipotong per bulan).
          const now = new Date();
          const monthsPer = monthsPerCycle(room.contractDuration);
          const seenPeriods = new Set<string>();
          const coveredKeys: string[] = [];
          for (const due of cycleDues) {
            const pk = periodKeyOf(due);
            if (!seenPeriods.has(pk)) {
              seenPeriods.add(pk);
              coveredKeys.push(pk);
            }
          }
          const coveredRows =
            coveredKeys.length > 0
              ? await db.invoice.findMany({
                  where: { roomId, periodKey: { in: coveredKeys } },
                  include: { lines: true },
                })
              : [];
          const blockedCount = coveredRows.filter(
            (i) => i.status === "lunas" || i.status === "verifikasi",
          ).length;
          if (blockedCount === 0 && coveredKeys.length > 0) {
            // ── Konsolidasi penuh — SATU invoice utk semua siklus ──
            const totalMonths = Math.max(1, cycleDues.length * monthsPer);
            const firstKey = coveredKeys[0];
            const firstDue =
              cycleDues.find((d) => periodKeyOf(d) === firstKey) ?? cycleDues[0];
            const sewaTotal = price * totalMonths;
            const periodLabel = rangePeriodLabel(firstDue, totalMonths);
            const lineLabel = sewaLineLabel(totalMonths);
            const existingHead = coveredRows.find((i) => i.periodKey === firstKey);
            const invoice = existingHead
              ? // Tagihan draft periode awal sudah ada → lunasi dgn rincian
                // konsolidasi (baris sewa diganti label & nominal multi-bulan)
                await db.invoice.update({
                  where: { id: existingHead.id },
                  data: {
                    status: "lunas",
                    paidAt: now,
                    dayOffset: null,
                    periodLabel,
                    total: sewaTotal,
                    lines: { create: [{ label: lineLabel, amount: sewaTotal }] },
                  },
                  include: { lines: true },
                })
              : await (async () => {
                  const baseInvoiceId = `#INV-${firstKey.replace("-", "")}-${nomor}`;
                  let invoiceId = baseInvoiceId;
                  let seq = 2;
                  while (
                    await db.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } })
                  ) {
                    invoiceId = `${baseInvoiceId}-${seq}`;
                    seq += 1;
                  }
                  return db.invoice.create({
                    data: {
                      id: invoiceId,
                      roomId,
                      // Isolasi multi-cabang — tagihan terikat properti kamar
                      propertyId: room.propertyId,
                      tenantName: room.tenant?.name ?? null,
                      tenantPhone: room.tenant?.phone ?? null,
                      roomType: room.type,
                      periodLabel,
                      periodKey: firstKey,
                      dueDate: firstDue,
                      status: "lunas",
                      dayOffset: null,
                      // Tanggal bayar = HARI INI (uang diterima saat aksi
                      // perpanjang) — kwitansi jujur walau dibayar jauh
                      // sebelum jatuh tempo periode tsb.
                      paidAt: now,
                      total: sewaTotal,
                      lines: { create: [{ label: lineLabel, amount: sewaTotal }] },
                    },
                    include: { lines: true },
                  });
                })();
            // Draft tagihan periode lanjutan yang kini TERCAKUP kwitansi
            // konsolidasi dihapus — anti dobel tagihan di Tagihan & Invoice.
            const trailingKeys = coveredKeys.slice(1);
            if (trailingKeys.length > 0) {
              await db.invoice
                .deleteMany({
                  where: {
                    roomId,
                    periodKey: { in: trailingKeys },
                    status: { notIn: ["lunas", "verifikasi"] },
                  },
                })
                .catch(() => null);
            }
            ensuredInvoiceJsons.push(
              toClientInvoice(invoice, nomor, invoiceCycleOfRoom(room)),
            );
            // Pemasukan SEKALI (satu pembayaran) — id deterministik
            // KM-AUTO-INV-<invoiceId> → retry/self-heal tidak mendobelkan.
            try {
              const dateLabel = wibDateLabel();
              const entry = await db.cashEntry.create({
                data: {
                  id: autoCashId(invoice.id),
                  type: "masuk",
                  category: "Sewa Kamar",
                  description: renewalIncomeDescription(
                    nomor,
                    room.tenant?.name,
                    firstKey,
                    totalMonths,
                  ),
                  amount: invoice.total,
                  entryDate: wibMidnight(),
                  dateLabel,
                  dateSort: dateSortFromLabel(dateLabel),
                  propertyId: room.propertyId,
                },
              });
              const json = toClientCashEntry(entry);
              cashEntryJsons.push(json);
              if (!cashEntryJson) cashEntryJson = json;
            } catch (err) {
              if (
                err instanceof Prisma.PrismaClientKnownRequestError &&
                err.code === "P2002"
              ) {
                console.log("[api/tenants] pemasukan invoice", invoice.id, "sudah tercatat di kas");
              } else {
                // Self-heal GET /api/cash (PASS 1) mem-backfill entri invoice
                // lunas ini otomatis — pelunasan tidak digagalkan.
                console.error("[api/tenants] pencatatan kas perpanjangan gagal:", err);
              }
            }
            // Pembayaran periode terbayar → pill kamar kembali hijau.
            await db.room
              .update({ where: { id: roomId }, data: { status: "lunas" } })
              .catch(() => null);
          } else {
            // ── Jalur legacy per siklus — kondisi campuran (sebagian periode
            // sudah lunas / berkas verifikasi) atau periode bertabrakan: satu
            // invoice per periode, periode yang sudah lunas dilewati.
            const legacySeen = new Set<string>();
            let ensuredAny = false;
            let allAlreadyPaid = coveredKeys.length > 0;
            for (const due of cycleDues) {
            const periodKey = periodKeyOf(due);
            if (legacySeen.has(periodKey)) continue;
            legacySeen.add(periodKey);
            const existing = await db.invoice.findUnique({
              where: { roomId_periodKey: { roomId, periodKey } },
              include: { lines: true },
            });
            if (existing?.status === "lunas") continue; // periode sudah terbayar — anti-dobel
            allAlreadyPaid = false;
            const invoice = existing
              ? // Tagihan periode itu sudah ada (belumBayar/verifikasi/
                // menunggak) → langsung dilunasi; kwitansi memakai rincian yang
                // sudah ada (Sewa Pokok + add-on dari generator).
                await db.invoice.update({
                  where: { id: existing.id },
                  data: { status: "lunas", paidAt: now, dayOffset: null },
                  include: { lines: true },
                })
              : await (async () => {
                  const baseInvoiceId = `#INV-${periodKey.replace("-", "")}-${nomor}`;
                  let invoiceId = baseInvoiceId;
                  let seq = 2;
                  while (
                    await db.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } })
                  ) {
                    invoiceId = `${baseInvoiceId}-${seq}`;
                    seq += 1;
                  }
                  return db.invoice.create({
                    data: {
                      id: invoiceId,
                      roomId,
                      // Isolasi multi-cabang — tagihan terikat properti kamar
                      propertyId: room.propertyId,
                      tenantName: room.tenant?.name ?? null,
                      tenantPhone: room.tenant?.phone ?? null,
                      roomType: room.type,
                      periodLabel: periodLabelFromKey(periodKey),
                      periodKey,
                      dueDate: due,
                      status: "lunas",
                      dayOffset: null,
                      // Tanggal bayar = HARI INI (uang diterima saat aksi
                      // perpanjang) — kwitansi jujur walau dibayar jauh
                      // sebelum jatuh tempo periode tsb.
                      paidAt: now,
                      total: price,
                      lines: { create: [{ label: "Sewa Kamar", amount: price }] },
                    },
                    include: { lines: true },
                  });
                })();
            ensuredInvoiceJsons.push(
              toClientInvoice(
                invoice,
                nomor,
                // Siklus masuk penyewa — kwitansi perpanjangan memakai label
                // periode sadar-siklus dgn ujung sinkron Tagihan Berikutnya.
                invoiceCycleOfRoom(room),
              ),
            );
            ensuredAny = true;
            // Pemasukan per invoice — id deterministik KM-AUTO-INV-<invoiceId>
            // → retry/tandai-lunas ulang/self-heal tidak pernah mendobelkan.
            try {
              const dateLabel = wibDateLabel();
              const entry = await db.cashEntry.create({
                data: {
                  id: autoCashId(invoice.id),
                  type: "masuk",
                  category: "Sewa Kamar",
                  description: rentalIncomeDescription(nomor, room.tenant?.name, invoice.periodKey),
                  amount: invoice.total,
                  entryDate: wibMidnight(),
                  dateLabel,
                  dateSort: dateSortFromLabel(dateLabel),
                  propertyId: room.propertyId,
                },
              });
              const json = toClientCashEntry(entry);
              cashEntryJsons.push(json);
              if (!cashEntryJson) cashEntryJson = json;
            } catch (err) {
              if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
                console.log("[api/tenants] pemasukan invoice", invoice.id, "sudah tercatat di kas");
              } else {
                // Self-heal GET /api/cash (PASS 1) mem-backfill entri invoice
                // lunas ini otomatis — pelunasan tidak digagalkan.
                console.error("[api/tenants] pencatatan kas invoice perpanjangan gagal:", err);
              }
            }
          }
          if (ensuredAny) {
            // Pembayaran periode terbayar → pill kamar kembali hijau (derive
            // dinamis room-status-sync tetap menaikkan alarm bila siklus
            // berikutnya benar-benar lewat tempo).
            await db.room
              .update({ where: { id: roomId }, data: { status: "lunas" } })
              .catch(() => null);
          } else if (!allAlreadyPaid) {
            // Tidak ada invoice yang berhasil dipastikan padahal ada periode
            // belum lunas → fallback entri agregat legacy.
            await recordLegacyRenewEntry();
          }
          // allAlreadyPaid = semua periode siklus ternyata sudah lunas →
          // tidak ada pemasukan baru yang layak dicatat (anti-dobel).
          }
        }
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          console.log("[api/tenants] pemasukan perpanjangan kamar", roomId, "sudah tercatat di kas");
        } else {
          console.error("[api/tenants] pencatatan perpanjangan gagal (diabaikan):", err);
          // Fallback terakhir HANYA bila belum ada satu pun invoice/entri yang
          // berhasil — menghindari pendobelan dengan entri per-invoice.
          if (ensuredInvoiceJsons.length === 0 && cashEntryJsons.length === 0) {
            try {
              await recordLegacyRenewEntry();
            } catch (err2) {
              console.error("[api/tenants] fallback entri perpanjangan juga gagal:", err2);
            }
          }
        }
      }
    }

    const updated = await db.room.findUniqueOrThrow({
      where: { id: roomId },
      include: { tenant: true, invoices: { orderBy: { periodKey: "desc" }, take: 1 } },
    });
    return NextResponse.json({
      room: toClientRoom(updated),
      ...(cashEntryJson ? { cashEntry: cashEntryJson } : {}),
      ...(cashEntryJsons.length > 0 ? { cashEntries: cashEntryJsons } : {}),
      // Invoice lunas hasil perpanjangan — kwitansi langsung muncul di
      // Tagihan & Invoice tanpa reload (frontend menggabungkan ke state).
      ...(ensuredInvoiceJsons.length > 0 ? { invoices: ensuredInvoiceJsons } : {}),
    });
  } catch (err) {
    console.error("[api/tenants PATCH]", err);
    return NextResponse.json({ error: "Gagal memperbarui data penyewa." }, { status: 500 });
  }
}

// ── DELETE (check-out) ───────────────────────────────────────────────────────

export async function DELETE(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return unauthorized();
    await ensureSeedForUser(user);
    const propertyIds = await getOwnedPropertyIds(user);
    const roomId = request.nextUrl.searchParams.get("roomId");
    if (!roomId) {
      return NextResponse.json({ error: "Parameter ?roomId= wajib diisi." }, { status: 400 });
    }
    const room = await db.room.findFirst({
      where: { id: roomId, propertyId: { in: propertyIds } },
      include: { tenant: true },
    });
    if (!room) {
      return NextResponse.json({ error: `Kamar "${roomId}" tidak ditemukan.` }, { status: 404 });
    }
    if (!room.tenant) {
      return NextResponse.json({ error: `Kamar ${roomId} memang sudah kosong.` }, { status: 409 });
    }

    const tenantName = room.tenant.name;
    await db.tenant.delete({ where: { roomId } }); // arsip riwayat tagihan tetap ada
    const updated = await db.room.update({
      where: { id: roomId },
      data: {
        status: "kosong",
        contractDuration: null,
        contractStart: null,
        contractEnd: null,
        nextBillingDate: null,
        deposit: 0,
        depositHeld: false,
        depositStatus: null,
      },
      include: { tenant: true, invoices: { orderBy: { periodKey: "desc" }, take: 1 } },
    });

    return NextResponse.json({ room: toClientRoom(updated), checkedOut: tenantName });
  } catch (err) {
    console.error("[api/tenants DELETE]", err);
    return NextResponse.json({ error: "Gagal memproses check-out penyewa." }, { status: 500 });
  }
}
