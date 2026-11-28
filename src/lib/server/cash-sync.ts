// ─────────────────────────────────────────────────────────────────────────────
// Self-heal Buku Kas — backfill pemasukan sewa yang belum tercatat
//
// Masalah: pembayaran sewa bisa tercatat lunas (invoice berstatus "lunas",
// kamar hijau, nextBillingDate maju) TANPA entri pemasukan di Buku Kas —
// akibat jalur pembayaran lama sebelum pencatatan otomatis ada, pencatatan
// yang gagal di tengah request, atau check-in/perpanjangan lewat versi lama.
// Buku Kas tampak kosong (Total Pemasukan Rp0) padahal ada pemasukan.
//
// Solusi DUA pass (lihat syncMissingRentalIncome):
//   PASS 1 per INVOICE — setiap invoice lunas wajib punya entri kasnya.
//   PASS 2 per KAMAR per BULAN (period-aware) — setiap bulan siklus terbayar
//     kamar terisi wajib punya bukti pemasukan; bulan yang belum ada buktinya
//     di-backfill dgn tanggal jatuh tempo siklusnya. Menyembuhkan kasus
//     "14-15 kamar check-in Okt, diperpanjang Nov, kas Nov kosong" yang oleh
//     sinkron lama (satu entri per kamar seumur kamar) tak pernah terheal.
//
// KONTRAK DEDUP & ATRIBUSI (selaras dgn src/lib/cash-dedup.ts):
//   • Dedup non-destruktif saat baca berbasis KUNCI (properti + kamar +
//     PERIODE BULAN) — bukan kecocokan teks deskripsi: deskripsi pelunasan
//     invoice (KM-AUTO-INV-…, nama/nominal dari invoice) dan backfill
//     sinkronisasi (KM-ROOMSYNC2-…, nama/nominal dari kamar) boleh berbeda
//     teks utk kamar & bulan yang sama tanpa mendobelkan tampilan. Prioritas:
//     invoice lunas menang; entri kamar & bulan yang sama dgn invoice
//     disembunyikan (lihat applyRentalIncomeDedup).
//   • Atribusi bulan di filter Buku Kas mengikuti PERIODE TAGIHAN di
//     deskripsi — invoice periode Okt 2026 yang baru lunas Nov 2026 tetap
//     terhitung di Okt, sehingga total Sewa Kamar bulanan = angka "Sudah
//     Diterima" Tagihan & Invoice periode yang sama. Tanggal entri tetap
//     tanggal kas riil (paidAt) — tampil per baris utk verifikasi.
//
// Semua entri otomatis ber-id deterministik → IDEMPOTEN: dijalankan berapa
// kali pun (otomatis saat GET /api/cash, manual via POST /api/cash/sync)
// buku kas tidak pernah mendobel.
//
// Ringan: 3–4 query baca + create hanya utk yang benar-benar belum tercatat.
// Fail-open: kegagalan heal tidak pernah menjatuhkan endpoint pemanggil.
// ─────────────────────────────────────────────────────────────────────────────

import { Prisma } from "@prisma/client";
import { db } from "@/lib/prisma";
import {
  normalizeRoomKey,
  periodMonthsFromDescription,
  roomKeyFromDescription,
  roomSlugFromId,
} from "@/lib/cash-dedup";
import { dateSortFromLabel } from "@/lib/kost-cashflow";
import { dateToLabel, wibDateLabel, wibDateParts, wibMidnight } from "@/lib/kost-data";
import { periodLabelFromKey, periodShortLabel } from "@/lib/kost-invoices";
import { advanceOneCycle, stepBackOneCycle } from "@/lib/room-status";

/** ID deterministik & idempoten utk entri kas otomatis dari invoice —
 *  "#INV-202611-101" → "KM-AUTO-INV-202611-101". Semua jalur pencatatan
 *  otomatis (Tandai Lunas, check-in, self-heal) memakai id yang SAMA untuk
 *  invoice yang sama → create kedua kena P2002 dan diabaikan — buku kas
 *  tidak pernah dobel. */
export function autoCashId(invoiceId: string): string {
  return `KM-AUTO-${invoiceId.replace(/[^A-Za-z0-9-]/g, "")}`;
}

/** ID deterministik utk entri kas perpanjangan sewa (tanpa invoice) —
 *  kamar yang sama + akhir kontrak yang sama = satu pembayaran yang sama →
 *  retry/eksekusi ganda tidak pernah mendobelkan pemasukan. */
export function renewalCashId(roomId: string, newEnd: Date): string {
  const slug = roomId.replace(/[^A-Za-z0-9-]/g, "") || "room";
  const { year, month, day } = wibDateParts(newEnd);
  const stamp = `${year}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
  return `KM-AUTO-RENEW-${slug}-${stamp}`;
}

/** Deskripsi kanonik pemasukan PERPANJANGAN sewa — format konsisten lintas
 *  jalur (server PATCH /api/tenants & cermin demo):
 *  "Perpanjangan sewa Kamar 02 - Budi Santoso (Periode Nov 2026)" */
export function renewalIncomeDescription(
  nomor: string,
  tenantName: string | null | undefined,
  periodKey?: string | null,
): string {
  const period = periodKey ? ` (Periode ${periodShortLabel(periodKey)})` : "";
  return `Perpanjangan sewa Kamar ${nomor} - ${tenantName?.trim() || "Penyewa"}${period}`;
}

/** Batas bulan per entri utk backfill kwitansi perpanjangan — sanity guard
 *  (deskripsi rentang panjang tidak boleh melahirkan ratusan invoice). */
const RENEW_BACKFILL_MAX_MONTHS = 12;

export interface RenewInvoiceSyncResult {
  /** Invoice lunas BARU yang dibuatkan dari entri perpanjangan lama */
  created: number;
  /** Invoice draft/belum-bayar periode terkait yang langsung dilunasi */
  markedPaid: number;
  scanned: number;
}

/** ID deterministik & idempoten utk entri kas hasil SINKRONISASI level kamar
 *  PER SIKLUS — satu kamar + satu tanggal jatuh tempo = SATU entri backfill,
 *  apa pun berapa kali sync dijalankan → id yang sama, create kedua kena
 *  P2002 dan diabaikan. (Penerus KM-ROOMSYNC-<roomId> yang lama: kini
 *  period-aware — satu entri per bulan siklus, bukan sekali seumur kamar.) */
export function roomCycleSyncCashId(roomId: string, due: Date): string {
  const slug = roomId.replace(/[^A-Za-z0-9-]/g, "") || "room";
  const { year, month, day } = wibDateParts(due);
  const stamp = `${year}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
  return `KM-ROOMSYNC2-${slug}-${stamp}`;
}

/** Deskripsi kanonik pemasukan sewa — format konsisten lintas jalur:
 *  "Pembayaran sewa Kamar 101 - Budi Santoso (Sewa Nov 2026)" */
