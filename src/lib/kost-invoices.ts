// ─────────────────────────────────────────────────────────────────────────────
// UnitKu — Tagihan & Invoice dataset (demo simulasi)
// Periode DINAMIS — selalu bulan berjalan (new Date()) agar view Tagihan yang
// memfilter periodKey bulan berjalan TIDAK PERNAH kosong (Rp0).
//
// Angka rekonsiliasi persis dengan spesifikasi kartu metrik Tagihan:
//   Total      : Rp16.500.000 (10 invoice)
//   Diterima   : Rp11.500.000 (6 Lunas + 1 Verifikasi) = 70%
//   Belum bayar: Rp5.000.000 (2 Belum Bayar + 1 Menunggak)
//   Pengingat WA terkirim: 18
// ─────────────────────────────────────────────────────────────────────────────

import { MONTH_NAMES, addMonths } from "./kost-data";
import { BRAND_WA_FOOTER } from "./brand";
import { advanceOneCycle } from "./room-status";

export type InvoiceStatus =
  | "belumBayar" // baru di-generate, belum jatuh tempo
  | "lunas"
  | "verifikasi"
  | "jatuhTempo"
  | "menunggak";

/** Status invoice yang masih menunggu pembayaran (tombol WA tagih aktif) */
export function isInvoiceUnpaid(inv: Invoice): boolean {
  return inv.status === "belumBayar" || inv.status === "jatuhTempo" || inv.status === "menunggak";
}

/** Sewa harian (Villa/Homestay) — invoice berisi rentang check-in → check-out */
export function isDailyStay(inv: Invoice): boolean {
  return typeof inv.nights === "number" && inv.nights > 0 && !!inv.checkIn && !!inv.checkOut;
}

export interface InvoiceLine {
  label: string;
  amount: number;
}

export interface Invoice {
  id: string; // "#INV-202609-101"
  roomId: string; // kunci internal kamar — TIDAK untuk ditampilkan
  /** Nomor kamar murni (tanpa suffix "(n)") — utk label "Kamar …"; fallback roomId */
  roomNomor?: string;
  tenantName: string | null; // null = kamar kosong (tagihan periode terakhir)
  tenantPhone: string | null;
  roomType: string;
  periodLabel: string; // "1 Sep – 30 Sep 2026"
  periodKey: string; // "2026-09"
  dueDate: string; // "24 Sep 2026"
  lines: InvoiceLine[];
  total: number;
  status: InvoiceStatus;
  /** menunggak = H+n (overdue), jatuhTempo = H-n (due in n days) */
  dayOffset?: number;
  paidAt?: string;
  /** yyyyMMdd — tanggal bayar sortable; "Kwitansi Terakhir" memprioritaskan
   *  paidAt DESC (tanggal pembayaran riil), bukan sekadar periode bulan. */
  paidAtSort?: number;
  /** ISO createdAt — tie-break kwitansi yang terbit paling akhir. */
  createdAtISO?: string;
  // ── Sewa harian (Villa/Homestay) — terisi bila invoice lahir dari check-in harian
  checkIn?: string; // label "1 Okt 2026"
  checkOut?: string; // label "3 Okt 2026"
  nights?: number; // total durasi menginap (malam/hari)
}

// ── Periode dataset — DINAMIS mengikuti bulan & tahun berjalan ─────────────
const DATASET_NOW = new Date();
export const CURRENT_PERIOD_KEY = periodKeyOf(DATASET_NOW);
export const CURRENT_PERIOD_LABEL = periodLabelFromKey(CURRENT_PERIOD_KEY);
/** "202610" — segmen id invoice (#INV-202610-101) */
const PERIOD_ID = `${DATASET_NOW.getFullYear()}${String(DATASET_NOW.getMonth() + 1).padStart(2, "0")}`;
/** 22 → "22 Okt 2026" (label tanggal dalam bulan berjalan) */
const dayLabel = (day: number): string =>
  `${day} ${MONTH_NAMES[DATASET_NOW.getMonth()]} ${DATASET_NOW.getFullYear()}`;

// ── Periode dinamis (mengikuti tanggal berjalan — new Date()) ───────────────

export const FULL_MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
] as const;

/** Date → periodKey "2026-09" */
export function periodKeyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Bulan & tahun berjalan (new Date()) — default selector periode generator */
export function currentPeriodKey(now: Date = new Date()): string {
  return periodKeyOf(now);
}

