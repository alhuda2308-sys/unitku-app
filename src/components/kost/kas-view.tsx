"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  CalendarRange,
  Check,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Landmark,
  Minus,
  MoreHorizontal,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
  PencilLine,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { MetricCard } from "./metric-card";
import { SegmentedTabs } from "./segmented-tabs";
import { ExpenseModal, type ExpenseDraft } from "./expense-modal";
import { IncomeModal, type IncomeDraft } from "./income-modal";
import { computeCashStats, type CashEntry } from "@/lib/kost-cashflow";
import {
  buildMonthOptions,
  periodLabelFromKey,
  periodShortLabel,
  type Invoice,
} from "@/lib/kost-invoices";
import {
  defaultPeriod,
  periodCaption,
  periodFromKustom,
  periodFromMonthKey,
  periodFullLabel,
  periodMonthBounds,
  periodMonthKey,
  periodSlug,
  periodSortBounds,
  periodTriggerLabel,
  presetRange,
  type PeriodKind,
  type PeriodRange,
} from "@/lib/cash-period";
import {
  applyRentalIncomeDedup,
  normalizeRoomKey,
  periodMonthsFromDescription,
  rentalPeriodBadgeLabel,
  rentalPrimaryMonthOf,
} from "@/lib/cash-dedup";
import { formatDateLabel, formatIDR, MONTH_NAMES, todayISO } from "@/lib/kost-data";
import type { StaffAccessRole } from "@/lib/staff-access";
import { cn } from "@/lib/utils";

interface KasViewProps {
  entries: CashEntry[];
  onAddExpense: (draft: ExpenseDraft) => void;
  onAddIncome: (draft: IncomeDraft) => void;
  onUpdateExpense: (entry: CashEntry, draft: ExpenseDraft) => void;
  onDeleteEntry: (entry: CashEntry) => void;
  /** Self-heal manual — tombol "Sinkronkan Data Sewa" di header: sinkronkan
   *  seluruh pembayaran sewa kamar aktif yang belum tercatat ke Buku Kas
   *  (idempoten) untuk PERIODE AKTIF tampilan — kamar yang siklusnya terbayar
   *  di bulan yang sedang dilihat langsung dibuatkan pemasukannya.
   *  Mengembalikan jumlah entri BARU yang lahir, atau null bila
   *  gagal/tidak tersedia (mode staf). Auto-sync juga berjalan saat Buku Kas
   *  dimuat (GET /api/cash) — tombol ini utk kepastian manual pemilik. */
  onSyncRooms?: (range: { fromISO: string | null; toISO: string | null }) => Promise<number | null>;
  /** Daftar tagihan aktif (Tagihan & Invoice) — sumber pasangan KWITANSI:
   *  pemasukan sewa yang cocok dgn invoice lunas menampilkan chip Kwitansi
   *  di kolom Nota/Bukti yang membuka pratinjau kwitansi langsung di sini. */
  invoices?: Invoice[];
  /** Buka pratinjau kwitansi digital (modal ReceiptPaper + Cetak/PDF + WA)
   *  utk invoice terpasang — diteruskan ke modal di halaman dashboard tanpa
   *  berpindah ke Tagihan & Invoice. */
  onViewReceipt?: (invoice: Invoice) => void;
  /** Nama properti aktif — kop laporan cetak */
  propertyName: string;
  /** Role sesi staf aktif — null/undefined = owner penuh */
  staffRole?: StaffAccessRole | null;
}

type FlowFilter = "semua" | "masuk" | "keluar";

/** Preset cepat filter periode — rentang dihitung saat dipilih (bukan mount) */
const PRESET_RANGES: { kind: Exclude<PeriodKind, "bulan" | "kustom" | "semua">; label: string }[] = [
  { kind: "hari-ini", label: "Hari Ini" },
  { kind: "7-hari", label: "7 Hari Terakhir" },
  { kind: "bulan-ini", label: "Bulan Ini" },
  { kind: "bulan-lalu", label: "Bulan Lalu" },
  { kind: "tahun-ini", label: "Tahun Ini" },
  { kind: "1-tahun", label: "1 Tahun Terakhir" },
];

/** Shim mount-status aman SSR — untuk render portal cetak hanya di klien */
const emptySubscribe = () => () => {};

const HEAD_CELL =
  "h-9 bg-white px-3 text-xs font-semibold uppercase tracking-wide text-zinc-700 shadow-[inset_0_-1px_0_var(--border)]";

/** "data:image/…" = nota asli terunggah; string lain = referensi file demo */
function isImageAttachment(attachment?: string): boolean {
  return !!attachment && attachment.startsWith("data:image/");
}

/** Ikon arus: panah masuk hijau / keluar merah */
function FlowIcon({ type, className }: { type: CashEntry["type"]; className?: string }) {
  return type === "masuk" ? (
    <ArrowDownLeft className={className} strokeWidth={2} aria-hidden="true" />
  ) : (
    <ArrowUpRight className={className} strokeWidth={2} aria-hidden="true" />
  );
}

function typePill(type: CashEntry["type"]) {
  return type === "masuk"
    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
    : "border-red-200 bg-red-50 text-red-700";
}

function SourceChip({ source }: { source?: string }) {
  if (!source) return null;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600">
      {source === "Transfer Rekening Bank" ? (
        <Landmark className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Banknote className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      )}
      {source}
    </span>
  );
}

/** Badge "Periode Des 2026" — penanda kecil utk pemasukan sewa OTOMATIS yang
 *  periodenya berbeda dari bulan tanggal kasnya: perpanjangan dibayar jauh
 *  sebelum jatuh tempo (kas masuk Nov utk periode Des) atau tagihan lunas
 *  telat (periode Okt, kas Nov). Pemilik tetap melihat uang yang diterima
 *  hari ini TANPA salah menafsirkan periode tagihannya. */
function PeriodBadge({ entry, className }: { entry: CashEntry; className?: string }) {
  const label = rentalPeriodBadgeLabel(entry);
  if (!label) return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-700",
        className,
      )}
      title={`Pembayaran untuk ${label.toLowerCase()} — uang diterima ${entry.dateLabel}`}
    >
      {label}
    </span>
  );
}