export function rentalIncomeDescription(
  nomor: string,
  tenantName: string | null | undefined,
  periodKey?: string | null,
): string {
  const period = periodKey ? ` (Sewa ${periodShortLabel(periodKey)})` : "";
  return `Pembayaran sewa Kamar ${nomor} - ${tenantName?.trim() || "Penyewa"}${period}`;
}

export interface CashSyncResult {
  created: number;
  scanned: number;
}

const EMPTY_RESULT: CashSyncResult = { created: 0, scanned: 0 };

/** Rentang eksplisit sinkronisasi — dikirim tombol "Sinkronkan Data Sewa"
 *  dari tampilan Buku Kas (periode aktif). ISO "yyyy-mm-dd"; null = tanpa
 *  batas di sisi itu ("Semua Waktu"). */
export interface CashSyncRange {
  fromISO?: string | null;
  toISO?: string | null;
}

/** Sinkronkan pemasukan sewa yang hilang utk scope properti owner — DUA pass:
 *
 *  PASS 1 (per invoice): setiap invoice "lunas" adalah bukti pembayaran →
 *  wajib punya SATU entri pemasukan dgn tanggal paidAt persis (atribusi bulan
 *  mengikuti periode di deskripsi saat filter — lihat kontrak di header).
 *
 *  PASS 2 (per kamar per BULAN — period-aware): setiap kamar TERISI wajib
 *  punya bukti pemasukan di setiap bulan siklusnya yang sudah terbayar
 *  (tanggal tempo siklus < anchor "terbayar sampai" = nextBillingDate/
 *  contractEnd). Kasus nyata yang memicu perbaikan ini: 14-15 kamar check-in
 *  Okt 2026 lalu DIPERPANJANG Nov 2026 — sinkron lama hanya membuat SATU
 *  entri backfill per kamar (seumur kamar, KM-ROOMSYNC-<roomId>) sehingga
 *  bulan November tidak pernah lahir walau tombol sync ditekan berkali-kali.
 *  Tanggal entri = tanggal jatuh tempo siklus bulan tsb; nominal = harga sewa
 *  kamar per siklus. Siklus bertanggal masa depan DILEWATI (jangan mencatat
 *  pemasukan yang belum terjadi); kamar menunggak hanya di-backfill untuk
 *  bulan-bulan siklus TERDAHULU yang terbayar, bukan siklus berjalan.
 *
 *  Bukti "bulan M kamar R sudah tercatat" (cukup salah satu):
 *   a. entri masuk bulan M di properti yang sama dgn deskripsi menyebut
 *      "Kamar <nomor>" (uji batas kata — "Kamar 02" tidak cocok "Kamar 02-10");
 *   b. entri masuk bulan M ber-id deterministik milik kamar R
 *      (KM-AUTO-RENEW-<slug>-* / KM-ROOMSYNC-<slug> / KM-ROOMSYNC2-<slug>-*);
 *   c. entri masuk bulan M nominal persis harga kamar + deskripsi menyebut
 *      nama penyewa (catatan manual pemilik tanpa nomor kamar);
 *   d. kamar punya invoice lunas periodKey = M — PASS 1 yang mencatat entri
 *      (paidAt bisa jatuh di bulan lain bila dibayar telat; jangan dobel).
 *
 *  Atribusi PERIODE DESKRIPSI (perbaikan laporan dobel Nov 2026): entri yang
 *  ter-atribusi ke kamar R menutup SEMUA bulan yang disebut deskripsinya —
 *  bukan hanya bulan tanggal entri. Tagihan dibayar telat ("… (Sewa Okt 2026)"
 *  ber-tanggal Nov) dan perpanjangan multi-siklus ("… (Periode Okt 2026 –
 *  Des 2026)", nominal 3× tarif) mencakup bulan-bulan siklusnya — tanpa ini
 *  bulan-bulan tsb di-backfill ULANG padahal sudah terbayar (dobel kas).
 *
 *  Tanpa `range` (auto-heal GET /api/cash) hanya jendela 3 bulan terakhir
 *  (bulan berjalan −2 … berjalan) — aman dari backfill massal bertahun-tahun
 *  pada data lama; tombol manual mengirim rentang eksplisit dari tampilan.
 *
 *  IDEMPOTEN: id deterministik (KM-AUTO-… / KM-ROOMSYNC2-…-<yyyyMMdd>) +
 *  P2002 → dijalankan berapa kali pun (otomatis saat GET /api/cash, manual
 *  via POST /api/cash/sync) buku kas tidak pernah mendobel. */