/** "2026-09" → "1 Sep – 30 Sep 2026" (label periode sewa) */
export function periodLabelFromKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  const lastDay = new Date(y, m, 0).getDate();
  return `1 ${MONTH_NAMES[m - 1]} – ${lastDay} ${MONTH_NAMES[m - 1]} ${y}`;
}

/**
 * ── Label periode sewa SADAR-SIKLUS PENGHUNI (sinkron tanggal masuk) ────────
 * Label kalender ("1 Des – 31 Des 2026") tidak cocok utk penghuni yang masuk
 * di tanggal tengah bulan: kontrak mulai 25 Okt 2026 → siklus bulanan
 * berjalan 25 → 24, sehingga pembayaran siklus Des 2026 menutup masa sewa
 * "25 Des 2026 – 24 Jan 2027" — dan ujungnya 24 Jan 2027 sinkron 100% dgn
 * "Tagihan Berikutnya: 25 Jan 2027" di kartu kontrak.
 *
 * Aturan (murni fungsi — client & server aman):
 *   • mulai  = tanggal siklus (hari masuk penghuni) pada bulan `periodKey`
 *     (clamp ujung bulan — masuk 31 Okt, siklus Feb → mulai 28 Feb);
 *   • akhir  = sehari sebelum siklus berikutnya (mengikuti `contractDuration`
 *     — Bulanan +1 bln, Per 3 Bulan +3, Tahunan +12, Mingguan +7 hari);
 *   • masuk tanggal 1 (atau `cycleDay` tak valid) → format kalender lama
 *     "1 Des – 31 Des 2026" persis seperti sebelumnya.
 * Sewa harian (check-in/check-out per malam) TIDAK lewat fungsi ini —
 * labelnya rentang menginap yang tersimpan sendiri di invoice.
 */
export function cyclePeriodLabel(
  periodKey: string,
  cycleDay: number | null | undefined,
  contractDuration?: string | null,
): string {
  const fallback = periodLabelFromKey(periodKey);
  const day = typeof cycleDay === "number" ? Math.floor(cycleDay) : 0;
  if (day <= 1 || day > 31) return fallback; // tanggal 1 = siklus kalender — label lama
  const [y, m] = periodKey.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return fallback;
  const lastDayOfMonth = new Date(y, m, 0).getDate();
  const start = new Date(y, m - 1, Math.min(day, lastDayOfMonth));
  const nextCycleStart = advanceOneCycle(start, contractDuration);
  const end = new Date(nextCycleStart.getTime() - CYCLE_DAY_MS);
  if (end.getTime() <= start.getTime()) return fallback;
  const sameMonth =
    start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  if (sameMonth) {
    // Gaya ringkas dalam satu bulan: "25 Des – 31 Des 2026"
    const month = MONTH_NAMES[start.getMonth()];
    return `${start.getDate()} ${month} – ${end.getDate()} ${month} ${end.getFullYear()}`;
  }
  // Menyilang bulan/tahun: "25 Des 2026 – 24 Jan 2027"
  return `${start.getDate()} ${MONTH_NAMES[start.getMonth()]} ${start.getFullYear()} – ${end.getDate()} ${MONTH_NAMES[end.getMonth()]} ${end.getFullYear()}`;
}

/** "2026-09" → "September 2026" (nama bulan penuh — template WA) */
export function periodFullLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  return `${FULL_MONTH_NAMES[m - 1]} ${y}`;
}

/** "2026-09" → "Sep 2026" (label ringkas dropdown) */
export function periodShortLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

// ── Sewa MULTI-BULAN (3 / 6 / 12 bulan dibayar lunas sekaligus) ────────────
// Satu kwitansi utk satu pembayaran: nominal = tarif kamar × jumlah bulan,
// rincian berlabel "Sewa Kamar (N Bulan)", periode = rentang siklus.

const CYCLE_DAY_MS = 86_400_000;

/** Jumlah bulan kalender per SATU siklus kontrak — Bulanan 1, Per 3 Bulan 3,
 *  Tahunan 12. Harian/Mingguan bukan siklus bulanan (ditangani jalur lain). */
export function monthsPerCycle(duration?: string | null): number {
  if (duration === "Per 3 Bulan") return 3;
  if (duration === "Tahunan") return 12;
  return 1;
}

/** Label rincian sewa utk durasi N bulan — "Sewa Kamar" / "Sewa Kamar (3 Bulan)" */
export function sewaLineLabel(months: number): string {
  return months > 1 ? `Sewa Kamar (${months} Bulan)` : "Sewa Kamar";
}