export function KasView({
  entries,
  onAddExpense,
  onAddIncome,
  onUpdateExpense,
  onDeleteEntry,
  onSyncRooms,
  invoices,
  onViewReceipt,
  propertyName,
  staffRole = null,
}: KasViewProps) {
  const isStaffView = staffRole !== null;
  /** Owner & Admin Operasional boleh mencatat pemasukan/pengeluaran harian */
  const canRecord = !isStaffView || staffRole === "ADMIN_OPERASIONAL";
  /** Edit/hapus catatan & laporan keuangan = owner saja */
  const canModify = !isStaffView;

  /** Filter periode fleksibel — default Bulan Ini (perilaku lama dipertahankan):
   *  preset cepat, pilih bulan khusus, atau rentang tanggal kustom. */
  const [period, setPeriod] = useState<PeriodRange>(() => defaultPeriod());
  const [periodOpen, setPeriodOpen] = useState(false);
  const [kustomFrom, setKustomFrom] = useState("");
  const [kustomEnd, setKustomEnd] = useState("");
  /** Dedup NON-DESTRUKTIF di sisi tampilan — entri otomatis utk kamar &
   *  PERIODE yang sama tampil sekali dgn prioritas Invoice Lunas
   *  (KM-AUTO-INV-…) atas backfill sinkronisasi (KM-ROOMSYNC…). Menutup kasus
   *  dobel 21 vs 19 transaksi (deskripsi kedua jalur berbeda teks) — juga
   *  melindungi data demo lokal. Catatan manual pemilik tak tersentuh. */
  const dedupedEntries = useMemo(() => applyRentalIncomeDedup(entries), [entries]);

  /** monthKey "yyyy-mm" dari dateSort "yyyyMMdd" */
  const monthKeyOfSort = (sort: number) => {
    const s = String(sort).padStart(8, "0");
    return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
  };

  /** ── PASANGAN KWITANSI per entri kas (entryId → Invoice) ──────────────────
   *  Pemasukan sewa yang punya pasangan invoice lunas menampilkan chip
   *  "Kwitansi" di kolom Nota/Bukti — klik membuka pratinjau kwitansi digital
   *  langsung di Buku Kas. Dua lapis pencocokan (paritas server cash-sync):
   *   1. LANGSUNG — entri lahir BERSAMA invoice-nya (id deterministik
   *      "KM-AUTO-INV-<invoiceId tanpa #>" dari Tandai Lunas/check-in/perpanjang
   *      & self-heal PASS 1) → id invoice dipegasikan kembali.
   *   2. KAMAR + PERIODE — entri perpanjangan/backfill/manual tanpa id invoice:
   *      nomor "Kamar <x>" di deskripsi (ternormalisasi "02-10" ≡ "2-10") +
   *      bulan periode di token "(Sewa …)/(Periode …)" (fallback bulan tanggal
   *      entri) → invoice lunas kamar & periode yang sama; nominal persis
   *      diprioritaskan. */
  const receiptByEntryId = useMemo(() => {
    const map = new Map<string, Invoice>();
    if (!invoices || invoices.length === 0) return map;
    const byId = new Map(invoices.map((i) => [i.id, i]));
    const paidCandidates = invoices.filter(
      (i) => i.status === "lunas" || i.status === "verifikasi",
    );
    for (const e of dedupedEntries) {
      if (e.type !== "masuk") continue;
      // 1) Pasangan langsung — autoCashId(invoiceId) = "KM-AUTO-INV-…"
      if (e.id.startsWith("KM-AUTO-INV-")) {
        const invoiceId = `#${e.id.slice("KM-AUTO-".length)}`;
        const inv = byId.get(invoiceId);
        if (inv) {
          map.set(e.id, inv);
          continue;
        }
      }
      // 2) Pasangan via nomor kamar & periode di deskripsi
      if (e.category !== "Sewa Kamar") continue;
      const nomorMatch = /kamar\s+([0-9A-Za-z]+(?:-[0-9A-Za-z]+)*)/i.exec(e.description);
      if (!nomorMatch) continue;
      const nomorKey = normalizeRoomKey(nomorMatch[1]);
      if (!nomorKey) continue;
      const months = periodMonthsFromDescription(e.description);
      const month = months[0] ?? monthKeyOfSort(e.dateSort);
      const candidates = paidCandidates.filter(
        (i) => normalizeRoomKey(i.roomNomor ?? i.roomId) === nomorKey && i.periodKey === month,
      );
      if (candidates.length === 0) continue;
      map.set(e.id, candidates.find((i) => i.total === e.amount) ?? candidates[0]);
    }
    return map;
  }, [dedupedEntries, invoices]);

  /** Opsi bulan = jendela standar (1 depan + 3 belakang) + SEMUA bulan yang
   *  benar-benar berisi transaksi — pembayaran di luar jendela (mis. Okt 2026
   *  saat bulan berjalan Nov) tetap bisa dipilih, tidak hilang dari dropdown.
   *  Bulan PERIODE pemasukan sewa otomatis ikut didaftarkan — tagihan dibayar
   *  telat (periode Okt, kas masuk Nov) tetap bisa dilihat di Okt. */
  const monthOptions = useMemo(() => {
    const base = buildMonthOptions();
    const known = new Set(base.map((o) => o.key));
    const extras: { key: string; label: string; tag?: string }[] = [];
    const addKey = (key: string) => {
      if (!/^\d{4}-\d{2}$/.test(key) || known.has(key)) return;
      known.add(key);
      extras.push({ key, label: periodShortLabel(key) });
    };
    for (const e of dedupedEntries) {
      const s = String(e.dateSort);
      if (/^\d{8}$/.test(s)) addKey(`${s.slice(0, 4)}-${s.slice(4, 6)}`);
      const attributed = rentalPrimaryMonthOf(e);
      if (attributed) addKey(attributed);
    }
    return [...base, ...extras].sort((a, b) => b.key.localeCompare(a.key));
  }, [dedupedEntries]);
  const [flow, setFlow] = useState<FlowFilter>("semua");
  const [category, setCategory] = useState("all");
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [incomeOpen, setIncomeOpen] = useState(false);
  const [editing, setEditing] = useState<CashEntry | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CashEntry | null>(null);
  const [preview, setPreview] = useState<CashEntry | null>(null);
  /** Stempel tanggal cetak pada laporan (stabil per mount, aman hydration) */
  const [printedLabel] = useState(() => formatDateLabel(todayISO()));
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  /** Entri dalam rentang periode aktif — batas inklusif atas dateSort (yyyyMMdd);
   *  "Semua Waktu" = tanpa batas. Pengganti filter bulan tunggal lama.
   *
   *  ATRIBUSI PERIODE (single source of truth = Tagihan & Invoice): utk rentang
   *  BULAN-granular (bulan spesifik, Bulan Ini/Lalu, Tahun Ini, 1 Tahun)
   *  pemasukan sewa OTOMATIS dinilai menurut PERIODE TAGIHAN di deskripsinya —
   *  bukan tanggal kas — sehingga tagihan dibayar telat (periode Okt 2026,
   *  lunas Nov 2026) terhitung di Okt dan total Sewa Kamar bulan berjalan
   *  sama persis dgn angka "Sudah Diterima" Tagihan periode yang sama (kecuali
   *  ada catatan pemasukan manual pemilik). Tanggal riil tetap tampil per
   *  baris utk verifikasi. Rentang hari-granular (Hari Ini/7 Hari/Kustom)
   *  tetap berbasis tanggal kas.
   *
   *  PENGECUALIAN PEMBAYARAN DI MUKA (laporan pemilik: perpanjangan jauh
   *  sebelum jatuh tempo "tidak muncul"): pembayaran utk PERIODE BULAN
   *  BERIKUTNYA (periode > bulan kas diterima) TETAP tampil di bulan kas
   *  diterima — uang riil yang masuk bulan itu — dgn badge "Periode …" yang
   *  menjelaskan periode tagihannya; di bulan periode-nya juga tetap tampil
   *  (rekonsiliasi dgn Tagihan tetap utuh). Pembayaran TELAT (periode < bulan
   *  kas) tetap hanya di bulan periode-nya sesuai atribusi di atas. */
  const periodEntries = useMemo(() => {
    const { startSort, endSort } = periodSortBounds(period);
    const monthBounds = periodMonthBounds(period);
    return dedupedEntries
      .filter((e) => {
        if (monthBounds) {
          const attributed = rentalPrimaryMonthOf(e);
          if (attributed) {
            if (attributed >= monthBounds.start && attributed <= monthBounds.end) return true;
            // Bayar di muka — kas diterima di bulan rentang utk periode
            // berikutnya → tetap tampil di bulan diterima (badge "Periode …")
            const received = monthKeyOfSort(e.dateSort);
            return (
              received >= monthBounds.start &&
              received <= monthBounds.end &&
              attributed > received
            );
          }
          const m = monthKeyOfSort(e.dateSort);
          return m >= monthBounds.start && m <= monthBounds.end;
        }
        return (
          (startSort === null || e.dateSort >= startSort) &&
          (endSort === null || e.dateSort <= endSort)
        );
      })
      .sort((a, b) => b.dateSort - a.dateSort);
  }, [dedupedEntries, period]);

  /** Transaksi terakhir keseluruhan — dasar indikator “bulan lain” saat
   *  bulan terpilih kosong (mis. pembayaran pertama terjadi bulan lalu). */
  const latestEntry = useMemo(
    () =>
      dedupedEntries.reduce<CashEntry | null>(
        (acc, e) => (!acc || e.dateSort > acc.dateSort ? e : acc),
        null
      ),
    [dedupedEntries]
  );
  const latestMonthKey = latestEntry
    ? `${String(latestEntry.dateSort).slice(0, 4)}-${String(latestEntry.dateSort).slice(4, 6)}`
    : null;

  /** Filter kategori — kategori unik dari transaksi bulan terpilih (urut abjad) */
  const categoryOptions = useMemo(
    () => Array.from(new Set(periodEntries.map((e) => e.category))).sort((a, b) => a.localeCompare(b)),
    [periodEntries]
  );

  const filteredEntries = useMemo(
    () =>
      periodEntries.filter(
        (e) => (flow === "semua" || e.type === flow) && (category === "all" || e.category === category)
      ),
    [periodEntries, flow, category]
  );

  /** Urutan kronologis — untuk saldo berjalan CSV & tabel laporan cetak */
  const chronoEntries = useMemo(
    () => [...periodEntries].sort((a, b) => a.dateSort - b.dateSort),
    [periodEntries]
  );

  const stats = computeCashStats(periodEntries);
  const rangeCaption = periodCaption(period);
  const rangeFull = periodFullLabel(period);
  const rangeTrigger = periodTriggerLabel(period);
  const rangeTag = period.kind === "bulan-ini" ? "Bulan Ini" : null;
  const activeMonthKey = periodMonthKey(period);
  const netPositive = stats.net >= 0;

  /** Ekspor CSV/Excel — kolom spesifikasi + saldo berjalan, urut kronologis bulan terpilih */
  const exportCsv = () => {
    let saldo = 0;
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = chronoEntries.map((e) => {
      const nominal = e.type === "masuk" ? e.amount : -e.amount;
      saldo += nominal;
      return [
        e.dateLabel,
        e.type === "masuk" ? "Masuk" : "Keluar",
        e.category,
        e.description,
        e.source ?? "Kas Tunai",
        nominal,
        saldo,
      ]
        .map(esc)
        .join(",");
    });
    const csv =
      "\uFEFF" +
      ["Tanggal,Tipe,Kategori,Keterangan,Metode,Nominal,Saldo", ...lines].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `unitku-kas-${periodSlug(period)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Laporan CSV diunduh", {
      description: `${chronoEntries.length} transaksi · ${rangeCaption} · saldo berjalan disertakan.`,
    });
  };

  /** Cetak laporan — jendela print browser memakai layout khusus @media print */
  const printReport = () => window.print();

  /** Sinkronkan Data Sewa — self-heal manual PERIODE AKTIF: pastikan seluruh
   *  kamar aktif yang siklusnya sudah membayar punya catatan pemasukan pada
   *  rentang yang sedang dilihat (mis. tampilan Nov 2026 → seluruh kamar
   *  terbayar langsung dibuatkan pemasukan Nov-nya). Idempoten: hasil 0 =
   *  semua sudah tersinkron (bukan error). */
  const [syncing, setSyncing] = useState(false);
  const handleSyncRooms = async () => {
    if (!onSyncRooms || syncing) return;
    setSyncing(true);
    try {
      const created = await onSyncRooms({ fromISO: period.startISO, toISO: period.endISO });
      if (created === null) {
        toast.error("Gagal menyinkronkan data sewa", {
          description: "Coba lagi beberapa saat — atau muat ulang halaman.",
        });
      } else if (created > 0) {
        toast.success(`Berhasil menyinkronkan ${created} transaksi sewa ke buku kas`, {
          description: `Pembayaran kamar aktif yang belum tercatat kini masuk Buku Kas · ${rangeCaption}.`,
        });
      } else {
        toast.info("Semua transaksi sewa sudah tersinkron", {
          description: `Tidak ada pembayaran kamar aktif yang belum tercatat pada ${rangeCaption.toLowerCase()} — buku kas sudah lengkap.`,
        });
      }
    } finally {
      setSyncing(false);
    }
  };

  /** Reset kategori bila pindah bulan/arus & kategori tidak lagi tersedia — via derived value */
  const categoryValue =
    category === "all" || categoryOptions.includes(category)
      ? category
      : "all";

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-zinc-900">Buku Kas &amp; Arus Keuangan</h1>
          <p className="mt-0.5 text-[12.5px] text-zinc-700">
            Pencatatan kas masuk, pengeluaran operasional &amp; laba bersih · Periode: {rangeFull}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Filter Periode — preset cepat, pilih bulan khusus & rentang kustom.
              Popover agar input tanggal tidak tertutup saat dropdown menutup. */}
          <Popover
            open={periodOpen}
            onOpenChange={(o) => {
              setPeriodOpen(o);
              // Input kustom mengikuti rentang aktif saat popover dibuka
              if (o && period.kind === "kustom") {
                setKustomFrom(period.startISO ?? "");
                setKustomEnd(period.endISO ?? "");
              }
            }}
          >
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className="h-9 max-w-[46vw] border-zinc-200 bg-white px-3 text-[13px] text-zinc-700 shadow-none hover:bg-zinc-50 sm:max-w-none"
              >
                <CalendarRange className="size-3.5 shrink-0 text-zinc-700" strokeWidth={1.75} aria-hidden="true" />
                <span className="truncate">{rangeTrigger}</span>
                {rangeTag && (
                  <span className="hidden rounded-full border border-emerald-200 bg-emerald-50 px-1.5 text-xs font-semibold text-emerald-700 sm:inline">
                    {rangeTag}
                  </span>
                )}
                <ChevronDown className="size-3.5 shrink-0 text-zinc-700" strokeWidth={1.75} />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-[calc(100dvh-5rem)] w-[288px] max-w-[calc(100vw-2rem)] space-y-3 overflow-y-auto p-3.5 scrollbar-thin">
              {/* Preset cepat */}
              <section>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700">Rentang Cepat</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {PRESET_RANGES.map((p) => {
                    const active = period.kind === p.kind;
                    return (
                      <button
                        key={p.kind}
                        type="button"
                        onClick={() => {
                          setPeriod(presetRange(p.kind));
                          setPeriodOpen(false);
                        }}
                        className={cn(
                          "flex h-8 items-center justify-between gap-1 rounded-md border px-2 text-left text-[12.5px] transition-colors",
                          active
                            ? "border-zinc-900 bg-zinc-100 font-semibold text-zinc-900"
                            : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
                        )}
                      >
                        <span className="truncate">{p.label}</span>
                        {active && <Check className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setPeriod(presetRange("semua"));
                      setPeriodOpen(false);
                    }}
                    className={cn(
                      "col-span-2 flex h-8 items-center justify-between gap-1 rounded-md border px-2 text-left text-[12.5px] transition-colors",
                      period.kind === "semua"
                        ? "border-zinc-900 bg-zinc-100 font-semibold text-zinc-900"
                        : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
                    )}
                  >
                    <span>Semua Waktu</span>
                    {period.kind === "semua" && <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />}
                  </button>
                </div>
              </section>

              {/* Pilih bulan khusus — jendela standar + semua bulan berisi transaksi */}
              <section>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700">Pilih Bulan Khusus</p>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5 scrollbar-thin">
                  {monthOptions.map((m) => {
                    const active = activeMonthKey === m.key;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => {
                          setPeriod(periodFromMonthKey(m.key));
                          setPeriodOpen(false);
                        }}
                        className={cn(
                          "flex h-8 w-full items-center justify-between gap-1 rounded-md border px-2 text-left text-[12.5px] transition-colors",
                          active
                            ? "border-zinc-900 bg-zinc-100 font-semibold text-zinc-900"
                            : "border-transparent bg-zinc-50 text-zinc-700 hover:bg-zinc-100"
                        )}
                      >
                        <span className="truncate">{m.label}</span>
                        {m.tag && !active && (
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 text-[10px] font-semibold text-emerald-700">
                            {m.tag}
                          </span>
                        )}
                        {active && <Check className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Kustom — rentang tanggal manual (urutan dinormalisasi otomatis) */}
              <section>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700">Kustom Tanggal</p>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-zinc-600">Dari Tanggal</span>
                    <Input
                      type="date"
                      value={kustomFrom}
                      onChange={(e) => setKustomFrom(e.target.value)}
                      aria-label="Dari tanggal"
                      className="h-8 border-zinc-200 bg-white text-xs text-zinc-900 focus-visible:ring-zinc-900/5"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-zinc-600">Sampai Tanggal</span>
                    <Input
                      type="date"
                      value={kustomEnd}
                      onChange={(e) => setKustomEnd(e.target.value)}
                      aria-label="Sampai tanggal"
                      className="h-8 border-zinc-200 bg-white text-xs text-zinc-900 focus-visible:ring-zinc-900/5"
                    />
                  </label>
                </div>
                <Button
                  size="sm"
                  disabled={!kustomFrom || !kustomEnd}
                  onClick={() => {
                    setPeriod(periodFromKustom(kustomFrom, kustomEnd));
                    setPeriodOpen(false);
                  }}
                  className="mt-2 h-8 w-full bg-zinc-900 text-[12.5px] font-semibold text-white shadow-none hover:bg-zinc-800"
                >
                  Terapkan Rentang
                </Button>
              </section>
            </PopoverContent>
          </Popover>
          {/* Sinkronkan Data Sewa — self-heal manual di samping Ekspor
              (owner saja; idempoten, aman ditekan berulang) */}
          {canModify && onSyncRooms && (
            <Button
              variant="outline"
              onClick={handleSyncRooms}
              disabled={syncing}
              className="h-9 border-zinc-200 bg-white px-3 text-[13px] font-medium text-zinc-700 shadow-none hover:bg-zinc-50"
            >
              <RefreshCw
                className={cn("size-3.5 text-zinc-700", syncing && "animate-spin")}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Sinkronkan Data Sewa</span>
              <span className="sm:hidden">Sinkron</span>
            </Button>
          )}
          {/* Ekspor & cetak laporan (khusus owner) — di sisi kanan filter periode */}
          {canModify && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="h-9 border-zinc-200 bg-white px-3 text-[13px] font-medium text-zinc-700 shadow-none hover:bg-zinc-50"
                >
                  <Download className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                  <span className="hidden sm:inline">Ekspor Data</span>
                  <span className="sm:hidden">Ekspor</span>
                  <ChevronDown className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-xs text-zinc-700">
                  Laporan Buku Kas · {rangeCaption}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={exportCsv} className="text-[13px]">
                  <FileSpreadsheet className="text-zinc-700" />
                  Ekspor ke CSV / Excel
                </DropdownMenuItem>
                <DropdownMenuItem onClick={printReport} className="text-[13px]">
                  <Printer className="text-zinc-700" />
                  Cetak Laporan / Simpan PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Panel aksi atas Buku Kas — pemasukan & pengeluaran berdampingan */}
      {canRecord && (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:justify-end">
          <Button
            onClick={() => setIncomeOpen(true)}
            className="h-11 bg-emerald-600 px-3 text-[13px] font-semibold text-white shadow-none hover:bg-emerald-700 sm:h-9 sm:px-3.5"
          >
            <Plus className="size-4" strokeWidth={2.25} />
            Tambah Pemasukan
          </Button>
          <Button
            onClick={() => {
              setEditing(null);
              setExpenseOpen(true);
            }}
            className="h-11 bg-orange-600 px-3 text-[13px] font-semibold text-white shadow-none hover:bg-orange-700 sm:h-9 sm:px-3.5"
          >
            <Minus className="size-4" strokeWidth={2.25} />
            Catat Pengeluaran
          </Button>
        </div>
      )}

      {/* Notice staf — laporan keuangan sensitif dibatasi */}
      {isStaffView && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" strokeWidth={1.75} aria-hidden="true" />
          <p className="text-[12.5px] leading-4 text-amber-800">
            {staffRole === "ADMIN_OPERASIONAL"
              ? "Akses Admin Operasional — Anda dapat mencatat pengeluaran operasional harian. Ringkasan laba bersih & saldo hanya tampil untuk owner."
              : "Akses staf — hanya riwayat kas harian yang ditampilkan. Ringkasan pemasukan, laba & laporan lengkap tersedia untuk owner."}
          </p>
        </div>
      )}

      {/* Indikator bulan kosong — pembayaran pertama mungkin terjadi bulan lalu */}
      {periodEntries.length === 0 && entries.length > 0 && latestEntry && latestMonthKey && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5">
          <p className="text-[12.5px] leading-4 text-amber-800">
            Belum ada transaksi pada <span className="font-semibold">{rangeCaption}</span>. Transaksi
            terakhir tercatat {latestEntry.dateLabel} ({latestEntry.type === "masuk" ? "masuk" : "keluar"}{" "}
            {formatIDR(latestEntry.amount)}) — pilih bulan tersebut untuk melihat riwayatnya.
          </p>
          {activeMonthKey !== latestMonthKey && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 shrink-0 border-amber-300 bg-white text-[12.5px] text-amber-800 hover:bg-amber-100"
              onClick={() => setPeriod(periodFromMonthKey(latestMonthKey))}
            >
              Lihat {periodShortLabel(latestMonthKey)}
            </Button>
          )}
        </div>
      )}

      {/* Metrik bulan berjalan (khusus owner) */}
      {!isStaffView && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <MetricCard
            dot="bg-emerald-500"
            label="Total Pemasukan"
            value={`+${formatIDR(stats.masuk)}`}
            valueClass="text-emerald-700"
            badge={`${stats.masukCount} transaksi`}
            sub={`Sewa kamar lunas & kas masuk · ${rangeCaption}`}
          />
          <MetricCard
            dot="bg-red-500"
            label="Total Pengeluaran"
            value={`−${formatIDR(stats.keluar)}`}
            valueClass="text-red-600"
            badge={`${stats.keluarCount} transaksi`}
            badgeClass="border-red-200 bg-red-50 text-red-700"
            sub={`Akumulasi biaya operasional · ${rangeCaption}`}
          />
          <MetricCard
            dot={netPositive ? "bg-sky-500" : "bg-red-500"}
            label="Laba Bersih / Arus Kas Bersih"
            value={`${netPositive ? "+" : "−"}${formatIDR(Math.abs(stats.net))}`}
            valueClass={netPositive ? "text-sky-700" : "text-red-600"}
            badge={
              stats.masuk > 0
                ? `${netPositive ? "Surplus" : "Defisit"} · ${stats.marginPct}% margin`
                : netPositive
                  ? "Belum ada transaksi"
                  : "Defisit"
            }
            badgeClass={
              netPositive
                ? "border-sky-200 bg-sky-50 text-sky-700"
                : "border-red-200 bg-red-50 text-red-700"
            }
            sub={
              <span className="inline-flex items-center gap-1">
                {netPositive ? (
                  <TrendingUp className="size-3.5 text-emerald-600" strokeWidth={2} aria-hidden="true" />
                ) : (
                  <TrendingDown className="size-3.5 text-red-600" strokeWidth={2} aria-hidden="true" />
                )}
                {netPositive ? "Positif — pemasukan melebihi pengeluaran" : "Negatif — pengeluaran melebihi pemasukan"}
              </span>
            }
          />
        </div>
      )}

      {/* Filter cepat: arus transaksi + kategori */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          tabs={[
            { value: "semua", label: "Semua Transaksi", count: periodEntries.length },
            { value: "masuk", label: "Pemasukan Saja", count: stats.masukCount },
            { value: "keluar", label: "Pengeluaran Saja", count: stats.keluarCount },
          ]}
          value={flow}
          onChange={(v) => setFlow(v as FlowFilter)}
          ariaLabel="Filter arus transaksi kas"
        />
        <Select value={categoryValue} onValueChange={setCategory}>
          <SelectTrigger
            className="h-8 w-full border-zinc-200 bg-white text-[12.5px] text-zinc-700 focus:ring-zinc-900/5 sm:w-64"
            aria-label="Filter kategori biaya"
          >
            <SelectValue placeholder="Semua Kategori" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" className="text-[13px]">
              Semua Kategori
            </SelectItem>
            {categoryOptions.map((c) => (
              <SelectItem key={c} value={c} className="text-[13px]">
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* ── Desktop: tabel riwayat transaksi ── */}
      <div className="hidden max-h-[560px] overflow-auto overscroll-contain rounded-lg border border-border bg-white scrollbar-thin md:block">
        <table className="w-full min-w-[900px] border-collapse text-[13px]">
          <caption className="sr-only">Transaksi kas masuk dan keluar</caption>
          <thead className="sticky top-0 z-10">
            <tr>
              <th className={`${HEAD_CELL} pl-4 text-left`}>Tanggal</th>
              <th className={`${HEAD_CELL} text-left`}>Tipe</th>
              <th className={`${HEAD_CELL} text-left`}>Kategori</th>
              <th className={`${HEAD_CELL} text-left`}>Deskripsi</th>
              <th className={`${HEAD_CELL} text-right`}>Nominal</th>
              <th className={`${HEAD_CELL} text-left`}>Nota / Bukti</th>
              <th className={`${HEAD_CELL} pr-4 text-right`}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {filteredEntries.map((e) => {
              const receiptInv = onViewReceipt ? (receiptByEntryId.get(e.id) ?? null) : null;
              return (
              <tr key={e.id} className="border-b border-border last:border-0 hover:bg-zinc-50/70">
                <td className="whitespace-nowrap py-2 pl-4 pr-3 text-[12.5px] tabular-nums text-zinc-700">
                  {e.dateLabel}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={cn(
                      "inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-xs font-semibold",
                      typePill(e.type)
                    )}
                  >
                    <FlowIcon type={e.type} className="size-3" />
                    {e.type === "masuk" ? "Masuk" : "Keluar"}
                  </span>
                  <SourceChip source={e.source} />
                </td>
                <td className="max-w-[220px] truncate px-3 py-2 text-[12.5px] font-medium text-zinc-800">
                  {e.category}
                </td>
                <td className="max-w-[300px] px-3 py-2 text-[12.5px] text-zinc-600">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate">{e.description}</span>
                    <PeriodBadge entry={e} />
                  </div>
                </td>
                <td
                  className={cn(
                    "whitespace-nowrap px-3 py-2 text-right text-[13px] font-semibold tabular-nums",
                    e.type === "masuk" ? "text-emerald-700" : "text-red-600"
                  )}
                >
                  {e.type === "masuk" ? "+" : "−"}
                  {formatIDR(e.amount)}
                </td>
                <td className="px-3 py-2">
                  {/* Kwitansi digital — pasangan invoice lunas pemasukan sewa:
                      chip emerald membuka pratinjau kwitansi langsung di sini
                      (tanpa pindah ke Tagihan & Invoice) */}
                  {receiptInv ? (
                    <button
                      onClick={() => onViewReceipt?.(receiptInv)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[12.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-100"
                      aria-label={`Lihat kwitansi ${receiptInv.id}`}
                      title={`Kwitansi ${receiptInv.id} · Periode ${receiptInv.periodLabel} — pratinjau, cetak PDF & kirim WA`}
                    >
                      <ReceiptText className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      Kwitansi
                    </button>
                  ) : e.attachment ? (
                    <button
                      onClick={() => setPreview(e)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-zinc-50 p-1 pr-2 text-[12.5px] text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                      aria-label={`Lihat nota transaksi ${e.id}`}
                    >
                      {isImageAttachment(e.attachment) ? (
                         
                        <img
                          src={e.attachment}
                          alt=""
                          className="size-6 shrink-0 rounded-sm border border-border object-cover"
                        />
                      ) : (
                        <ReceiptText className="size-4 shrink-0 text-zinc-700" strokeWidth={1.5} aria-hidden="true" />
                      )}
                      <span className="tabular-nums">{isImageAttachment(e.attachment) ? "Nota" : "Bukti"}</span>
                    </button>
                  ) : (
                    <span className="text-[12.5px] text-zinc-300">—</span>
                  )}
                </td>
                <td className="py-2 pl-3 pr-4 text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 text-zinc-700 hover:bg-zinc-100 hover:text-zinc-700"
                        aria-label={`Aksi untuk transaksi ${e.id}`}
                      >
                        <MoreHorizontal className="size-4" strokeWidth={1.75} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      {receiptInv && (
                        <DropdownMenuItem onClick={() => onViewReceipt?.(receiptInv)} className="text-[13px]">
                          <ReceiptText className="size-3.5 text-emerald-600" strokeWidth={1.75} />
                          Lihat Kwitansi
                        </DropdownMenuItem>
                      )}
                      {e.attachment && (
                        <DropdownMenuItem onClick={() => setPreview(e)} className="text-[13px]">
                          <ReceiptText className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                          Lihat Bukti
                        </DropdownMenuItem>
                      )}
                      {canModify && (
                        <>
                          {(receiptInv || e.attachment) && <DropdownMenuSeparator />}
                          {e.type === "keluar" && (
                            <DropdownMenuItem
                              onClick={() => {
                                setEditing(e);
                                setExpenseOpen(true);
                              }}
                              className="text-[13px]"
                            >
                              <PencilLine className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                              Edit Pengeluaran
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onClick={() => setConfirmDelete(e)}
                            className="text-[13px] text-red-600 focus:text-red-700"
                          >
                            <Trash2 className="size-3.5" strokeWidth={1.75} />
                            Hapus Catatan
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>

        {filteredEntries.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 border-t border-border px-6 py-12 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-zinc-100 text-zinc-700">
              <ReceiptText className="size-5" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <p className="text-[13px] font-semibold text-zinc-700">
              {periodEntries.length === 0 ? "Belum ada transaksi" : "Tidak ada transaksi yang cocok"}
            </p>
            <p className="max-w-[300px] text-[12.5px] leading-5 text-zinc-700">
              {periodEntries.length === 0
                ? `Tidak ada catatan kas untuk ${rangeCaption}.`
                : "Coba ubah filter arus transaksi atau kategori biaya."}
            </p>
          </div>
        )}
      </div>

      {/* ── Mobile: kartu vertikal transaksi ── */}
      <div className="space-y-2.5 md:hidden">
        {filteredEntries.map((e) => {
          const receiptInv = onViewReceipt ? (receiptByEntryId.get(e.id) ?? null) : null;
          return (
          <div key={e.id} className="rounded-lg border border-border bg-white p-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  className={cn(
                    "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border",
                    typePill(e.type)
                  )}
                >
                  <FlowIcon type={e.type} className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold text-zinc-900">{e.category}</p>
                  <p className="mt-0.5 line-clamp-2 text-[12.5px] leading-4 text-zinc-600">
                    {e.description}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-[11px] font-medium tabular-nums text-zinc-600">{e.dateLabel}</span>
                    <PeriodBadge entry={e} />
                    <SourceChip source={e.source} />
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <p
                  className={cn(
                    "whitespace-nowrap text-[14px] font-bold tabular-nums",
                    e.type === "masuk" ? "text-emerald-700" : "text-red-600"
                  )}
                >
                  {e.type === "masuk" ? "+" : "−"}
                  {formatIDR(e.amount)}
                </p>
                <div className="flex items-center gap-1">
                  {/* Chip kwitansi digital — pasangan invoice lunas */}
                  {receiptInv && (
                    <button
                      onClick={() => onViewReceipt?.(receiptInv)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[11.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-100"
                      aria-label={`Lihat kwitansi ${receiptInv.id}`}
                    >
                      <ReceiptText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      Kwitansi
                    </button>
                  )}
                  {e.attachment && (
                    <button
                      onClick={() => setPreview(e)}
                      className="rounded-md border border-border bg-zinc-50 p-1 text-zinc-700 transition-colors hover:bg-zinc-100"
                      aria-label={`Lihat nota transaksi ${e.id}`}
                    >
                      {isImageAttachment(e.attachment) ? (
                         
                        <img src={e.attachment} alt="" className="size-6 rounded-sm object-cover" />
                      ) : (
                        <ReceiptText className="size-4" strokeWidth={1.5} aria-hidden="true" />
                      )}
                    </button>
                  )}
                  {(canModify || e.attachment || receiptInv) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7 text-zinc-700 hover:bg-zinc-100"
                          aria-label={`Aksi untuk transaksi ${e.id}`}
                        >
                          <MoreHorizontal className="size-4" strokeWidth={1.75} />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48">
                        {receiptInv && (
                          <DropdownMenuItem onClick={() => onViewReceipt?.(receiptInv)} className="text-[13px]">
                            <ReceiptText className="size-3.5 text-emerald-600" strokeWidth={1.75} />
                            Lihat Kwitansi
                          </DropdownMenuItem>
                        )}
                        {e.attachment && (
                          <DropdownMenuItem onClick={() => setPreview(e)} className="text-[13px]">
                            <ReceiptText className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                            Lihat Bukti
                          </DropdownMenuItem>
                        )}
                        {canModify && (
                          <>
                            {(receiptInv || e.attachment) && <DropdownMenuSeparator />}
                            {e.type === "keluar" && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setEditing(e);
                                  setExpenseOpen(true);
                                }}
                                className="text-[13px]"
                              >
                                <PencilLine className="size-3.5 text-zinc-700" strokeWidth={1.75} />
                                Edit Pengeluaran
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              onClick={() => setConfirmDelete(e)}
                              className="text-[13px] text-red-600 focus:text-red-700"
                            >
                              <Trash2 className="size-3.5" strokeWidth={1.75} />
                              Hapus Catatan
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            </div>
          </div>
          );
        })}

        {filteredEntries.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-white px-6 py-10 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-zinc-100 text-zinc-700">
              <ReceiptText className="size-5" strokeWidth={1.5} aria-hidden="true" />
            </span>
            <p className="text-[13px] font-semibold text-zinc-700">
              {periodEntries.length === 0 ? "Belum ada transaksi" : "Tidak ada transaksi yang cocok"}
            </p>
            <p className="max-w-[280px] text-[12.5px] leading-5 text-zinc-700">
              {periodEntries.length === 0
                ? `Tidak ada catatan kas untuk ${rangeCaption}.`
                : "Coba ubah filter arus transaksi atau kategori biaya."}
            </p>
          </div>
        )}
      </div>

      {/* Preview bukti transaksi — nota asli (dataURL) atau referensi file demo */}
      <Dialog open={preview !== null} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-h-[92dvh] gap-0 overflow-y-auto bg-white p-0 sm:max-w-[380px] scrollbar-thin">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle className="text-[14px] font-bold tracking-tight text-zinc-900">
              Bukti Transaksi
            </DialogTitle>
            <DialogDescription className="font-mono text-xs text-zinc-700">{preview?.id}</DialogDescription>
          </DialogHeader>
          {preview && (
            <div className="space-y-3 bg-zinc-50 p-5">
              {isImageAttachment(preview.attachment) ? (
                 
                <img
                  src={preview.attachment}
                  alt={`Foto nota — ${preview.description}`}
                  className="max-h-[420px] w-full rounded-lg border border-border object-contain bg-white"
                />
              ) : (
                <div className="flex aspect-[4/3] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-300 bg-white text-center">
                  <ReceiptText className="size-8 text-zinc-300" strokeWidth={1.25} aria-hidden="true" />
                  <p className="font-mono text-[12.5px] font-medium text-zinc-700">{preview.attachment}</p>
                  <p className="text-xs text-zinc-300">Pratinjau lampiran</p>
                </div>
              )}
              <div className="rounded-md border border-border bg-white px-3 py-2.5 text-[12.5px]">
                <p className="font-medium text-zinc-800">{preview.description}</p>
                <p className="mt-0.5 text-zinc-700">
                  {preview.category} · <span className="tabular-nums">{preview.dateLabel}</span>
                </p>
                {preview.source && (
                  <p className="mt-0.5 text-zinc-700">
                    <SourceChip source={preview.source} />
                  </p>
                )}
                <p
                  className={cn(
                    "mt-1 text-[14px] font-bold tabular-nums",
                    preview.type === "masuk" ? "text-emerald-700" : "text-red-600"
                  )}
                >
                  {preview.type === "masuk" ? "+" : "−"}
                  {formatIDR(preview.amount)}
                </p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Konfirmasi hapus transaksi */}
      <AlertDialog open={confirmDelete !== null} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent className="max-w-[380px] gap-0 p-0">
          <AlertDialogHeader className="border-b border-border px-5 py-4">
            <AlertDialogTitle className="flex items-center gap-2 text-[15px] font-bold tracking-tight text-zinc-900">
              <span className="flex size-6 items-center justify-center rounded-md bg-red-100 text-red-600">
                <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
              </span>
              Hapus Transaksi Ini?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[12.5px] leading-5 text-zinc-700">
              {confirmDelete && (
                <>
                  Transaksi <span className="font-mono font-semibold text-zinc-800">{confirmDelete.id}</span> —{" "}
                  {confirmDelete.description} ({formatIDR(confirmDelete.amount)}) akan dihapus permanen dari
                  Buku Kas dan rekap laba bersih diperbarui otomatis.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 border-t border-border bg-zinc-50 px-5 py-3.5 sm:justify-end">
            <AlertDialogCancel className="h-9 border-zinc-200 bg-white text-[13px] text-zinc-700 shadow-none hover:bg-zinc-100">
              Batal
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmDelete) onDeleteEntry(confirmDelete);
                setConfirmDelete(null);
              }}
              className="h-9 bg-red-600 text-[13px] font-semibold text-white shadow-none hover:bg-red-700"
            >
              Ya, Hapus
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Modal catat / edit pengeluaran — key remount agar prefill edit akurat */}
      <ExpenseModal
        key={editing?.id ?? "new"}
        open={expenseOpen}
        onOpenChange={setExpenseOpen}
        onSubmit={(draft) => {
          if (editing) onUpdateExpense(editing, draft);
          else onAddExpense(draft);
        }}
        initial={
          editing
            ? {
                category: editing.category as ExpenseDraft["category"],
                amount: editing.amount,
                tanggal: isoFromLabel(editing.dateLabel),
                description: editing.description,
                source: editing.source ?? "Kas Tunai",
                attachment: editing.attachment,
              }
            : null
        }
      />

      {/* Modal pemasukan manual — key remount agar form selalu bersih saat dibuka */}
      <IncomeModal
        key={incomeOpen ? "income-open" : "income-closed"}
        open={incomeOpen}
        onOpenChange={setIncomeOpen}
        onSubmit={onAddIncome}
      />

      {/* Laporan cetak — tersembunyi di layar, tampil hanya saat window.print() (@media print) */}
      {mounted &&
        canModify &&
        createPortal(
          <div id="kas-print-portal" className="bg-white text-zinc-900">
            <header className="border-b-2 border-zinc-900 pb-3 print-avoid-break">
              <h1 className="text-xl font-bold tracking-tight">{propertyName}</h1>
              <p className="mt-0.5 text-[12px]">
                Laporan Buku Kas &amp; Arus Keuangan — Periode {rangeFull}
              </p>
            </header>

            <section className="mt-3 grid grid-cols-3 gap-2 print-avoid-break">
              <div className="rounded border border-zinc-400 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide">Total Pemasukan</p>
                <p className="mt-0.5 text-[14px] font-bold tabular-nums">+{formatIDR(stats.masuk)}</p>
              </div>
              <div className="rounded border border-zinc-400 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide">Total Pengeluaran</p>
                <p className="mt-0.5 text-[14px] font-bold tabular-nums">−{formatIDR(stats.keluar)}</p>
              </div>
              <div className="rounded border-2 border-zinc-900 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide">Laba Bersih</p>
                <p className="mt-0.5 text-[14px] font-bold tabular-nums">
                  {netPositive ? "+" : "−"}
                  {formatIDR(Math.abs(stats.net))}
                </p>
              </div>
            </section>

            <table className="mt-4 w-full border-collapse text-left text-[11px]">
              <caption className="sr-only">
                Rincian transaksi kas periode {rangeCaption}
              </caption>
              <thead>
                <tr className="border-b-2 border-zinc-900">
                  <th className="py-1.5 pr-2 font-semibold">Tanggal</th>
                  <th className="py-1.5 pr-2 font-semibold">Tipe</th>
                  <th className="py-1.5 pr-2 font-semibold">Kategori</th>
                  <th className="py-1.5 pr-2 font-semibold">Keterangan</th>
                  <th className="py-1.5 pr-2 font-semibold">Metode</th>
                  <th className="py-1.5 text-right font-semibold">Nominal</th>
                </tr>
              </thead>
              <tbody>
                {chronoEntries.map((e) => (
                  <tr key={e.id} className="border-b border-zinc-300">
                    <td className="whitespace-nowrap py-1.5 pr-2 tabular-nums">{e.dateLabel}</td>
                    <td className="py-1.5 pr-2">{e.type === "masuk" ? "Masuk" : "Keluar"}</td>
                    <td className="py-1.5 pr-2">{e.category}</td>
                    <td className="py-1.5 pr-2">
                      {e.description}
                      <PeriodBadge entry={e} className="ml-1 align-middle" />
                    </td>
                    <td className="py-1.5 pr-2">{e.source ?? "Kas Tunai"}</td>
                    <td className="whitespace-nowrap py-1.5 text-right tabular-nums">
                      {e.type === "masuk" ? "+" : "−"}
                      {formatIDR(e.amount)}
                    </td>
                  </tr>
                ))}
                <tr className="border-b-2 border-zinc-900 font-bold">
                  <td colSpan={5} className="py-1.5 pr-2 text-right">
                    Saldo Akhir Periode
                  </td>
                  <td className="whitespace-nowrap py-1.5 text-right tabular-nums">
                    {netPositive ? "+" : "−"}
                    {formatIDR(Math.abs(stats.net))}
                  </td>
                </tr>
              </tbody>
            </table>

            <footer className="mt-3 text-[10px]">
              Dicetak {printedLabel} · UnitKu — Laporan dihasilkan otomatis dari Buku Kas digital.
            </footer>
          </div>,
          document.body
        )}
    </div>
  );
}

/** "26 Sep 2026" → "2026-09-26" (input type=date) */
function isoFromLabel(label: string): string {
  const [d, m, y] = label.split(" ");
  const idx = MONTH_NAMES.indexOf((m ?? "") as (typeof MONTH_NAMES)[number]) + 1;
  if (!y || !idx) return "";
  return `${y}-${String(idx).padStart(2, "0")}-${String(Number(d)).padStart(2, "0")}`;
}
