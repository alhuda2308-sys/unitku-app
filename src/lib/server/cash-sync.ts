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
import { periodMonthsFromDescription, roomKeyFromDescription, roomSlugFromId } from "@/lib/cash-dedup";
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
      for (const r of roomAttribution) {
        if (e.propertyId && e.propertyId !== r.propertyId) continue; // isolasi cabang
        const matched =
          (!!nomorKey && r.nomorLower === nomorKey) ||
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
// Backfill KWITANSI perpanjangan & sewa — entri kas tanpa invoice lunas
//
// Latar (laporan pemilik): kwitansi perpanjangan Kamar 02-10 (Ayesha Nadia
// Savitri, periode Des 2026) yang SUDAH masuk Buku Kas tidak pernah muncul di
// Tagihan & Invoice — yang tampil hanya invoice Nov (#INV-202611-02-10).
// Akar masalahnya dua:
//   1) entri kas perpanjangan versi lama TANPA token periode "(Periode …)" di
//      deskripsi → atribusi jatuh ke bulan TANGGAL entri (Nov) — bulan yang
//      sudah punya invoice → Des tidak pernah dipasangkan;
//   2) pencocokan entri→kamar terlalu bergantung pada slug id entri
//      (KM-AUTO-RENEW-<slug>-…) — slug lama bisa memakai roomId UUID/CUID,
//      nomor versi lain, atau entri ber-id numerik sehingga kamar tak ketemu.
//
// Solusi (dipanggil saat membuka Tagihan & Invoice — GET /api/invoices — dan
// self-heal Buku Kas GET /api/cash + POST /api/cash/sync):
//
// SET ENTRI YANG DIAUDIT (dilebarkan — audit seluruh pola id & deskripsi):
//   • id KM-AUTO-RENEW-… (perpanjangan fallback agregat);
//   • id KM-ROOMSYNC… (backfill sinkronisasi lama);
//   • SEMUA entri berdeskripsi "Perpanjangan sewa …" apa pun id-nya
//     (catatan manual pemilik pun berhak kwitansi);
//   • id KM-AUTO-INV-… SENGAJA DILEWATI — entri itu lahir BERSAMA invoice-nya;
//     invoice yang tak ada berarti sengaja dibatalkan pemilik (jangan
//     dihidupkan ulang).
//   Entri propertyId NULL (data lama pra-multi-cabang) ikut dibaca; kamar
//   dicocokkan ketat (slug global unik / nomor+penyewa unik per scope).
//
// KECOCOKAN ENTRI → KAMAR (TIGA LAPIS, tak bergantung format slug id):
//   1. slug roomId dari id entri;
//   2. NOMOR kamar di deskripsi ("… Kamar 02-10 - …") → rooms.nomor aktif;
//      kandidat ganda (nomor sama lintas cabang dgn propertyId null) → batal
//      (aman, tidak menebak);
//   3. NAMA penyewa aktif di deskripsi (deskripsi tanpa nomor kamar), juga
//      wajib unik.
//
// PERIODE YANG DIBAYAR (urut prioritas):
//   a. token "(Periode …)"/"(Sewa …)" di deskripsi — tunggal, rentang
//      "Des 2026 – Jan 2027", rantai N siklus, nama bulan penuh Indonesia
//      ("Desember 2026") — parsing toleran (monthIndexFromName);
//   b. INFERENSI ANCHOR (baru — memperbaiki kasus laporan): deskripsi tanpa
//      periode → periode disimpulkan dari siklus TERBAYAR kamar (due <
//      nextBillingDate/contractEnd, ≤ hari ini) yang BELUM punya invoice
//      lunas, diambil TER-UMUR dulu (settlement tunggakan tertua lebih dulu;
//      beberapa entri perpanjangan berurutan memetakan entri → bulan
//      berurutan tanpa saling meniadakan) — dibatasi floor(amount / harga).
//      nextBillingDate penghuni yang sudah maju ke Des/Jan berarti siklus Des
//      itu TERBAYAR → kwitansi #INV-202612-…-SYNC diterbitkan dgn paidAt =
//      tanggal transaksi kas (uang diterima hari itu).
//   Setelah atribusi inferensi, deskripsi entri DIPERKAYA token "(Periode …)"
//   (idempoten — hanya bila belum ada token) agar PASS 1 (renewCoveredMonths),
//   dedup baca (cash-dedup.ts) & badge "Periode Des 2026" Buku Kas mengenali
//   pasangan entri↔kwitansi. Ini satu-satunya tulisan ke tabel kas.
//
// Entri kas TIDAK dibuatkan baris kedua — pemasukannya SUDAH tercatat oleh
// entri perpanjangan tsb; PASS 1 syncMissingRentalIncome mengenali pasangan
// (renewCoveredMonths, atribusi 3 lapis) agar invoice hasil backfill tidak
// dibuatkan entri kedua → Buku Kas tidak pernah mendobel: kas perpanjangan
// tampil SEKALI, kwitansinya tampil penuh di Tagihan & Invoice (filter Des
// 2026 langsung memuatnya).
//
// Guard: maksimal RENEW_BACKFILL_MAX_MONTHS periode per entri & jumlah bulan
// tidak boleh melebihi nominal tercatat (floor(amount / harga kamar)) —
// kwitansi tidak pernah melebihi pemasukan yang benar-benar masuk. Kamar
// Harian/Mingguan dgn entri agregat tetap di-backfill utk bulan-bulan yang
// disebut deskripsinya (satu kwitansi per bulan kalender).
// IDEMPOTEN: @@unique(roomId+periodKey) + indeks invoice pre-load → dijalankan
// berapa kali pun hasilnya sama; fail-open, tidak pernah menjatuhkan pemanggil.
// ─────────────────────────────────────────────────────────────────────────────
export async function syncMissingRenewInvoices(
  propertyIds: string[],
): Promise<RenewInvoiceSyncResult> {
  const EMPTY_RESULT: RenewInvoiceSyncResult = { created: 0, markedPaid: 0, scanned: 0 };
  if (propertyIds.length === 0) return EMPTY_RESULT;
  try {
    // 1) Entri kas pemasukan sewa milik scope (+propertyId null utk data lama)
    //    — kandidat sumber kwitansi. Urut tanggal terlama dulu: settlement
    //    tunggakan & pemetaan entri-perpanjangan → bulan berurutan.
    const cashRows = await db.cashEntry.findMany({
      where: {
        type: "masuk",
        category: "Sewa Kamar",
        OR: [{ propertyId: { in: propertyIds } }, { propertyId: null }],
      },
      orderBy: [{ dateSort: "asc" }, { id: "asc" }],
    });
    const descLowerOf = (d: string | null | undefined) => (d ?? "").trim().toLowerCase();
    const renewEntries = cashRows.filter((e) => {
      if (e.id.startsWith("KM-AUTO-INV-")) return false; // pelunasan invoice — jangan sentuh
      if (e.id.startsWith("KM-AUTO-RENEW-")) return true;
      if (e.id.startsWith("KM-ROOMSYNC")) return true; // backfill sinkronisasi lama
      return descLowerOf(e.description).startsWith("perpanjangan sewa");
    });
    if (renewEntries.length === 0) return EMPTY_RESULT;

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

    // 3) Indeks invoice milik scope — anti-dobel @@unique(roomId+periodKey)
    //    tanpa query per periode (pre-load sekali, dimutakhirkan lokal saat run).
    const invoiceRows = await db.invoice.findMany({
      where: { propertyId: { in: propertyIds } },
      select: { id: true, roomId: true, periodKey: true, status: true },
    });
    const invoiceIndex = new Map<string, { id: string; status: string }>();
    const existingInvoiceIds = new Set<string>();
    for (const inv of invoiceRows) {
      existingInvoiceIds.add(inv.id);
      invoiceIndex.set(`${inv.roomId}|${inv.periodKey}`, { id: inv.id, status: inv.status });
    }

    // 4) Bulan siklus TERBAYAR per kamar (memoized, dihitung malas) — basis
    //    inferensi periode utk entri berdeskripsi tanpa "(Periode/Sewa …)".
    const paidCycleMonthsByRoom = new Map<string, string[]>();
    const paidCycleMonthsOf = (room: (typeof rooms)[number]): string[] => {
      const cached = paidCycleMonthsByRoom.get(room.id);
      if (cached) return cached;
      const pad2 = (n: number) => String(n).padStart(2, "0");
      const months: string[] = [];
      const seen = new Set<string>();
      const push = (d: Date) => {
        const { year, month } = wibDateParts(d);
        const key = `${year}-${pad2(month)}`;
        if (!seen.has(key)) {
          seen.add(key);
          months.push(key); // urut siklus = urut naik (oldest-first)
        }
      };
      const start = room.tenant?.moveInAt ?? room.contractStart ?? null;
      const anchor = room.nextBillingDate ?? room.contractEnd ?? null;
      const now = new Date();
      const { year: wibY, month: wibM, day: wibD } = wibDateParts(now);
      const todayWib = new Date(Date.UTC(wibY, wibM - 1, wibD));
      if (start && anchor && anchor.getTime() > start.getTime()) {
        let cursor = new Date(start.getTime());
        let guard = 0;
        while (cursor.getTime() < anchor.getTime() && guard < 240) {
          if (wibMidnight(cursor).getTime() <= todayWib.getTime()) push(cursor);
          cursor = advanceOneCycle(cursor, room.contractDuration);
          guard += 1;
        }
      } else if (!start && anchor && anchor.getTime() >= todayWib.getTime()) {
        // Tanpa jejak tanggal masuk — satu kandidat dari anchor (sejajar PASS 2)
        push(stepBackOneCycle(anchor, room.contractDuration));
      }
      paidCycleMonthsByRoom.set(room.id, months);
      return months;
    };

    let created = 0;
    let markedPaid = 0;
    const usedIds = new Set<string>(); // anti-tabrakan id antar periode/kamar run ini

    for (const entry of renewEntries) {
      // ── Pencocokan kamar TIGA LAPIS (slug → nomor deskripsi → nama penyewa)
      const resolveRoom = (): (typeof rooms)[number] | null => {
        const slug = roomSlugFromId(entry.id);
        if (slug) {
          const bySlug = roomBySlug.get(slug);
          if (bySlug) return bySlug;
        }
        const inScope = (r: (typeof rooms)[number]) =>
          !entry.propertyId || r.propertyId === entry.propertyId;
        // Deskripsi → nomor kamar aktif (slug id lama bisa memakai roomId
        // UUID/CUID atau nomor versi lain yang tak cocok dgn rooms.id kini)
        const nomorKey = roomKeyFromDescription(entry.description ?? "");
        if (nomorKey) {
          const candidates = rooms.filter((r) => inScope(r) && nomorLowerOf(r) === nomorKey);
          if (candidates.length === 1) return candidates[0]; // ganda → batal, tak menebak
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
      const room = resolveRoom();
      if (!room || room.price <= 0) continue; // kamar tak teridentifikasi / tanpa tarif

      // ── Periode yang dibayar: token deskripsi → inferensi anchor ──
      const parsedMonths = periodMonthsFromDescription(entry.description ?? "");
      let inferred = false;
      let months: string[];
      if (parsedMonths.length > 0) {
        months = parsedMonths;
      } else {
        // Deskripsi lama tanpa periode — simpan dari siklus terbayar kamar yang
        // belum punya kwitansi lunas (nextBillingDate sudah maju = siklus itu
        // terbayar; invoice hanya Nov → kwitansi Des yang hilang).
        inferred = true;
        months = paidCycleMonthsOf(room).filter((m) => {
          const cur = invoiceIndex.get(`${room.id}|${m}`);
          return !cur || cur.status !== "lunas";
        });
      }
      if (months.length === 0) continue; // tak ada periode yang bisa dipasangkan

      // Sanity: cap bulan & tidak melebihi nominal tercatat (floor siklus).
      const capped = months.slice(0, RENEW_BACKFILL_MAX_MONTHS);
      const affordable = Math.max(1, Math.floor(entry.amount / room.price));
      const targetMonths = capped.slice(0, Math.min(capped.length, affordable));
      if (targetMonths.length === 0) continue;

      // Uang diterima pada tanggal transaksi kas entri (bukan hari sync).
      const paidAt =
        entry.entryDate ??
        (() => {
          const s = String(entry.dateSort).padStart(8, "0");
          return new Date(
            Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))),
          );
        })();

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

      for (const periodKey of targetMonths) {
        const indexKey = `${room.id}|${periodKey}`;
        const existing = invoiceIndex.get(indexKey);
        if (existing?.status === "lunas") continue; // kwitansi sudah ada — idempoten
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
            if (!yy || !mm) continue;
            const baseInvoiceId = `#INV-${periodKey.replace("-", "")}-${nomorOf(room)}-SYNC`;
            let invoiceId = baseInvoiceId;
            let seq = 2;
            while (
              usedIds.has(invoiceId) ||
              existingInvoiceIds.has(invoiceId) ||
              (await db.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } }))
            ) {
              invoiceId = `${baseInvoiceId}-${seq}`;
              seq += 1;
            }
            usedIds.add(invoiceId);
            existingInvoiceIds.add(invoiceId);
            await db.invoice.create({
              data: {
                id: invoiceId,
                roomId: room.id,
                // Isolasi multi-cabang — kwitansi milik properti kamar
                propertyId: room.propertyId,
                tenantName: invoiceTenantName,
                tenantPhone: invoiceTenantPhone,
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
        } catch (err) {
          // P2002 = request paralel keburu membuat/melunasi invoice yang sama — bukan gagal
          if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
            console.error("[cash-sync] gagal backfill kwitansi perpanjangan kamar", room.id, periodKey, err);
          }
        }
      }

      // ── Pengayaan deskripsi (atribusi periode hasil inferensi) ───────────
      // Deskripsi tanpa token periode yang berhasil dipasangkan diberi token
      // kanonik "(Periode …)" — PASS 1 (renewCoveredMonths), dedup baca &
      // badge "Periode Des 2026" Buku Kas mengenali pasangan entri↔kwitansi.
      if (
        inferred &&
        targetMonths.length > 0 &&
        !/\(\s*(?:Sewa|Periode)\s/i.test(entry.description ?? "")
      ) {
        const span =
          targetMonths.length === 1
            ? periodShortLabel(targetMonths[0])
            : `${periodShortLabel(targetMonths[0])} – ${periodShortLabel(targetMonths[targetMonths.length - 1])}`;
        const base =
          (entry.description ?? "").trim() || `Perpanjangan sewa Kamar ${nomorOf(room)}`;
        await db.cashEntry
          .update({ where: { id: entry.id }, data: { description: `${base} (Periode ${span})` } })
          .catch(() => null); // pengayaan — kegagalan tak menjatuhkan sync
      }
    }
    return { created, markedPaid, scanned: renewEntries.length };
  } catch (err) {
    // Fail-open — self-heal kwitansi tidak pernah menjatuhkan endpoint pemanggil
    console.error("[cash-sync] backfill kwitansi perpanjangan gagal (diabaikan):", err);
    return EMPTY_RESULT;
  }
}