/** Deteksi label baris sewa multi-bulan → jumlah bulannya (0 = bukan multi-bulan) */
export function multiMonthOfLabel(label: string): number {
  const m = /^Sewa Kamar \((\d+)\s*Bulan\)/.exec(label);
  return m ? Math.max(1, Number(m[1])) : 0;
}

/** Tarif sewa BULANAN dari satu baris invoice — baris multi-bulan dibagi
 *  durasinya ("Sewa Kamar (3 Bulan)" Rp5.100.000 → Rp1.700.000/bulan). Dipakai
 *  generator tagihan bulanan agar draft periode berikutnya memakai tarif
 *  bulanan, bukan total pembayaran multi-bulan. */
export function monthlySewaOfLine(line: { label: string; amount: number } | undefined): number | null {
  if (!line) return null;
  const n = multiMonthOfLabel(line.label);
  return n > 1 ? Math.round(line.amount / n) : line.amount;
}

/** monthKey "yyyy-mm" digeser +n bulan (aman lintas tahun) */
export function shiftMonthKey(key: string, months: number): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  const total = y * 12 + (m - 1) + months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Rentang pendek utk deskripsi kas & badge periode — "Nov 2026 – Jan 2027"
 *  (N bulan dari startKey). N ≤ 1 → "Nov 2026". Format kanonik yang terbaca
 *  periodMonthsFromDescription (cash-dedup.ts) utk atribusi & anti-dobel. */
export function periodSpanShortLabel(startKey: string, months: number): string {
  if (months <= 1) return periodShortLabel(startKey);
  return `${periodShortLabel(startKey)} – ${periodShortLabel(shiftMonthKey(startKey, months - 1))}`;
}

/** Label periode sewa RENTANG multi-bulan dari tanggal mulai —
 *  "28 Nov 2026 – 27 Feb 2027" (akhir = sehari sebelum mulai + N bulan,
 *  clamp ujung bulan konsisten dgn addMonths/advanceOneCycle). Sinkron dgn
 *  "Tagihan Berikutnya − 1 hari" kartu kontrak. */
export function rangePeriodLabel(start: Date, months: number): string {
  const end = new Date(addMonths(start, Math.max(1, months)).getTime() - CYCLE_DAY_MS);
  if (end.getTime() <= start.getTime()) return periodLabelFromKey(periodKeyOf(start));
  const sameMonth =
    start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  if (sameMonth) {
    const month = MONTH_NAMES[start.getMonth()];
    return `${start.getDate()} ${month} – ${end.getDate()} ${month} ${end.getFullYear()}`;
  }
  return `${start.getDate()} ${MONTH_NAMES[start.getMonth()]} ${start.getFullYear()} – ${end.getDate()} ${MONTH_NAMES[end.getMonth()]} ${end.getFullYear()}`;
}

/** Opsi periode dropdown: bulan berjalan ± (berikutnya & 3 lalu) — dinamis */
export function buildMonthOptions(now: Date = new Date()): { key: string; label: string; tag?: string }[] {
  const options: { key: string; label: string; tag?: string }[] = [];
  for (let offset = 1; offset >= -3; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const key = periodKeyOf(d);
    options.push({
      key,
      label: periodShortLabel(key),
      ...(offset === 0 ? { tag: "Bulan Berjalan" } : {}),
    });
  }
  return options;
}

export const BANK_ACCOUNT = {
  bank: "BCA",
  number: "1234567890",
  holder: "Hendra Wijaya",
};

// ── Status metadata ──────────────────────────────────────────────────────────

export const INVOICE_STATUS_META: Record<
  InvoiceStatus,
  { label: string; pill: string; tabLabel: string }
> = {
  belumBayar: {
    label: "Belum Bayar",
    pill: "bg-zinc-100 text-zinc-700 border-zinc-200",
    tabLabel: "Belum Bayar",
  },
  lunas: {
    label: "Lunas",
    pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
    tabLabel: "Lunas",
  },
  verifikasi: {
    label: "Verifikasi",
    // Kuning/oranye — menonjol di antara Lunas (hijau) & Belum Bayar (abu)
    pill: "bg-amber-50 text-amber-700 border-amber-200",
    tabLabel: "Menunggu Verifikasi",
  },
  jatuhTempo: {
    label: "Jatuh Tempo",
    pill: "bg-amber-50 text-amber-700 border-amber-200",
    tabLabel: "Jatuh Tempo",
  },
  menunggak: {
    label: "Menunggak",
    pill: "bg-rose-50 text-rose-700 border-rose-200",
    tabLabel: "Menunggak",
  },
};