export async function syncMissingRentalIncome(
  propertyIds: string[],
  range?: CashSyncRange,
): Promise<CashSyncResult> {
  if (propertyIds.length === 0) return EMPTY_RESULT;
  try {
    // 1) Invoice lunas milik scope — bukti pembayaran yang wajib tercatat
    const paidInvoices = await db.invoice.findMany({
      where: { propertyId: { in: propertyIds }, status: "lunas", total: { gt: 0 } },
      select: {
        id: true,
        roomId: true,
        propertyId: true,
        total: true,
        paidAt: true,
        periodKey: true,
        tenantName: true,
      },
    });

    // 2) Entri kas masuk milik scope — indeks cakupan (deskripsi utk atribusi
    //    "entri ini milik kamar R bulan M"). Entri propertyId NULL (data lama
    //    pra-multi-cabang) ikut dibaca — atribusinya dijaga ketat (slug global
    //    unik / nomor+penyewa unik) agar tidak salah kamar.
    const masukEntries = await db.cashEntry.findMany({
      where: {
        type: "masuk",
        OR: [{ propertyId: { in: propertyIds } }, { propertyId: null }],
      },
      select: { id: true, propertyId: true, amount: true, dateSort: true, description: true },
    });
    const existingIds = new Set(masukEntries.map((e) => e.id));
    const covered = new Set(
      masukEntries.map((e) => `${e.propertyId ?? ""}|${e.amount}|${e.dateSort}`),
    );

    // 3) Kamar milik scope — nomor utk deskripsi + peta atribusi deskripsi→
    //    kamar (slug id entri lama bisa memakai roomId UUID/CUID atau nomor
    //    versi lain; NOMOR di deskripsi & nama penyewa adalah identitas yang
    //    stabil lintas format id).
    const scopeRooms = await db.room.findMany({
      where: { propertyId: { in: propertyIds } },
      select: { id: true, nomor: true, propertyId: true, tenant: { select: { name: true } } },
    });
    const nomorById = new Map<string, string>();
    for (const r of scopeRooms) nomorById.set(r.id, r.nomor?.trim() || r.id);

    // ── Indeks PASANGAN perpanjangan (anti-dobel level DB) ──────────────────
    // Entri kas ber-id deterministik KM-AUTO-RENEW-<slug>-*/KM-ROOMSYNC2?-*
    // adalah bukti pemasukan PERPANJANGAN (versi lama/fallback agregat tanpa
    // invoice). Invoice yang PERIODEnya sudah dicakup entri tsb — termasuk
    // kwitansi hasil backfill syncMissingRenewInvoices() — TIDAK dibuatkan
    // entri kedua di PASS 1: satu pembayaran = satu baris Buku Kas. Dedup
    // baca (cash-dedup.ts) tetap jaga-jaga lapis kedua di sisi tampilan.
    // Atribusi TIGA LAPIS: slug id → nomor "Kamar <x>" di deskripsi → nama
    // penyewa di deskripsi — entri manual/lama ber-id numerik atau slug yang
    // tidak cocok dgn rooms.id saat ini TETAP dikenali pasangannya.
    const roomAttribution = scopeRooms.map((r) => ({
      propertyId: r.propertyId ?? "",
      slug: r.id.replace(/[^A-Za-z0-9-]/g, "") || "room",
      nomorLower: (r.nomor?.trim() || r.id).toLowerCase(),
      nomorNorm: normalizeRoomKey((r.nomor?.trim() || r.id).toLowerCase()),
      tenantLower: (r.tenant?.name ?? "").trim().toLowerCase(),
    }));
    const renewCoveredMonths = new Set<string>(); // "prop|roomSlug|yyyy-mm"
    for (const e of masukEntries) {
      const months = periodMonthsFromDescription(e.description ?? "");
      if (months.length === 0) {
        const s = String(e.dateSort).padStart(8, "0");
        months.push(`${s.slice(0, 4)}-${s.slice(4, 6)}`);
      }
      const slug = roomSlugFromId(e.id);
      if (slug) {
        for (const m of months) renewCoveredMonths.add(`${e.propertyId ?? ""}|${slug}|${m}`);
        continue;
      }
      // Tanpa slug yang cocok — atribusi via deskripsi (nomor → nama penyewa)
      const descLower = (e.description ?? "").toLowerCase();
      const nomorKey = roomKeyFromDescription(e.description ?? "");
      const nomorNorm = nomorKey ? normalizeRoomKey(nomorKey) : null;
      for (const r of roomAttribution) {
        if (e.propertyId && e.propertyId !== r.propertyId) continue; // isolasi cabang
        const matched =
          (!!nomorKey &&
            (r.nomorLower === nomorKey || (!!nomorNorm && r.nomorNorm === nomorNorm))) ||
          (!!r.tenantLower && descLower.includes(r.tenantLower));
        if (matched) {
          for (const m of months) renewCoveredMonths.add(`${r.propertyId}|${r.slug}|${m}`);
        }
      }
    }

    // ── PASS 1: invoice lunas tanpa entri kas → buatkan (idempoten) ──────────
    let created = 0;
    for (const inv of paidInvoices) {
      const id = autoCashId(inv.id);
      if (existingIds.has(id)) continue; // sudah tercatat (skema deterministik)
      if (!inv.paidAt) continue; // tanpa tanggal bayar — tak bisa ditempatkan
      const wibSort = dateSortFromLabel(wibDateLabel(inv.paidAt));
      const legacySort = dateSortFromLabel(dateToLabel(inv.paidAt)); // label skema lama (server UTC)
      const propKey = inv.propertyId ?? "";
      if (
        covered.has(`${propKey}|${inv.total}|${wibSort}`) ||
        covered.has(`${propKey}|${inv.total}|${legacySort}`)
      ) {
        continue; // sudah tercatat manual / otomatis lama — jangan dobelkan
      }
      // PASANGAN perpanjangan: periode invoice sudah tercatat via entri kas
      // KM-AUTO-RENEW-/KM-ROOMSYNC2- milik kamar yang sama → kwitansinya
      // tampil di Tagihan & Invoice TANPA entri kas kedua (anti-dobel).
      const invSlug = inv.roomId.replace(/[^A-Za-z0-9-]/g, "") || "room";
      if (inv.periodKey && renewCoveredMonths.has(`${propKey}|${invSlug}|${inv.periodKey}`)) {
        continue;
      }
      const dateLabel = wibDateLabel(inv.paidAt);
      try {
        await db.cashEntry.create({
          data: {
            id,
            type: "masuk",
            category: "Sewa Kamar",
            description: rentalIncomeDescription(
              nomorById.get(inv.roomId) ?? inv.roomId,
              inv.tenantName,
              inv.periodKey,
            ),
            amount: inv.total,
            entryDate: wibMidnight(inv.paidAt),
            dateLabel,
            dateSort: wibSort,
            propertyId: inv.propertyId,
          },
        });
        created += 1;
        existingIds.add(id);
        covered.add(`${propKey}|${inv.total}|${wibSort}`);
      } catch (err) {
        // P2002 = request paralel keburu membuat entri yang sama — bukan gagal
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
          console.error("[cash-sync] gagal membuat entri kas utk invoice", inv.id, err);
        }
      }
    }

    // ── PASS 2: per kamar per BULAN (period-aware self-heal) ─────────────────
    // Setiap kamar terisi wajib punya bukti pemasukan utk setiap bulan siklus
    // yang sudah terbayar (due < anchor "terbayar sampai"). Kamar dgn invoice
    // lunas TETAP diproses — invoice hanya membuktikan bulan periodKey-nya;
    // bulan siklus lain (mis. Nov setelah check-in Okt + perpanjangan tanpa
    // invoice) tetap wajib backfill di sini.
    const occupiedRooms = await db.room.findMany({
      where: { propertyId: { in: propertyIds }, status: { not: "kosong" } },
      select: {
        id: true,
        nomor: true,
        propertyId: true,
        price: true,
        contractDuration: true,
        contractStart: true,
        contractEnd: true,
        nextBillingDate: true,
        tenant: { select: { name: true, moveInAt: true } },
      },
    });

    const now = new Date();
    const { year: wibY, month: wibM, day: wibD } = wibDateParts(now);
    const todayWib = new Date(Date.UTC(wibY, wibM - 1, wibD)); // tengah malam WIB

    // Jendela siklus: rentang eksplisit (tombol manual) atau default 3 bulan
    // terakhir (auto-heal). Batas numerik yyyyMMdd — komparabel dgn dateSort.
    const isoToSortKey = (iso: string) => Number(iso.replace(/-/g, ""));
    const explicit = range !== undefined;
    const fromSortBound = explicit
      ? range?.fromISO
        ? isoToSortKey(range.fromISO)
        : null
      : isoToSortKey(`${new Date(Date.UTC(wibY, wibM - 3, 1)).getUTCFullYear()}-${String(new Date(Date.UTC(wibY, wibM - 3, 1)).getUTCMonth() + 1).padStart(2, "0")}-01`);
    const toSortBound = explicit ? (range?.toISO ? isoToSortKey(range.toISO) : null) : null;

    // Bulan yang sudah tercatat per kamar — dari invoice lunas (periodKey) …
    const invoiceMonthsByRoom = new Map<string, Set<string>>();
    for (const inv of paidInvoices) {
      if (!inv.periodKey) continue;
      let set = invoiceMonthsByRoom.get(inv.roomId);
      if (!set) invoiceMonthsByRoom.set(inv.roomId, (set = new Set()));
      set.add(inv.periodKey);
    }

    // … dan dari entri kas masuk yang bisa diatribusikan ke kamar tsb.
    const roomMeta = occupiedRooms.map((room) => ({
      room,
      slug: room.id.replace(/[^A-Za-z0-9-]/g, "") || "room",
      nomorLower: (room.nomor?.trim() || room.id).toLowerCase(),
      tenantLower: (room.tenant?.name ?? "").trim().toLowerCase(),
      propKey: room.propertyId ?? "",
    }));
    const entryMonthsByRoom = new Map<string, Set<string>>();
    const pad2 = (n: number) => String(n).padStart(2, "0");
    for (const e of masukEntries) {
      const sortStr = String(e.dateSort).padStart(8, "0");
      const month = `${sortStr.slice(0, 4)}-${sortStr.slice(4, 6)}`;
      const descLower = (e.description ?? "").toLowerCase();
      const eProp = e.propertyId ?? "";
      for (const meta of roomMeta) {
        if (eProp !== meta.propKey) continue; // isolasi multi-cabang
        let coveredMonth = false;
        // (a) deskripsi menyebut "Kamar <nomor>" — uji batas kata di tiap kemunculan
        const needle = `kamar ${meta.nomorLower}`;
        if (meta.nomorLower) {
          let idx = descLower.indexOf(needle);
          while (idx !== -1) {
            const after = descLower[idx + needle.length] ?? "";
            if (!/[a-z0-9-]/.test(after)) {
              coveredMonth = true;
              break;
            }
            idx = descLower.indexOf(needle, idx + 1);
          }
        }
        // (b) id deterministik milik kamar ini
        if (
          !coveredMonth &&
          (e.id.startsWith(`KM-AUTO-RENEW-${meta.slug}-`) ||
            e.id === `KM-ROOMSYNC-${meta.slug}` ||
            e.id.startsWith(`KM-ROOMSYNC2-${meta.slug}-`))
        ) {
          coveredMonth = true;
        }
        // (c) nominal persis + nama penyewa (catatan manual tanpa nomor kamar)
        if (
          !coveredMonth &&
          meta.tenantLower &&
          e.amount === meta.room.price &&
          descLower.includes(meta.tenantLower)
        ) {
          coveredMonth = true;
        }
        if (coveredMonth) {
          let set = entryMonthsByRoom.get(meta.room.id);
          if (!set) entryMonthsByRoom.set(meta.room.id, (set = new Set()));
          set.add(month);
          // Atribusi PERIODE DESKRIPSI — entri menutup semua bulan siklus yang
          // disebutnya, bukan hanya bulan tanggal entri (lihat komentar atas).
          for (const covered of periodMonthsFromDescription(e.description ?? "")) {
            set.add(covered);
          }
        }
      }
    }

    for (const meta of roomMeta) {
      const room = meta.room;
      if (room.price <= 0) continue; // tanpa tarif — tidak ada yg dicatat

      // Siklus terbayar: due berjalan dari tanggal mulai (masuk penyewa →
      // mulai kontrak) s.d. SATU langkah sebelum anchor "terbayar sampai"
      // (nextBillingDate ?? contractEnd) — due == anchor = siklus BERJALAN
      // yang belum dibayar, BUKAN bukti pemasukan.
      const start = room.tenant?.moveInAt ?? room.contractStart ?? null;
      const anchor = room.nextBillingDate ?? room.contractEnd ?? null;
      const dues: Date[] = [];
      if (start && anchor && anchor.getTime() > start.getTime()) {
        let cursor = new Date(start.getTime());
        let guard = 0;
        while (cursor.getTime() < anchor.getTime() && guard < 240) {
          if (wibMidnight(cursor).getTime() <= todayWib.getTime()) {
            dues.push(new Date(cursor.getTime())); // tanpa siklus masa depan
          }
          cursor = advanceOneCycle(cursor, room.contractDuration);
          guard += 1;
        }
      } else if (!start) {
        // Tanpa jejak tanggal masuk — perilaku lama: satu kandidat dari anchor.
        // Kamar menunggak (anchor lewat) tanpa bukti apa pun DILEWATI — jangan
        // mencatat pemasukan fiktif.
        if (anchor) {
          if (anchor.getTime() >= todayWib.getTime()) {
            const cand = stepBackOneCycle(anchor, room.contractDuration);
            if (wibMidnight(cand).getTime() <= todayWib.getTime()) dues.push(cand);
          }
        } else if (wibMidnight(now).getTime() <= todayWib.getTime()) {
          dues.push(now);
        }
      } else if (start && !anchor) {
        // Ada tanggal masuk tanpa anchor tagihan — pembayaran check-in saja.
        if (wibMidnight(start).getTime() <= todayWib.getTime()) dues.push(start);
      }

      // Kelompokkan per bulan kalender WIB → cek bukti → backfill per siklus
      const duesByMonth = new Map<string, Date[]>();
      for (const due of dues) {
        const { year, month } = wibDateParts(due);
        const key = `${year}-${pad2(month)}`;
        const arr = duesByMonth.get(key);
        if (arr) arr.push(due);
        else duesByMonth.set(key, [due]);
      }

      for (const [monthKey, monthDues] of [...duesByMonth.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        if (invoiceMonthsByRoom.get(room.id)?.has(monthKey)) continue; // (d) jalur invoice
        if (entryMonthsByRoom.get(room.id)?.has(monthKey)) continue; // (a)/(b)/(c)
        for (const due of monthDues) {
          const dateLabel = wibDateLabel(due);
          const sort = dateSortFromLabel(dateLabel);
          if (fromSortBound !== null && sort < fromSortBound) continue;
          if (toSortBound !== null && sort > toSortBound) continue;
          const id = roomCycleSyncCashId(room.id, due);
          if (existingIds.has(id)) continue; // sudah pernah dibuat (idempoten)
          // Deskripsi backfill: siklus Bulanan/Per 3 Bulan/Tahunan menyebut
          // PERIODE bulan siklusnya ("… (Sewa Nov 2026)"); siklus pendek
          // (Mingguan/Harian — bisa beberapa siklus sah dalam SATU bulan)
          // menyebut TANGGAL siklusnya ("… (Sewa 12 Nov 2026)") agar setiap
          // entri tetap unik per pembayaran — dasar dedup yang akurat.
          const shortCycle =
            room.contractDuration === "Mingguan" || room.contractDuration === "Harian";
          const description = shortCycle
            ? `${rentalIncomeDescription(
                room.nomor?.trim() || room.id,
                room.tenant?.name,
                null,
              )} (Sewa ${dateLabel})`
            : rentalIncomeDescription(room.nomor?.trim() || room.id, room.tenant?.name, monthKey);
          try {
            await db.cashEntry.create({
              data: {
                id,
                type: "masuk",
                category: "Sewa Kamar",
                description,
                amount: room.price,
                entryDate: wibMidnight(due),
                dateLabel,
                dateSort: sort,
                // Isolasi multi-cabang — pemasukan milik properti kamar
                propertyId: room.propertyId,
              },
            });
            created += 1;
            existingIds.add(id);
            entryMonthsByRoom.get(room.id)?.add(monthKey);
          } catch (err) {
            if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
              console.error("[cash-sync] gagal membuat entri kas utk kamar", room.id, err);
            }
          }
        }
      }
    }
    return { created, scanned: paidInvoices.length + occupiedRooms.length };
  } catch (err) {
    // Fail-open — self-heal tidak pernah menjatuhkan endpoint pemanggil
    console.error("[cash-sync] self-heal Buku Kas gagal (diabaikan):", err);
    return EMPTY_RESULT;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Backfill KWITANSI — DUA METODE SEKALIGUS (idempoten, aman dijalankan ulang)
//
// Latar (laporan pemilik): kwitansi perpanjangan Kamar 02-10 (Ayesha Nadia
// Savitri, periode Des 2026 – Jan 2027) SUDAH masuk Buku Kas tetapi tidak
// pernah muncul di Tagihan & Invoice — yang tampil hanya #INV-202611-02-10.
// Akar masalah versi lama:
//   1) audit hanya menyentuh entri ber-id KM-AUTO-RENEW-/KM-ROOMSYNC atau
//      deskripsi berawalan "Perpanjangan sewa" — transaksi LAMA (sebelum
//      update) bisa memakai id/prefix lain (KM-AUTO-INV- yang invoice-nya
//      hilang, KM-### manual, kategori lain) dengan deskripsi "Pembayaran
//      sewa Kamar 02-10 - …" sehingga tidak pernah diaudit;
//   2) inferensi periode menyaring siklus "≤ hari ini" — perpanjangan yang
//      DIBAYAR DI DEPAN TEMPO (kas masuk Nov utk periode Des–Jan) menaikkan
//      nextBillingDate melewati bulan berjalan, tetapi siklus Des/Jan dianggap
//      "masa depan" dan tidak pernah dipasangkan → kwitansi tak terbit.
//
// METODE A — dari SELURUH pemasukan sewa di Buku Kas (entry-driven):
//   Pindai SEMUA entri masuk yang berkaitan sewa (kategori "Sewa Kamar" ATAU
//   deskripsi menyebut "sewa"/"perpanjang") apa pun id-nya: KM-AUTO-RENEW-,
//   KM-AUTO-INV-, KM-ROOMSYNC-, KM-### manual, maupun kategori lain. Kamar
//   dicocokkan TIGA LAPIS (slug id → nomor "Kamar <x>" ternormalisasi
//   "02-10" ≡ "2-10" → nama penyewa aktif; wajib unik per scope). Periode
//   yang dibayar: token "(Periode …)/(Sewa …)" di deskripsi (tunggal/
//   rentang/rantai N siklus, nama bulan penuh Indonesia); tanpa token →
//   INFERENSI siklus lanjutan SETELAH invoice lunas terakhir kamar s.d.
//   sebelum anchor (nextBillingDate/contractEnd) — TANPA batas "≤ hari ini"
//   (bayar di depan tempo sah) — dibatasi floor(amount / harga kamar).
//   Khusus KM-AUTO-INV-… YATIM (entri kas ada, invoice pasangannya tidak
//   ada — invoice pernah dihapus/data rusak): kwitansi DIBANGKITKAN lagi
//   memakai id invoice ASLI agar pasangan entri↔invoice pulih sempurna.
//
// METODE B — dari status kontrak penghuni aktif (contract-driven):
//   Setiap kamar TERISI wajib punya kwitansi lunas utk SETIAP bulan siklus
//   terbayar (due < anchor — termasuk siklus yang temponya masih di depan
//   karena dibayar lebih dulu). Bulan yang belum punya kwitansi diterbitkan
//   dgn paidAt = tanggal pembayaran TERAKHIR di Buku Kas yang teratribusi ke
//   kamar tsb utk bulan itu (token periode di deskripsi, atau catatan tanpa
//   token ber-tanggal di bulan tersebut). TANPA bukti pemasukan → TIDAK
//   diterbitkan (kontrak yang dimajukan tanpa pembayaran tidak boleh
//   melahirkan kwitansi & pemasukan fiktif). Kamar siklus Mingguan/Harian
//   dilewati (kwitansi mereka per menginap/per minggu, bukan periode bulanan).
//
// ANTI-DOBEL BUKU KAS (ketat):
//   • Backfill hanya membuat INVOICE — TIDAK PERNAH membuat entri kas baru
//     (pemasukan sudah tercatat oleh entri sumbernya).
//   • Entri sumber DIPERKAYA token "(Periode …)" bila sebelumnya tanpa token
//     (idempoten) → PASS 1 syncMissingRentalIncome (renewCoveredMonths,
//     atribusi ternormalisasi) mengenali pasangan entri↔kwitansi dan TIDAK
//     membuat entri kedua; dedup baca (cash-dedup.ts) & badge "Periode Des
//     2026" Buku Kas ikut mengenali.
//   • Anggaran per entri (claimed ≤ floor(amount / harga)): satu entri tidak
//     pernah dipasangkan ke lebih banyak kwitansi daripada uangnya.
//
// Guard: maksimal RENEW_BACKFILL_MAX_MONTHS periode per entri. IDEMPOTEN:
// @@unique(roomId+periodKey) + indeks invoice pre-load → dijalankan berapa
// kali pun hasilnya sama; fail-open, tidak pernah menjatuhkan pemanggil.
// ─────────────────────────────────────────────────────────────────────────────
export async function syncMissingRenewInvoices(
  propertyIds: string[],
): Promise<RenewInvoiceSyncResult> {
  const EMPTY_RESULT: RenewInvoiceSyncResult = { created: 0, markedPaid: 0, scanned: 0 };
  if (propertyIds.length === 0) return EMPTY_RESULT;
  try {
    // 1) SEMUA entri kas MASUK milik scope (+propertyId null utk data lama) —
    //    kolam bukti Metode A/B. Urut tanggal terlama dulu: settlement &
    //    pemetaan entri berurutan → bulan berurutan. Kandidat bukti sewa =
    //    kategori "Sewa Kamar" ATAU deskripsi menyebut "sewa"/"perpanjang" —
    //    APA PUN id-nya (KM-AUTO-RENEW-/KM-AUTO-INV-/KM-ROOMSYNC/KM-###
    //    manual/kategori lain) agar transaksi lama pra-update tetap diaudit.
    const cashRows = await db.cashEntry.findMany({
      where: {
        type: "masuk",
        OR: [{ propertyId: { in: propertyIds } }, { propertyId: null }],
      },
      orderBy: [{ dateSort: "asc" }, { id: "asc" }],
    });
    const descLowerOf = (d: string | null | undefined) => (d ?? "").trim().toLowerCase();
    const rentalRows = cashRows.filter(
      (e) => e.category === "Sewa Kamar" || /\bsewa\b|perpanjang/i.test(e.description ?? ""),
    );
    if (rentalRows.length === 0) return EMPTY_RESULT;

    /** Id invoice yatim dari entri KM-AUTO-INV-… — autoCashId menempelkan id
     *  invoice (#INV-202612-02-10 → KM-AUTO-INV-202612-02-10); kebalikannya
     *  mengembalikan "#INV-202612-02-10". Entri yang invoice-nya masih hidup
     *  dilewati; yang yatim (invoice hilang/dihapus) dibangkitkan ulang. */
    const embeddedInvoiceIdOf = (id: string): string | null =>
      id.startsWith("KM-AUTO-INV-") ? `#${id.slice("KM-AUTO-".length)}` : null;

    // 2) Kamar milik scope (+penyewa) — peta slug, nomor & nama penyewa
    const rooms = await db.room.findMany({
      where: { propertyId: { in: propertyIds } },
      include: { tenant: true },
      orderBy: { id: "asc" },
    });
    const roomBySlug = new Map<string, (typeof rooms)[number]>();
    for (const room of rooms) {
      const slug = room.id.replace(/[^A-Za-z0-9-]/g, "") || "room";
      if (!roomBySlug.has(slug)) roomBySlug.set(slug, room);
    }
    const nomorOf = (room: (typeof rooms)[number]) => room.nomor?.trim() || room.id;
    const nomorLowerOf = (room: (typeof rooms)[number]) => nomorOf(room).toLowerCase();
    const tenantLowerOf = (room: (typeof rooms)[number]) =>
      (room.tenant?.name ?? "").trim().toLowerCase();

    /** Nama penyewa di deskripsi kanonik — "… Kamar 02-10 - Ayesha Nadia
     *  Savitri (Periode …)" → "Ayesha Nadia Savitri" (null bila tak terurai). */
    const tenantNameFromDescription = (description: string): string | null => {
      const m = /\bkamar\s+[^()]*?\s*[-–—]\s*([^()]+?)\s*(?:\(|$)/i.exec(description);
      const name = m?.[1]?.trim();
      return name ? name : null;
    };

    /** Kamar pemilik entri — TIGA LAPIS (slug id → nomor ternormalisasi di
     *  deskripsi → nama penyewa aktif). Dipakai Metode A & B dengan aturan
     *  yang persis sama; kandidat ganda → null (aman, tidak menebak). */
    const resolveRoomOf = (entry: (typeof cashRows)[number]): (typeof rooms)[number] | null => {
      const slug = roomSlugFromId(entry.id);
      if (slug) {
        const bySlug = roomBySlug.get(slug);
        if (bySlug) return bySlug;
      }
      const inScope = (r: (typeof rooms)[number]) =>
        !entry.propertyId || r.propertyId === entry.propertyId;
      // Deskripsi → nomor kamar aktif — TERNORMALISASI ("02-10" ≡ "2-10";
      // slug id lama bisa memakai roomId UUID/CUID atau nomor versi lain).
      const nomorKey = roomKeyFromDescription(entry.description ?? "");
      if (nomorKey) {
        const candidates = rooms.filter(
          (r) => inScope(r) && normalizeRoomKey(nomorLowerOf(r)) === normalizeRoomKey(nomorKey),
        );
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1) return null; // ganda → batal, tak menebak
        // nomor tak dikenali — jatuh ke nama penyewa di deskripsi
      }
      // Deskripsi → nama penyewa aktif (deskripsi tanpa nomor kamar)
      const descLower = descLowerOf(entry.description);
      if (descLower) {
        const candidates = rooms.filter(
          (r) => inScope(r) && !!tenantLowerOf(r) && descLower.includes(tenantLowerOf(r)),
        );
        if (candidates.length === 1) return candidates[0];
      }
      return null;
    };

    // 3) Indeks invoice milik scope — anti-dobel @@unique(roomId+periodKey)
    //    tanpa query per periode (pre-load sekali, dimutakhirkan lokal saat
    //    run). lastLunasPeriodByRoom = bulan lunas TERAKHIR per kamar — dasar
    //    inferensi "siklus lanjutan" (entri tanpa token membayar bulan tepat
    //    setelah kwitansi terakhirnya).
    const invoiceRows = await db.invoice.findMany({
      where: { propertyId: { in: propertyIds } },
      select: { id: true, roomId: true, periodKey: true, status: true },
    });
    const invoiceIndex = new Map<string, { id: string; status: string }>();
    const existingInvoiceIds = new Set<string>();
    const lastLunasPeriodByRoom = new Map<string, string>();
    for (const inv of invoiceRows) {
      existingInvoiceIds.add(inv.id);
      invoiceIndex.set(`${inv.roomId}|${inv.periodKey}`, { id: inv.id, status: inv.status });
      if (inv.status === "lunas") {
        const cur = lastLunasPeriodByRoom.get(inv.roomId);
        if (!cur || inv.periodKey > cur) lastLunasPeriodByRoom.set(inv.roomId, inv.periodKey);
      }
    }

    // 4) Bulan siklus TERBAYAR per kamar (memoized, dihitung malas) — due <
    //    anchor (nextBillingDate/contractEnd) TANPA batas "≤ hari ini":
    //    perpanjangan dibayar DI DEPAN tempo menaikkan anchor melewati bulan
    //    berjalan (kas masuk Nov utk periode Des–Jan) — siklus Des/Jan itu
    //    SUDAH TERBAYAR dan wajib punya kwitansi walau temponya belum tiba.
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const monthKeyOfDate = (d: Date): string => {
      const { year, month } = wibDateParts(d);
      return `${year}-${pad2(month)}`;
    };
    const monthOfEntry = (e: (typeof cashRows)[number]): string => {
      const s = String(e.dateSort).padStart(8, "0");
      return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
    };
    // Uang diterima pada tanggal transaksi kas entri (bukan hari sync).
    const paidAtOf = (e: (typeof cashRows)[number]): Date =>
      e.entryDate ??
      (() => {
        const s = String(e.dateSort).padStart(8, "0");
        return new Date(
          Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))),
        );
      })();
    const isShortCycleRoom = (room: (typeof rooms)[number]): boolean =>
      room.contractDuration === "Mingguan" || room.contractDuration === "Harian";

    const paidCycleMonthsByRoom = new Map<string, string[]>();
    const paidCycleMonthsOf = (room: (typeof rooms)[number]): string[] => {
      const cached = paidCycleMonthsByRoom.get(room.id);
      if (cached) return cached;
      const months: string[] = [];
      const seen = new Set<string>();
      const push = (d: Date) => {
        const key = monthKeyOfDate(d);
        if (!seen.has(key)) {
          seen.add(key);
          months.push(key); // urut siklus = urut naik (oldest-first)
        }
      };
      const start = room.tenant?.moveInAt ?? room.contractStart ?? null;
      const anchor = room.nextBillingDate ?? room.contractEnd ?? null;
      if (start && anchor && anchor.getTime() > start.getTime()) {
        let cursor = new Date(start.getTime());
        let guard = 0;
        while (cursor.getTime() < anchor.getTime() && guard < 240) {
          push(cursor);
          cursor = advanceOneCycle(cursor, room.contractDuration);
          guard += 1;
        }
      }
      paidCycleMonthsByRoom.set(room.id, months);
      return months;
    };

    /** Bulan siklus lanjutan SETELAH kwitansi lunas terakhir kamar — entri
     *  tanpa token periode membayar bulan-bulan tepat setelah riwayat lunasnya
     *  (bukan bulan kuno sebelum riwayat dimulai). Tanpa kwitansi sama sekali →
     *  dari siklus pertama (settlement kronologis). Urut tua → baru. */
    const continuationMonthsOf = (room: (typeof rooms)[number]): string[] => {
      const all = paidCycleMonthsOf(room);
      const lastPaid = lastLunasPeriodByRoom.get(room.id);
      return lastPaid ? all.filter((m) => m > lastPaid) : all;
    };

    // ── Anggaran per entri — satu entri kas tak boleh dipasangkan ke lebih
    //    banyak kwitansi daripada uangnya (floor(amount / harga kamar)). Metode
    //    A & B berbagi pembukuan ini agar tidak saling melampaui.
    const claimedByEntry = new Map<string, number>();
    const affordableOf = (entry: (typeof cashRows)[number], room: (typeof rooms)[number]): number =>
      Math.max(1, Math.floor(entry.amount / room.price));
    const remainingOf = (entry: (typeof cashRows)[number], room: (typeof rooms)[number]): number =>
      Math.max(0, affordableOf(entry, room) - (claimedByEntry.get(entry.id) ?? 0));
    const claim = (entryId: string, n: number) =>
      claimedByEntry.set(entryId, (claimedByEntry.get(entryId) ?? 0) + n);

    let created = 0;
    let markedPaid = 0;
    const usedIds = new Set<string>(); // anti-tabrakan id antar periode/kamar run ini

    /** Terbitkan/lunasi SATU kwitansi (room, periodKey) — idempoten. forceId
     *  dipakai utk kebangkitan invoice yatim (KM-AUTO-INV-… tanpa pasangan):
     *  id invoice ASLI dipulihkan agar autoCashId(entri) ↔ invoice cocok
     *  persis dan PASS 1 tidak pernah membuat entri kas kedua. */
    const ensureLunasInvoice = async (
      room: (typeof rooms)[number],
      periodKey: string,
      paidAt: Date,
      opts?: { forceId?: string; tenantName?: string | null; tenantPhone?: string | null },
    ): Promise<boolean> => {
      const indexKey = `${room.id}|${periodKey}`;
      const existing = invoiceIndex.get(indexKey);
      if (existing?.status === "lunas") return false; // kwitansi sudah ada — idempoten
      try {
        if (existing) {
          // Tagihan periode itu sudah ada (draft/belum bayar/menunggak) —
          // langsung dilunasi; rincian add-on yang sudah ada dipertahankan.
          await db.invoice.update({
            where: { id: existing.id },
            data: { status: "lunas", paidAt, dayOffset: null },
          });
          invoiceIndex.set(indexKey, { id: existing.id, status: "lunas" });
          markedPaid += 1;
        } else {
          const [yy, mm] = periodKey.split("-").map(Number);
          if (!yy || !mm) return false;
          // Id beres: "#INV-202612-02-10" persis bila bebas; kalau sudah
          // dipakai → suffix -SYNC, lalu -2/-3 (arsip tidak pernah tertimpa).
          const baseInvoiceId = `#INV-${periodKey.replace("-", "")}-${nomorOf(room)}`;
          let invoiceId = opts?.forceId ?? baseInvoiceId;
          if (
            usedIds.has(invoiceId) ||
            existingInvoiceIds.has(invoiceId) ||
            (await db.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } }))
          ) {
            invoiceId = `${baseInvoiceId}-SYNC`;
            let seq = 2;
            while (
              usedIds.has(invoiceId) ||
              existingInvoiceIds.has(invoiceId) ||
              (await db.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } }))
            ) {
              invoiceId = `${baseInvoiceId}-${seq}`;
              seq += 1;
            }
          }
          usedIds.add(invoiceId);
          existingInvoiceIds.add(invoiceId);
          await db.invoice.create({
            data: {
              id: invoiceId,
              roomId: room.id,
              // Isolasi multi-cabang — kwitansi milik properti kamar
              propertyId: room.propertyId,
              tenantName: opts?.tenantName ?? room.tenant?.name ?? null,
              tenantPhone: opts?.tenantPhone ?? room.tenant?.phone ?? null,
              roomType: room.type,
              periodLabel: periodLabelFromKey(periodKey),
              periodKey,
              dueDate: new Date(yy, mm - 1, 1), // awal periode (kwitansi lunas tak menampilkan ini)
              status: "lunas",
              dayOffset: null,
              paidAt,
              total: room.price,
              lines: { create: [{ label: "Sewa Kamar", amount: room.price }] },
            },
          });
          invoiceIndex.set(indexKey, { id: invoiceId, status: "lunas" });
          created += 1;
        }
        const curLast = lastLunasPeriodByRoom.get(room.id);
        if (!curLast || periodKey > curLast) lastLunasPeriodByRoom.set(room.id, periodKey);
        return true;
      } catch (err) {
        // P2002 = request paralel keburu membuat/melunasi invoice yang sama — bukan gagal
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
          console.error("[cash-sync] gagal backfill kwitansi perpanjangan kamar", room.id, periodKey, err);
        }
        return false;
      }
    };

    /** Pengayaan deskripsi entri dgn token kanonik "(Periode …)" — idempoten
     *  (hanya bila belum ada token). PASS 1 (renewCoveredMonths), dedup baca
     *  (cash-dedup.ts) & badge "Periode Des 2026" Buku Kas mengenali pasangan
     *  entri↔kwitansi dari token ini — anti-dobel kas. Salinan deskripsi
     *  lokal ikut dimutakhirkan agar atribusi lanjutan konsisten. */
    const enrichWithPeriod = async (
      entry: (typeof cashRows)[number],
      months: string[],
    ): Promise<void> => {
      if (months.length === 0) return;
      if (/\(\s*(?:Sewa|Periode)\s/i.test(entry.description ?? "")) return;
      const span =
        months.length === 1
          ? periodShortLabel(months[0])
          : `${periodShortLabel(months[0])} – ${periodShortLabel(months[months.length - 1])}`;
      const base = (entry.description ?? "").trim() || "Pembayaran sewa";
      const updated = `${base} (Periode ${span})`;
      await db.cashEntry
        .update({ where: { id: entry.id }, data: { description: updated } })
        .catch(() => null); // pengayaan — kegagalan tak menjatuhkan sync
      entry.description = updated;
    };

    // ── METODE A — dari seluruh pemasukan sewa di Buku Kas ──────────────────
    // Setiap entri sewa (apa pun id/kategorinya) yang bisa dipasangkan ke kamar
    // aktif wajib punya kwitansi lunas utk periodenya: token deskripsi →
    // inferensi siklus lanjutan. paidAt = tanggal transaksi kas (uang diterima
    // hari itu) — kwitansi jujur walau dibayar jauh sebelum/tempo.
    for (const entry of rentalRows) {
      // Pasangan invoice KM-AUTO-INV-… masih hidup → kwitansinya sudah ada
      // (entri lahir BERSAMA invoice-nya) — idempoten, jangan disentuh.
      const embedded = embeddedInvoiceIdOf(entry.id);
      if (embedded && existingInvoiceIds.has(embedded)) continue;

      const room = resolveRoomOf(entry);
      if (!room || room.price <= 0) continue; // kamar tak teridentifikasi / tanpa tarif

      // ── Periode yang dibayar: token deskripsi → inferensi siklus lanjutan ──
      const parsedMonths = periodMonthsFromDescription(entry.description ?? "");
      let months: string[];
      if (parsedMonths.length > 0) {
        months = parsedMonths;
      } else if (embedded) {
        // Entri otomatis KM-AUTO-INV- selalu lahir ber-token periode; yatim
        // tanpa token = data rusak — jangan menebak periode yang dibayar.
        continue;
      } else if (isShortCycleRoom(room)) {
        // Siklus Mingguan/Harian tanpa token — kwitansi utk bulan tanggal
        // entri (beberapa pembayaran dalam satu bulan sah).
        months = [monthOfEntry(entry)];
      } else {
        // Deskripsi lama tanpa periode — kwitansi utk siklus lanjutan setelah
        // invoice lunas terakhir (nextBillingDate yang sudah maju membuktikan
        // siklus itu terbayar — TERMASUK yang temponya masih di depan: kas
        // masuk Nov utk periode Des–Jan → kwitansi Des & Jan terbit di sini).
        months = continuationMonthsOf(room);
      }
      if (months.length === 0) continue; // tak ada periode yang bisa dipasangkan

      // Sanity: cap bulan, anggaran entri, dan tidak melebihi nominal tercatat.
      const capped = months.slice(0, RENEW_BACKFILL_MAX_MONTHS);
      const targetMonths = capped.slice(0, Math.min(capped.length, remainingOf(entry, room)));
      if (targetMonths.length === 0) continue;

      const paidAt = paidAtOf(entry);

      // Nama penyewa kwitansi — dari deskripsi entri (bisa penyewa lama utk
      // entri historis), fallback penyewa aktif kamar. Nomor WA hanya dipakai
      // bila nama deskripsi = penyewa aktif (hindari salah kirim kwitansi).
      const descTenantName = tenantNameFromDescription(entry.description ?? "");
      const sameTenant =
        !!descTenantName &&
        !!tenantLowerOf(room) &&
        descTenantName.toLowerCase() === tenantLowerOf(room);
      const invoiceTenantName = descTenantName ?? room.tenant?.name ?? null;
      const invoiceTenantPhone =
        !descTenantName || sameTenant ? room.tenant?.phone ?? null : null;

      const issued: string[] = [];
      for (const periodKey of targetMonths) {
        const ok = await ensureLunasInvoice(room, periodKey, paidAt, {
          ...(embedded ? { forceId: embedded } : {}),
          tenantName: invoiceTenantName,
          tenantPhone: invoiceTenantPhone,
        });
        if (ok) issued.push(periodKey);
      }
      if (issued.length > 0) {
        claim(entry.id, issued.length);
        // Pengayaan deskripsi (atribusi periode hasil inferensi) — token
        // kanonik agar PASS 1, dedup baca & badge Buku Kas mengenali pasangan.
        await enrichWithPeriod(entry, issued);
      }
    }

    // ── METODE B — dari status kontrak penghuni aktif ────────────────────────
    // Jaring pengaman di ATAS Metode A: setiap bulan siklus terbayar kamar
    // terisi (due < anchor, tanpa batas hari ini) wajib punya kwitansi lunas.
    // Bulan yang masih kosong diterbitkan HANYA bila ada bukti pemasukan di
    // Buku Kas yang teratribusi ke kamar tsb utk bulan itu — paidAt = tanggal
    // pembayaran TERAKHIR ("tanggal pembayaran terakhir dari Buku Kas").
    // Tanpa bukti → tidak diterbitkan: jangan mengarang kwitansi/pemasukan
    // fiktif untuk kontrak yang dimajukan tanpa pembayaran.
    const evidenceByRoomMonth = new Map<
      string,
      { entry: (typeof cashRows)[number]; dateSort: number }[]
    >();
    for (const entry of rentalRows) {
      const room = resolveRoomOf(entry);
      if (!room || room.price <= 0) continue;
      const tokens = periodMonthsFromDescription(entry.description ?? "");
      const keys = tokens.length > 0 ? tokens : [monthOfEntry(entry)];
      for (const m of keys) {
        const k = `${room.id}|${m}`;
        const arr = evidenceByRoomMonth.get(k);
        if (arr) arr.push({ entry, dateSort: entry.dateSort });
        else evidenceByRoomMonth.set(k, [{ entry, dateSort: entry.dateSort }]);
      }
    }

    for (const room of rooms) {
      if (!room.tenant || room.price <= 0) continue;
      if (isShortCycleRoom(room)) continue; // kwitansi per menginap/minggu — bukan periode bulanan
      for (const periodKey of paidCycleMonthsOf(room)) {
        if (invoiceIndex.get(`${room.id}|${periodKey}`)?.status === "lunas") continue;
        const candidates = (evidenceByRoomMonth.get(`${room.id}|${periodKey}`) ?? [])
          .slice()
          .sort((a, b) => b.dateSort - a.dateSort); // terbaru dulu = "tanggal pembayaran terakhir"
        const evidence = candidates.find((c) => remainingOf(c.entry, room) > 0);
        if (!evidence) continue; // tanpa bukti kas — jangan mengarang
        const ok = await ensureLunasInvoice(room, periodKey, paidAtOf(evidence.entry), {
          tenantName: room.tenant.name,
          tenantPhone: room.tenant.phone,
        });
        if (ok) {
          claim(evidence.entry.id, 1);
          await enrichWithPeriod(evidence.entry, [periodKey]);
        }
      }
    }

    return { created, markedPaid, scanned: rentalRows.length };
  } catch (err) {
    // Fail-open — self-heal kwitansi tidak pernah menjatuhkan endpoint pemanggil
    console.error("[cash-sync] backfill kwitansi perpanjangan gagal (diabaikan):", err);
    return EMPTY_RESULT;
  }
}