/** Row badge text: "Lunas" / "Menunggak H+2" / "H-3" / "Verifikasi" */
export function invoiceBadgeLabel(inv: Invoice): string {
  if (inv.status === "menunggak" && inv.dayOffset !== undefined) return `Menunggak H+${inv.dayOffset}`;
  if (inv.status === "jatuhTempo" && inv.dayOffset !== undefined) return `H-${inv.dayOffset}`;
  return INVOICE_STATUS_META[inv.status].label;
}

// ── Dataset ──────────────────────────────────────────────────────────────────
// line helpers
const sewa = (amount: number): InvoiceLine => ({ label: "Sewa Kamar", amount });
const listrik = (amount: number): InvoiceLine => ({ label: "Listrik", amount });

function make(
  roomId: string,
  tenantName: string | null,
  tenantPhone: string | null,
  roomType: string,
  dueDay: number,
  lines: InvoiceLine[],
  status: InvoiceStatus,
  opts?: { dayOffset?: number; paidDay?: number }
): Invoice {
  return {
    id: `#INV-${PERIOD_ID}-${roomId}`,
    roomId,
    tenantName,
    tenantPhone,
    roomType,
    periodLabel: CURRENT_PERIOD_LABEL,
    periodKey: CURRENT_PERIOD_KEY,
    dueDate: dayLabel(dueDay),
    lines,
    total: lines.reduce((a, l) => a + l.amount, 0),
    status,
    ...(opts?.dayOffset !== undefined ? { dayOffset: opts.dayOffset } : {}),
    ...(opts?.paidDay !== undefined ? { paidAt: dayLabel(opts.paidDay) } : {}),
  };
}

export const INVOICES: Invoice[] = [
  // ── Lunas (6) — Rp10.000.000 ────────────────────────────────────────────────
  make("101", "Budi Santoso", "+62 812-1101-2210", "Tipe A - AC", 5,
    [sewa(1_500_000), listrik(180_000)], "lunas", { paidDay: 3 }),
  make("102", "Dimas Ardi", "+62 812-3456-7890", "Tipe A - AC", 5,
    [sewa(1_500_000), listrik(150_000)], "lunas", { paidDay: 2 }),
  make("104", "Dewi Lestari", "+62 812-9902-3367", "Tipe AC Deluxe", 7,
    [sewa(1_750_000)], "lunas", { paidDay: 4 }),
  make("105", "Rizky Pratama", "+62 878-2210-6634", "Tipe A - AC", 8,
    [sewa(1_500_000), listrik(200_000)], "lunas", { paidDay: 5 }),
  make("107", "Maya Anggraini", "+62 812-6675-0119", "Tipe B - Kipas", 8,
    [sewa(1_100_000), listrik(120_000)], "lunas", { paidDay: 4 }),
  make("109", "Putri Handayani", "+62 813-2299-4405", "Tipe AC Deluxe", 10,
    [sewa(1_750_000), listrik(250_000)], "lunas", { paidDay: 7 }),
  // ── Menunggu Verifikasi (1) — Rp1.500.000 (diterima, menunggu cek rekening) ─
  make("112", "Fajar Nugroho", "+62 878-9920-1145", "Tipe A - AC", 12,
    [sewa(1_500_000)], "verifikasi", { paidDay: 7 }),
  // ── Belum Bayar (2) — Rp2.500.000 (belum jatuh tempo) ──────────────────────
  make("103", "Ahmad Fauzi", "+62 813-8821-5502", "Tipe B - Kipas", 22,
    [sewa(1_100_000), listrik(200_000)], "belumBayar"),
  make("110", "Agus Setiawan", "+62 812-3358-9907", "Tipe B - Kipas", 26,
    [sewa(1_100_000), listrik(100_000)], "belumBayar"),
  // ── Menunggak (1) — Rp2.500.000 (lewat jatuh tempo) ────────────────────────
  make("108", "Doni Kusnadi", "+62 856-4410-8823", "Tipe A - AC", 3,
    [sewa(1_500_000), listrik(350_000), { label: "Laundry", amount: 650_000 }],
    "menunggak", { dayOffset: 5 }),
];

// ── Derived stats ────────────────────────────────────────────────────────────

export interface InvoiceStats {
  totalBilled: number;
  received: number;
  unpaid: number;
  receivedPct: number;
  unpaidCount: number;
  totalCount: number;
  byStatus: Record<InvoiceStatus, number>;
}

/** "1500000" → "1.500.000" (tanpa prefiks Rp — untuk template WA "Rp {nominal}") */
function waAmount(amount: number): string {
  return amount.toLocaleString("id-ID");
}

export interface WaBillingContext {
  propertyName: string;
  bank: { bank: string; number: string; holder: string };
  /** URL absolut Portal Penyewa (window.location.origin saat klik) */
  portalUrl: string;
  /** true = QRIS statis sudah diunggah owner — pesan menyebut opsi QRIS
   *  dan header tautan menjadi "Kwitansi & Scan QRIS:" */
  qrisAvailable?: boolean;
}

/**
 * Template "Tagih via WhatsApp" — pesan penagihan tagihan belum bayar.
 * Format persis sesuai spesifikasi: sapaan, rincian periode, rekening, link portal.
 * Bila QRIS statis tersedia (ctx.qrisAvailable): tambah catatan QRIS setelah
 * rekening dan header tautan menjadi "Kwitansi & Scan QRIS:".
 */
export function buildBillingWaMessage(inv: Invoice, ctx: WaBillingContext): string {
  const nama = inv.tenantName ?? "Penyewa";
  const unitLabel = `Unit/Villa: *${inv.roomId}*${inv.roomType ? ` — ${inv.roomType}` : ""}`;

  // ── Sewa harian (Villa/Homestay) — rincian check-in/check-out & durasi ────
  if (isDailyStay(inv)) {
    const perDay = inv.lines.find((l) => l.label === "Sewa Harian")?.amount ?? 0;
    const nights = inv.nights ?? 0;
    return [
      `Halo Kak ${nama}, salam dari manajemen ${ctx.propertyName}. 🙏`,
      ``,
      `Berikut rincian tagihan sewa untuk masa menginap Anda:`,
      `- ${unitLabel}`,
      `- Tanggal Check-in: *${inv.checkIn}*`,
      `- Tanggal Check-out: *${inv.checkOut}*`,
      `- Total Durasi: *${nights} Malam/Hari*`,
      ...(perDay > 0
        ? [`- Biaya Sewa: Rp ${waAmount(perDay)}/hari × ${nights} hari`]
        : []),
      `- *Total Tagihan: Rp ${waAmount(inv.total)}*`,
      ``,
      `Pembayaran dapat ditransfer ke:`,
      `Bank: *${ctx.bank.bank}*`,
      `No. Rekening: *${ctx.bank.number}*`,
      `A/N: *${ctx.bank.holder}*`,
      ...(ctx.qrisAvailable
        ? [`(Tersedia juga pembayaran via QRIS pada tautan kwitansi di bawah)`]
        : []),
      ``,
      ctx.qrisAvailable ? `Kwitansi & Scan QRIS:` : `Kwitansi & rincian digital dapat diakses di:`,
      ctx.portalUrl,
      ``,
      `Mohon konfirmasi dan kirimkan bukti transfer setelah melakukan pembayaran. Terima kasih!`,
      ``,
      BRAND_WA_FOOTER,
    ].join("\n");
  }

  // Baris sewa multi-bulan ("Sewa Kamar (3 Bulan)") ikut dikenali — nominalnya
  // adalah TOTAL pembayaran (tarif × N bulan), bukan tarif satu bulan.
  const sewa = inv.lines.find((l) => l.label.startsWith("Sewa Kamar"))?.amount ?? inv.total;
  const addons = inv.lines.filter((l) => !l.label.startsWith("Sewa Kamar"));
  const addonLines = addons.map((l) => `- ${l.label}: Rp ${waAmount(l.amount)}`).join("\n");
  return [
    `Halo Kak ${nama}, salam dari manajemen ${ctx.propertyName}. 🙏`,
    ``,
    `Berikut rincian tagihan sewa untuk periode *${periodFullLabel(inv.periodKey)}*:`,
    `- Unit/Kamar: *${inv.roomId}*`,
    `- Biaya Sewa: Rp ${waAmount(sewa)}`,
    ...(addons.length > 0 ? [addonLines] : []),
    `- *Total Tagihan: Rp ${waAmount(inv.total)}*`,
    `- Jatuh Tempo: *${inv.dueDate}*`,
    ``,
    `Pembayaran dapat ditransfer ke:`,
    `Bank: *${ctx.bank.bank}*`,
    `No. Rekening: *${ctx.bank.number}*`,
    `A/N: *${ctx.bank.holder}*`,
    ...(ctx.qrisAvailable
      ? [`(Tersedia juga pembayaran via QRIS pada tautan kwitansi di bawah)`]
      : []),
    ``,
    ctx.qrisAvailable ? `Kwitansi & Scan QRIS:` : `Kwitansi & rincian digital dapat diakses di:`,
    ctx.portalUrl,
    ``,
    `Mohon konfirmasi dan kirimkan bukti transfer setelah melakukan pembayaran. Terima kasih!`,
    ``,
    BRAND_WA_FOOTER,
  ].join("\n");
}

/** Pesan kwitansi LUNAS — pengganti tombol tagihan setelah pembayaran diterima */
export function buildReceiptWaMessage(inv: Invoice, ctx: WaBillingContext): string {
  const nama = inv.tenantName ?? "Penyewa";
  const unitLabel = `Unit/Villa: *${inv.roomId}*${inv.roomType ? ` — ${inv.roomType}` : ""}`;

  // ── Sewa harian (Villa/Homestay) — kwitansi memuat check-in/out & durasi ──
  if (isDailyStay(inv)) {
    return [
      `Halo Kak ${nama}, salam dari manajemen ${ctx.propertyName}. 🙏`,
      ``,
      `Pembayaran sewa untuk masa menginap Anda telah kami terima. ✅`,
      ``,
      `Berikut rincian kwitansi digital:`,
      `- ${unitLabel}`,
      `- Tanggal Check-in: *${inv.checkIn}*`,
      `- Tanggal Check-out: *${inv.checkOut}*`,
      `- Total Durasi: *${inv.nights} Malam/Hari*`,
      `- *Total Dibayar: Rp ${waAmount(inv.total)}*`,
      `- Tanggal Pembayaran: *${inv.paidAt ?? "hari ini"}*`,
      `- Status: *LUNAS*`,
      ``,
      `Kwitansi & rincian digital dapat diakses di:`,
      ctx.portalUrl,
      ``,
      `Terima kasih telah menginap. Selamat beristirahat! 🙏`,
      ``,
      BRAND_WA_FOOTER,
    ].join("\n");
  }

  return [
    `Halo Kak ${nama}, salam dari manajemen ${ctx.propertyName}. 🙏`,
    ``,
    `Pembayaran sewa untuk periode *${periodFullLabel(inv.periodKey)}* telah kami terima. ✅`,
    ``,
    `Berikut rincian kwitansi digital:`,
    `- Unit/Kamar: *${inv.roomId}*`,
    `- *Total Dibayar: Rp ${waAmount(inv.total)}*`,
    `- Tanggal Pembayaran: *${inv.paidAt ?? "hari ini"}*`,
    `- Status: *LUNAS*`,
    ``,
    `Kwitansi & rincian digital dapat diakses di:`,
    ctx.portalUrl,
    ``,
    `Terima kasih telah membayar tepat waktu. 🙏`,
    ``,
    BRAND_WA_FOOTER,
  ].join("\n");
}

export function computeInvoiceStats(invoices: Invoice[]): InvoiceStats {
  const totalBilled = invoices.reduce((a, i) => a + i.total, 0);
  const received = invoices
    .filter((i) => i.status === "lunas" || i.status === "verifikasi")
    .reduce((a, i) => a + i.total, 0);
  const unpaid = totalBilled - received;
  return {
    totalBilled,
    received,
    unpaid,
    receivedPct: totalBilled ? Math.round((received / totalBilled) * 100) : 0,
    unpaidCount: invoices.filter(isInvoiceUnpaid).length,
    totalCount: invoices.length,
    byStatus: {
      belumBayar: invoices.filter((i) => i.status === "belumBayar").length,
      lunas: invoices.filter((i) => i.status === "lunas").length,
      verifikasi: invoices.filter((i) => i.status === "verifikasi").length,
      jatuhTempo: invoices.filter((i) => i.status === "jatuhTempo").length,
      menunggak: invoices.filter((i) => i.status === "menunggak").length,
    },
  };
}

// ── WhatsApp message template ────────────────────────────────────────────────
// Template lama buildWaMessage digantikan buildBillingWaMessage (tagihan) &
// buildReceiptWaMessage (kwitansi lunas) di atas — format spesifikasi WA baru.
