"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/lib/toast";
import { api, getAuthMeOnce } from "@/lib/api-client";
import type { PropertySummary } from "@/lib/api-client";
import {
  applyDemoSnapshot,
  applyTrialSnapshot,
  getDashboardSnapshot,
  getServerDashboardSnapshot,
  loadDashboard,
  markStalled,
  refreshDashboard,
  reloadDashboardData,
  rescueDemoIfLoading,
  setDashboardPropertyScope,
  setDashboardTrialSession,
  subscribeDashboard,
  updateCashEntries,
  updateInvoices,
  updateRooms,
} from "@/lib/dashboard-store";
import {
  clearStaffSession,
  getServerStaffSessionSnapshot,
  getStaffSessionSnapshot,
  staffRoleLabel,
  subscribeStaffSession,
  type StaffSession,
} from "@/lib/staff-access";
import { BRAND_WA_FOOTER } from "@/lib/brand";
import { CloudOff, Info, Loader2, Plus, RefreshCw, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { Sidebar } from "@/components/kost/sidebar";
import { CloudSyncBadge } from "@/components/kost/cloud-sync-badge";
import { LeadsAlertWatcher } from "@/components/admin/leads-alert-watcher";
import { TopBar } from "@/components/kost/topbar";
import { MobileBottomBar } from "@/components/kost/mobile-bottombar";
import { PwaInstallBanner } from "@/components/kost/pwa-install";
import { DemoConvertBar } from "@/components/landing/demo-convert-bar";
import { MetricStrip } from "@/components/kost/metric-strip";
import { RoomMatrix, type TabValue } from "@/components/kost/room-matrix";
import { RoomDrawer } from "@/components/kost/room-drawer";
import { TenantEditDialog } from "@/components/kost/tenant-edit-dialog";
import { TagihanView } from "@/components/kost/tagihan-view";
import { MaintenancePanel } from "@/components/kost/maintenance-panel";
import { AnnouncementPanel } from "@/components/kost/announcement-panel";
import { TenantPortal } from "@/components/kost/tenant-portal";
import { LicenseGate } from "@/components/billing/license-gate";
import { BuyCta } from "@/components/landing/buy-cta";
import { PenghuniView } from "@/components/kost/penghuni-view";
import { KasView } from "@/components/kost/kas-view";
import { SettingsView } from "@/components/kost/settings-view";
import { CheckinModal, type CheckinPayload } from "@/components/kost/checkin-modal";
import { RoomAddModal } from "@/components/kost/room-add-modal";
import { RoomManageModal, type RoomPatch } from "@/components/kost/room-manage-modal";
import { AdGeneratorModal } from "@/components/kost/ad-generator-modal";
import { RenewDialog } from "@/components/kost/renew-dialog";
import { ReceiptPreviewModal } from "@/components/kost/receipt-preview-modal";
import type { CheckoutPayload } from "@/components/kost/checkout-dialog";
import type { ExpenseDraft } from "@/components/kost/expense-modal";
import type { IncomeDraft } from "@/components/kost/income-modal";
import type { IssueDraft } from "@/components/kost/report-issue-drawer";
import {
  addMonths,
  diffNights,
  formatDateLabel,
  formatIDR,
  MONTH_NAMES,
  newPortalToken,
  parseDateLabel,
  parseIsoDate,
  ROOMS,
  roomNomor,
  waLink,
  dateToLabel,
  type Room,
  type TenantProfilePayload,
} from "@/lib/kost-data";
import { useEffectiveRooms } from "@/hooks/use-effective-rooms";
import { advanceOneCycle, contractEndOf, deriveRoomStatus, isContractPastEnd, stepBackOneCycle } from "@/lib/room-status";
import {
  INVOICES,
  buildBillingWaMessage,
  buildReceiptWaMessage,
  currentPeriodKey,
  periodKeyOf,
  cyclePeriodLabel,
  periodShortLabel,
  periodSpanShortLabel,
  monthsPerCycle,
  rangePeriodLabel,
  sewaLineLabel,
  multiMonthOfLabel,
  shiftMonthKey,
  type Invoice,
  type InvoiceLine,
  type WaBillingContext,
} from "@/lib/kost-invoices";
import { portalLink } from "@/lib/tenant-portal";
import { openExternal } from "@/lib/open-external";
import { dateSortFromLabel, type CashEntry } from "@/lib/kost-cashflow";
import { periodMonthsFromDescription } from "@/lib/cash-dedup";
import {
  TICKETS,
  TICKET_STATUS_META,
  TICKET_URGENSI_META,
  ticketFromDraft,
  ticketSubject,
  type CreateTicketDraft,
  type Ticket,
  type TicketStatus,
} from "@/lib/ticket-data";
import {
  ANNOUNCEMENTS,
  ANNOUNCEMENT_TODAY_ISO,
  announcementFromDraft,
  announcementTargetLabel,
  periodeLabel,
  targetLabel,
  type Announcement,
  type AnnouncementDraft,
} from "@/lib/announcement-data";
import { savePortalMirror } from "@/lib/portal-mirror";
import { PropertyBanner } from "@/components/kost/property-banner";
import { TrialBanner } from "@/components/kost/trial-banner";
import {
  KasSkeleton,
  MetricStripSkeleton,
  PortalSkeleton,
  RoomMatrixSkeleton,
  RowsSkeleton,
  TagihanSkeleton,
} from "@/components/kost/dashboard-skeletons";
import {
  commitSettingsToCloud,
  buildTrialFreshSettings,
  DEFAULT_SETTINGS,
  fileToPhotoDataUrl,
  isSettingsCloudSyncEnabled,
  nextSettingsId,
  PROPERTY_TYPE_META,
  applyRemoteSettings,
  pauseCloudSync,
  setSettingsCloudSync,
  getServerSettingsSnapshot,
  getSettingsSnapshot,
  subscribeSettings,
  updateStoredSettings,
  TRIAL_PROPERTY_ENTRY_ID,
  TRIAL_STAFF_OWNER_ID,
  type IndoKostSettings,
  type PropertyEntry,
  type PropertyProfile,
  type ThemeKey,
} from "@/lib/app-settings";
import { isTrialSessionEmail, readTrialTokenClient } from "@/lib/trial-shared";
import { loadTrialSession, saveTrialSession } from "@/lib/trial-session-store";

type ViewKey =
  | "denah"
  | "tagihan"
  | "komplain"
  | "pengumuman"
  | "portal"
  | "penghuni"
  | "kas"
  | "pengaturan";

const VIEW_LABELS: Record<ViewKey, string> = {
  denah: "Denah Kamar",
  tagihan: "Tagihan & Invoice",
  komplain: "Komplain & Pemeliharaan",
  pengumuman: "Pengumuman & Broadcast",
  portal: "Portal Penyewa",
  penghuni: "Data Penghuni",
  kas: "Buku Kas",
  pengaturan: "Pengaturan",
};

/** Pesan error ramah untuk toast gagal (dari Error dilempar api-client) */
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : "Terjadi kesalahan tak terduga.";
}

/**
 * Identitas asli pemilik trial dari link mitra (nama owner & nama properti —
 * diisi mitra saat membuat link trial). Bukan data dummy: inilah data properti
 * milik owner, dipakai dashboard trial menggantikan label netral "Properti
 * Saya"/"Owner". Gagal jaringan → null (label netral tetap dipakai).
 */
interface TrialIdentity {
  ownerName: string;
  propertyName: string | null;
}

async function fetchTrialIdentity(token: string): Promise<TrialIdentity | null> {
  try {
    const res = await fetch(`/api/trial/state?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      success?: boolean;
      state?: { ownerName?: string; propertyName?: string | null };
    };
    if (!json?.success || !json.state) return null;
    return {
      ownerName: (json.state.ownerName ?? "").trim(),
      propertyName: (json.state.propertyName ?? "").trim() || null,
    };
  } catch {
    return null; // offline — dashboard trial tetap jalan dgn identitas netral
  }
}

/** "8123456789" → "812-3456-789" style display (matches existing dataset formatting) */
function formatPhone(digits: string): string {
  if (digits.length <= 4) return digits;
  const head = digits.slice(0, 3);
  const rest = digits.slice(3);
  const groups = rest.match(/.{1,4}/g) ?? [];
  return [head, ...groups].join("-");
}

/**
 * Tanggal siklus tagihan penghuni (1–31) dari kamar — dasar label periode sewa
 * sadar-siklus di kwitansi demo ("25 Des 2026 – 24 Jan 2027" sinkron dgn
 * Tagihan Berikutnya). Anchor = nextBillingDate (hari tempo siklus berulang —
 * paritas invoiceCycleOfRoom server), fallback tanggal masuk penghuni.
 * Tanpa anchor valid / tanggal 1 → null (label kalender dipakai).
 */
function cycleDayOfRoom(room: Room): number | null {
  const anchor = room.nextBillingDate?.trim();
  if (anchor && anchor !== "—") {
    const d = parseDateLabel(anchor);
    if (!Number.isNaN(d.getTime())) return d.getDate();
  }
  const masuk = room.tenant?.moveInDate?.trim();
  if (!masuk || masuk === "—") return null;
  try {
    const d = parseDateLabel(masuk);
    return Number.isNaN(d.getTime()) ? null : d.getDate();
  } catch {
    return null;
  }
}

/** Harga add-on check-in (demo) — cermin daftar ADDONS di checkin-modal agar
 *  rincian invoice lokal selalu sama dengan total yang dijanjikan modal. */
const DEMO_ADDON_PRICE: Record<string, number> = {
  "Parkir Motor": 50_000,
  "Parkir Mobil": 150_000,
  "Orang Kedua": 200_000,
};

// ── Properti aktif multi-cabang (Task 124) ───────────────────────────────────
// Pilihan cabang dipersist di localStorage agar login berikutnya langsung ke
// properti yang sama. Default cerdas: properti TERSIMPAN (valid) → default
// server (utamakan "kgp" berdata) → "kgp" → kamar terbanyak.

const ACTIVE_PROPERTY_KEY = "unitku_active_property";

function readStoredActivePropertyId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_PROPERTY_KEY);
  } catch {
    return null;
  }
}

function writeStoredActivePropertyId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_PROPERTY_KEY, id);
    else window.localStorage.removeItem(ACTIVE_PROPERTY_KEY);
  } catch {
    /* kuota penuh / private mode — pilihan tak persist, biarkan */
  }
}

/** Pilih properti aktif dari daftar DATABASE (pure): pilihan tersimpan →
 *  default server → utamakan id "kgp" → kamar terbanyak. null bila daftar kosong. */
function chooseActivePropertyId(
  list: PropertySummary[],
  storedId: string | null,
  serverActiveId: string | null | undefined,
): PropertySummary | null {
  if (list.length === 0) return null;
  if (storedId) {
    const hit = list.find((p) => p.id === storedId);
    if (hit) return hit;
  }
  if (serverActiveId) {
    const hit = list.find((p) => p.id === serverActiveId);
    if (hit) return hit;
  }
  const kgp = list.find((p) => p.id === "kgp");
  if (kgp) return kgp;
  return [...list].sort((a, b) => b.roomCount - a.roomCount)[0] ?? null;
}

export default function IndoKostPage() {
  // ── Sesi demo interaktif (CTA landing "Coba Denah Kost Saya — Gratis") ─────
  // instantDemo: datang dari GET /demo (redirect /dashboard?demo=1) → dataset
  // simulasi 12 kamar dipasang SEKALI di render pertama TANPA panggilan
  // API/Supabase — mode demo tampil < 1 detik dan tidak pernah menunggu DB.
  // DIDEKLARASIKAN PALING AWAL — dipakai initializer mock tiket/pengumuman.
  const [instantDemo] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("demo") === "1",
  );

  // ── Sesi TRIAL via URL (?trial=1 — redirect dari /api/trial/enter) ──────────
  // instantTrial: dashboard trial FRESH STATE dipasang SEKALI di render pertama
  // tanpa panggilan API data — kamar/tagihan/kas mulai KOSONG (bukan dataset
  // demo) dan identitas pengaturan bersih; owner memasukkan data mereka
  // sendiri dari nol. dipakai initializer efek bootstrap & guard efek lain.
  const [instantTrial] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("trial") === "1",
  );

  // ── Data dari Supabase via Route Handlers (external store — kamar/tagihan/kas)
  const dash = useSyncExternalStore(
    subscribeDashboard,
    getDashboardSnapshot,
    getServerDashboardSnapshot,
  );
  const { rooms, invoices, cashEntries, status: dbState } = dash;

  // ── Status kamar DINAMIS — SINGLE SOURCE OF TRUTH (src/lib/room-status.ts) ──
  // HOOK UTAMA penampil data kamar (hooks/use-effective-rooms): status database
  // TIDAK dipercaya mentah-mentah — status efektif dihitung realtime dari
  // selisih hari ini vs tanggal habis kontrak (H-3..H+0 → jatuh tempo kuning;
  // lewat → menunggak merah, TANPA kecuali pembayaran). Berlaku UNIVERSAL
  // untuk semua jenis akun (Admin/Pemilik/Staf/Demo) & semua properti, demo
  // maupun Supabase. "Hari ini" mengikuti ticker pergantian tanggal — dashboard
  // yang dibiarkan terbuka melewati tengah malam bergeser statusnya sendiri
  // (kartu denah, kartu statistik, tab filter, drawer, direktori penghuni,
  // pratinjau portal & mirror) tanpa reload.
  const effectiveRooms = useEffectiveRooms(rooms);
  const [tickets, setTickets] = useState<Ticket[]>(() =>
    // Mock TIDAK PERNAH tampil utk akun riil — hanya sesi demo (?demo=1);
    // akun riil mulai kosong lalu diisi dari database (empty state bila 0).
    instantDemo ? TICKETS : [],
  );
  const [announcements, setAnnouncements] = useState<Announcement[]>(() =>
    instantDemo ? ANNOUNCEMENTS : [],
  );
  const [view, setView] = useState<ViewKey>("denah");
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<TabValue>("all");
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  /** Dialog "Edit Data Penghuni" jalur Denah — dibuka dari tombol pensil di
   *  baris Uang Deposit RoomDrawer (paritas dgn jalur menu Penghuni). */
  const [drawerEditRoomId, setDrawerEditRoomId] = useState<string | null>(null);
  /** Generator Iklan Sosmed — kamar kosong yang sedang dibuatkan iklan */
  const [adRoomId, setAdRoomId] = useState<string | null>(null);
  /** Aksi cepat "Perpanjang Sewa" (kebab kartu Denah Kamar) — kamar terisi
   *  yang kontraknya sedang diperpanjang; modal menerima data kamar+penyewa
   *  otomatis dari objek kamar aktif. */
  const [renewCardRoomId, setRenewCardRoomId] = useState<string | null>(null);
  /** Kwitansi Lunas hasil Perpanjang Sewa — modal pratinjau LANGSUNG terbuka
   *  setelah "Simpan Perpanjangan" sukses (invoice lunas otomatis terbit):
   *  pemilik langsung bisa Cetak/Simpan PDF & Kirim via WA tanpa berpindah ke
   *  Tagihan & Invoice. Null = tutup. */
  const [renewReceipt, setRenewReceipt] = useState<Invoice | null>(null);
  // Pengaturan global — sumber kebenaran: localStorage (useSyncExternalStore), persist otomatis
  const settings = useSyncExternalStore(subscribeSettings, getSettingsSnapshot, getServerSettingsSnapshot);
  const [settingsTab, setSettingsTab] = useState("profil-saya");
  const property = settings.propertyProfile.nama;

  // ── Gerbang lisensi (jual putus Mayar) — non-null = tampilkan layar gembok ─
  const [licenseGate, setLicenseGate] = useState<{
    email: string;
    checkoutUrl: string;
  } | null>(null);

  const [isDemoSession, setIsDemoSession] = useState(false);

  // ── Sesi TRIAL (link /trial dari mitra) — diaktifkan bootstrap/guard sesi ──
  // isTrialSession: sesi trial TERKONFIRMASI (via URL ?trial=1 atau /api/auth/me
  // email trial). trialModeRef: cermin sinkron utk efek fetch API data —
  // respons yang datang SETELAH sesi trial aktif dibuang agar data demo milik
  // sesi demo (properti "kgp") tidak pernah masuk state trial.
  const [isTrialSession, setIsTrialSession] = useState(false);
  const trialModeRef = useRef(false);
  /** Mode data trial aktif — URL ?trial=1 (mount) atau sesi trial terkonfirmasi */
  const isTrialMode = instantTrial || isTrialSession;

  // ── Sesi TRIAL (cookie dipasang /api/trial/enter) — banner & persistensi ──
  // Baca sinkron sekali di mount (client): DemoBanner baru muncul setelah mount
  // (isDemoSession di-set effect) sehingga tidak mungkin mismatch hydration.
  // Trial pengguna melihat TrialBanner — banner demo biasa disembunyikan agar
  // tidak dobel "Mode Demo Interaktif" + "Mode Uji Coba".
  const [hasTrialCookie] = useState(() => readTrialTokenClient() !== null);

  // ── Properti aktif multi-cabang (dari tabel properties via /api/properties) ─
  const [dbProperties, setDbProperties] = useState<PropertySummary[]>([]);
  const [activePropertyId, setActivePropertyId] = useState<string | null>(null);
  /** Properti terpilih terakhir — dibaca ulang setelah applyRemoteSettings agar
   *  sinkron cloud tidak menghidupkan kembali profil properti lama. */
  const chosenPropertyRef = useRef<PropertySummary | null>(null);

  /** Aktifkan dataset simulasi utk sesi demo — dipanggil saat sesi demo
   *  terkonfirmasi (?demo=1 atau /api/auth/me → demo:true). Mock HANYA
   *  boleh tampil di mode demo; akun riil tidak pernah melewati ini.
   *  rescue=true → snapshot hanya dipasang bila bootstrap masih loading
   *  (tidak menimpa data yang sudah hidup). */
  const activateDemoDataset = useCallback((rescue = false) => {
    setIsDemoSession(true);
    if (rescue) rescueDemoIfLoading();
    else applyDemoSnapshot();
    setTickets(TICKETS);
    setAnnouncements(ANNOUNCEMENTS);
  }, []);

  /**
   * Aktifkan sesi TRIAL — dashboard FRESH STATE tanpa data dummy (kebalikan
   * dataset demo). Dipanggil saat sesi trial terkonfirmasi (?trial=1 dari
   * /api/trial/enter, atau /api/auth/me email trial). Alur:
   *   1. trialModeRef diset SINKRON — respons fetch API data yang datang
   *     terlambat dibuang (data demo milik sesi demo tak pernah masuk state).
   *   2. Kamar/tagihan/kas dipulihkan dari persistensi per-token (localStorage)
   *     bila owner trial pernah mengisi data; sesi baru → benar-benar KOSONG.
   *   3. Pengaturan diisi identitas bersih (buildTrialFreshSettings) — TANPA
   *     nama demo; sesi baru kemudian di-hydrate identitas ASLI dari link
   *     trial (nama owner & properti via /api/trial/state).
   *   4. Mutasi berjalan lokal (isTrialMode ikut gerbang demo) + tiap perubahan
   *     dipersist per-token — data owner bertahan antar reload selama trial.
   */
  const activateTrialDataset = useCallback(() => {
    trialModeRef.current = true; // sinkron — fetch API data belakangan dibuang
    setIsTrialSession(true);
    const token = readTrialTokenClient() ?? "";
    setDashboardTrialSession(token || null);
    const saved = token ? loadTrialSession(token) : null;
    // Kamar/tagihan/kas: pulihkan milik owner trial (sesi lanjutan) atau kosong
    applyTrialSnapshot(
      saved?.rooms ?? [],
      saved?.invoices ?? [],
      saved?.cashEntries ?? [],
    );
    setTickets(saved?.tickets ?? []);
    setAnnouncements(saved?.announcements ?? []);
    pauseCloudSync(() =>
      updateStoredSettings((s) => ({
        ...s,
        ...(saved?.settings ?? buildTrialFreshSettings()),
      })),
    );
    if (!token || saved) return; // tanpa token / sesi lanjutan → identitas sudah ada
    // Sesi BARU → tandai snapshot awal (penanda "sudah diinisialisasi" agar
    // reload berikutnya tidak meng-reset kerja owner) lalu hydrate identitas
    // asli dari link trial (nama owner & properti — data mitra, bukan dummy).
    saveTrialSession(token, { settings: getSettingsSnapshot() });
    void fetchTrialIdentity(token).then((identity) => {
      if (!identity) return;
      pauseCloudSync(() =>
        updateStoredSettings((s) => ({
          ...s,
          owner: identity.ownerName
            ? { ...s.owner, nama: identity.ownerName }
            : s.owner,
          propertyProfile: identity.propertyName
            ? { ...s.propertyProfile, nama: identity.propertyName }
            : s.propertyProfile,
          properties: [
            {
              id: TRIAL_PROPERTY_ENTRY_ID,
              name: identity.propertyName || s.propertyProfile.nama || "Properti Saya",
              type: s.propertyProfile.tipe,
              unitCount: 0,
              address: s.propertyProfile.alamat,
              aktif: true,
            },
          ],
          staff: [
            {
              id: TRIAL_STAFF_OWNER_ID,
              nama: identity.ownerName || s.owner.nama || "Owner",
              peran: "Owner",
              whatsapp: s.owner.whatsapp,
              cabang: [],
            },
          ],
        })),
      );
    });
  }, []);

  /** Reset Data Demo — dataset simulasi kembali persis ke kondisi awal.
   *  Murni in-memory (instan, tanpa API): data demo tidak pernah bergantung DB. */
  const handleResetDemo = useCallback(() => {
    applyDemoSnapshot();
    // Modul lokal (tiket & pengumuman) kembali ke dataset awal juga
    setTickets(TICKETS);
    setAnnouncements(ANNOUNCEMENTS);
    setSelectedRoomId(null);
    setAdRoomId(null);
    toast.success("Data demo berhasil direset", {
      description:
        "Seluruh data simulasi kembali ke kondisi awal — 12 kamar, penghuni, tagihan, buku kas & komplain.",
    });
  }, []);

  // ── Sesi staf mandiri (/staff?token=…) — null = akses owner penuh ──
  const staffSession = useSyncExternalStore(
    subscribeStaffSession,
    getStaffSessionSnapshot,
    getServerStaffSessionSnapshot,
  ) as StaffSession | null;
  const isPenjaga = staffSession?.role === "PENJAGA_TEKNISI";
  /** Owner & Admin Operasional boleh mengubah data; Penjaga hanya melihat */
  const canManageRooms = !staffSession || staffSession.role === "ADMIN_OPERASIONAL";

  // ── Notifikasi pendaftar baru (Super Admin saja) ──
  /** Sesi Super Admin? (dari /api/auth/me) — mengaktifkan watcher realtime,
   *  badge merah nav & PWA app badge. Sesi demo/staf tidak pernah true. */
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);

  const handleStaffLogout = () => {
    clearStaffSession();
    setView("denah");
    setSettingsTab("profil-saya");
    toast.success("Sesi staf ditutup", {
      description: "Perangkat ini kembali ke tampilan owner.",
    });
  };

  // Check-in modal (topbar + vacant room drawer)
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinPreselect, setCheckinPreselect] = useState<string | null>(null);

  // Room CRUD modals
  const [addRoomOpen, setAddRoomOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [manageRoomId, setManageRoomId] = useState<string | null>(null);
  /** Kebab-menu delete → double confirmation (occupied rooms are rejected with a toast) */
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState<Room | null>(null);

  // ── DECOUPLED BILLING — tawaran "Perpanjang Masa Kontrak" ────────────────
  // Bila tagihan berikutnya (hasil Tandai Lunas) melewati akhir masa kontrak,
  // pemilik diminta konfirmasi memperpanjang kontrak hingga tanggal tagihan
  // berikutnya — masa komitmen mengikuti sewa yang sudah dibayar.
  const [billingExtend, setBillingExtend] = useState<{
    roomId: string;
    roomLabel: string;
    tenantName: string;
    /** Jatuh tempo tagihan berikutnya = usulan akhir kontrak baru */
    newEndLabel: string;
    /** Akhir masa kontrak saat ini */
    contractEndLabel: string;
  } | null>(null);

  const selectedRoom = useMemo(
    () => effectiveRooms.find((r) => r.id === selectedRoomId) ?? null,
    [effectiveRooms, selectedRoomId]
  );

  const drawerEditRoom = useMemo(
    () => effectiveRooms.find((r) => r.id === drawerEditRoomId) ?? null,
    [effectiveRooms, drawerEditRoomId]
  );

  const adRoom = useMemo(
    () => rooms.find((r) => r.id === adRoomId) ?? null,
    [rooms, adRoomId]
  );

  /** Kamar target aksi cepat Perpanjang Sewa — dari effectiveRooms agar
   *  tanggal habis kontrak & status yang tampil di modal selalu terkini. */
  const renewCardRoom = useMemo(
    () => effectiveRooms.find((r) => r.id === renewCardRoomId) ?? null,
    [effectiveRooms, renewCardRoomId]
  );

  // ── Pengaturan: persist ke localStorage + tema global ────────────────────
  const updateSettings = useCallback((patch: Partial<IndoKostSettings> | ((s: IndoKostSettings) => Partial<IndoKostSettings>)) => {
    updateStoredSettings(patch);
  }, []);

  /** Simpan daftar properti DATABASE + tetapkan properti aktif (localStorage →
   *  default server "utamakan kgp" → kamar terbanyak) dan set scope fetch
   *  dashboard (kamar/tagihan/kas) ke propertyId terpilih. Dipakai bootstrap,
   *  sinkron profil & refresh manual — idempoten, hasil murni dari input. */
  const applyPropertyList = useCallback(
    (list: PropertySummary[], serverActiveId: string | null | undefined) => {
      setDbProperties(list);
      const stored = readStoredActivePropertyId();
      const chosen = chooseActivePropertyId(list, stored, serverActiveId);
      chosenPropertyRef.current = chosen;
      const scopeId = chosen?.id ?? null;
      if (scopeId !== stored) writeStoredActivePropertyId(scopeId);
      setActivePropertyId(scopeId);
      setDashboardPropertyScope(scopeId);
      return chosen;
    },
    [],
  );

  /** Terapkan identitas properti TERPILIH ke profil & rekening — dipanggil
   *  setelah applyRemoteSettings agar nilai cloud basi (mis. nama properti
   *  lama hasil default salah) tidak menimpa cabang yang sedang dikelola. */
  const applyChosenPropertyToSettings = useCallback(() => {
    const chosen = chosenPropertyRef.current;
    if (!chosen) return;
    pauseCloudSync(() =>
      updateStoredSettings((s) => ({
        propertyProfile: {
          ...s.propertyProfile,
          nama: chosen.name,
          tipe: (chosen.tipe in PROPERTY_TYPE_META
            ? chosen.tipe
            : s.propertyProfile.tipe) as PropertyProfile["tipe"],
          alamat: chosen.alamat || s.propertyProfile.alamat,
          fotoUrl: chosen.fotoUrl ?? s.propertyProfile.fotoUrl,
        },
        rekening: {
          bank: chosen.bankName ?? s.rekening.bank,
          noRek: chosen.bankAccountNo ?? s.rekening.noRek,
          atasNama: chosen.bankAccountName ?? s.rekening.atasNama,
          qrisImageUrl: chosen.qrisImageUrl ?? s.rekening.qrisImageUrl,
          qrisNmid: chosen.qrisNmid ?? s.rekening.qrisNmid,
        },
      })),
    );
  }, []);

  useEffect(() => {
    document.documentElement.dataset.ikTheme = settings.theme;
  }, [settings.theme]);


  // ── Bootstrap data dashboard ────────────────────────────────────────────────
  // MODE DEMO (?demo=1 dari GET /demo): pasang dataset simulasi 12 kamar
  // SEKALI jalan TANPA memanggil API/Supabase sama sekali — tidak ada loading,
  // tidak pernah "0 Kamar", tidak pernah skeleton menunggu database.
  //
  // AKUN ASLI: cek properti dulu (belum onboarding → langsung wizard
  // /onboarding, bukan error), lalu muat kamar/tagihan/kas DI LATAR BELAKANG —
  // shell dashboard tampil instan, hanya kartu data memakai skeleton shimmer.
  // Seluruh alur memakai try-catch-finally + fetch ber-timeout + watchdog 5 dtk
  // — apa pun yang terjadi (sukses, data kosong, error, database menggantung),
  // skeleton SELALU selesai dan pengguna tidak pernah menatap placeholder abadi.
  useEffect(() => {
    if (instantDemo) {
      // Sesi demo via URL — dataset simulasi instan (0 panggilan API/DB)
      activateDemoDataset();
      return;
    }
    if (instantTrial) {
      // Sesi trial via URL — dashboard FRESH STATE instan (0 panggilan API data):
      // kamar/tagihan/kas KOSONG (atau data milik owner trial dari persistensi
      // per-token), TANPA dataset demo. Pengaman: ?trial=1 yang diketik manual
      // oleh akun riil berlisensi dikembalikan ke dashboard normal setelah
      // sesi terkonfirmasi bukan demo.
      activateTrialDataset();
      getAuthMeOnce()
        .then((me) => {
          if (!me.demo) window.location.replace("/dashboard");
        })
        .catch(() => {});
      return;
    }

    let alive = true;
    let navigating = false;

    // Watchdog: database tak pernah menjawab dalam 5 detik → lepas ke mode
    // offline (data kosong + banner retry, TANPA dummy utk akun riil) — TIDAK
    // ada loader tak berujung.
    const watchdog = setTimeout(() => {
      if (alive) markStalled();
    }, 5_000);

    const sync = () =>
      loadDashboard().catch((err: unknown) => {
        toast.error("Gagal terhubung database", {
          description:
            err instanceof Error
              ? err.message
              : "Data tidak dimuat dari server — periksa koneksi lalu coba sambungkan ulang.",
        });
      });

    (async () => {
      try {
        const res = await api.getProperty();
        if (!alive) return;
        clearTimeout(watchdog);
        // Daftar properti DATABASE + properti aktif default cerdas (utamakan
        // "kgp" berdata, BUKAN properti kosong hasil onboarding) + scope fetch.
        applyPropertyList(res.properties ?? [], res.property?.id ?? null);
        if (res.property === null) {
          // ANTI PING-PONG: sebelum melempar ke wizard, pastikan ini BUKAN
          // sesi demo — wizard onboarding memantulkan demo balik ke
          // /dashboard?demo=1; tanpa guard ini /onboarding ⇄ /dashboard
          // berputar tanpa ujung (reload abadi). Sesi demo cukup dipasang
          // snapshot simulasi instan di sini.
          try {
            const me = await getAuthMeOnce();
            if (!alive) return;
            if (me.demo) {
              activateDemoDataset(true);
              return;
            }
          } catch {
            return; // sesi tak terkonfirmasi → jangan redirect membuta
          }
          // Akun belum punya properti → wizard onboarding (bukan loader/error)
          navigating = true;
          window.location.replace("/onboarding");
          return;
        }
        await sync();
      } catch {
        // getProperty gagal (database offline) — tidak bisa dibedakan dari
        // "belum onboarding" → lanjutkan alur fallback data perangkat
        if (!alive) return;
        await sync();
      } finally {
        // Jaminan terakhir: status "loading" tidak boleh tersisa apa pun yang
        // terjadi (watchdog sudah dibersihkan; sync selalu menetapkan status).
        clearTimeout(watchdog);
        if (alive && !navigating) markStalled();
      }
    })();

    return () => {
      alive = false;
      clearTimeout(watchdog);
    };
  }, [instantDemo, instantTrial, applyPropertyList, activateTrialDataset]);

  // ── Bootstrap tiket komplain dari database (cloud-first, fallback mock demo)
  // Scoped ?propertyId= — panel Komplain hanya menampilkan tiket milik cabang
  // yang dikelola; otomatis dimuat ulang saat berganti properti di switcher.
  // Sesi TRIAL: tiket mulai kosong/milik owner trial (persistensi lokal) —
  // komplain contoh milik sesi demo tidak pernah tampil.
  useEffect(() => {
    if (instantDemo || instantTrial) return; // demo/trial: data lokal — tanpa API
    let alive = true;
    api
      .getTickets(activePropertyId)
      .then((res) => {
        // trialModeRef: respons yang datang SETELAH sesi trial terdeteksi
        // (pengunjung /dashboard biasa yang ternyata trial) dibuang —
        // dataset komplain demo tidak boleh menimpa data trial.
        if (alive && !trialModeRef.current) setTickets(res.tickets);
      })
      .catch(() => {
        /* offline — tetap kosong (bukan mock); banner offline + retry aktif */
      });
    return () => {
      alive = false;
    };
  }, [instantDemo, instantTrial, activePropertyId]);

  // ── Bootstrap PENGUMUMAN dari database (akun riil & sesi demo) ──────────────
  // Dulu pengumuman hanya state lokal perangkat — tidak pernah ikut pindah
  // perangkat dan tak terlihat penyewa di /portal perangkat lain. Kini
  // cloud-first untuk SEMUA sesi (sinkron Portal Penyewa):
  //   • Akun riil : memuat dari tabel announcements milik propertinya;
  //                 gagal → tetap kosong (TIDAK PERNAH mock).
  //   • Sesi demo : memuat dari database (seed + buatan user agar panel =
  //                 portal); gagal (offline/sandbox) → dataset simulasi lokal
  //                 yang sudah terpasang tetap dipakai.
  // Scoped ?propertyId= — panel hanya memuat pengumuman cabang yang dikelola;
  // otomatis dimuat ulang saat berganti properti di switcher.
  // Sesi TRIAL: pengumuman mulai kosong/milik owner trial — pengumuman contoh
  // milik properti demo "kgp" tidak pernah tampil di dashboard trial.
  useEffect(() => {
    if (instantDemo || instantTrial) return; // demo/trial: data lokal — tanpa API
    let alive = true;
    api
      .getAnnouncements(activePropertyId)
      .then((res) => {
        // trialModeRef — lihat catatan efek tiket: respons terlambat dibuang
        if (alive && !trialModeRef.current) setAnnouncements(res.announcements);
      })
      .catch((err: unknown) => {
        // Demo/trial: biarkan data lokal (offline tetap hidup).
        // Akun riil: tetap kosong — konsisten dgn prinsip "akun riil tidak
        // pernah melihat data dummy"; banner offline dashboard menandai gagal.
        if (!instantDemo && !trialModeRef.current) {
          console.warn(
            "[UnitKu] Pengumuman gagal dimuat dari database:",
            err instanceof Error ? err.message : err,
          );
        }
      });
    return () => {
      alive = false;
    };
  }, [instantDemo, instantTrial, activePropertyId]);

  // ── Persistensi sesi TRIAL — tiket, pengumuman & pengaturan per token ──────
  // Kamar/tagihan/kas dipersist di dalam dashboard-store (updateRooms/dll.);
  // tiga bagian ini menutup sisanya. Deklarasi SETELAH efek bootstrap agar
  // snapshot trial (kosong/pulihan) sudah terpasang sebelum penulisan pertama.
  useEffect(() => {
    if (!isTrialMode) return;
    const token = readTrialTokenClient();
    if (!token) return;
    saveTrialSession(token, { tickets, announcements });
  }, [isTrialMode, tickets, announcements]);

  useEffect(() => {
    if (!isTrialMode) return;
    const token = readTrialTokenClient();
    if (!token) return;
    saveTrialSession(token, { settings });
  }, [isTrialMode, settings]);

  /** "Hari ini" versi ISO (yyyy-mm-dd) — status tayang pengumuman akun riil
   *  memakai tanggal nyata; sesi demo memakai snapshot dataset (ISO demo).
   *  Sesi TRIAL juga memakai tanggal nyata — pengumuman yang dibuat owner
   *  trial adalah pengumuman riil miliknya, bukan konten dataset demo. */
  const realTodayISO = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate(),
    ).padStart(2, "0")}`;
  }, []);
  const announcementTodayISO = instantDemo || isDemoSession ? ANNOUNCEMENT_TODAY_ISO : realTodayISO;

  /** Tombol "Coba Sambungkan Ulang" pada banner offline */
  const handleRetrySync = () => {
    loadDashboard().catch((err: unknown) => {
      toast.error("Gagal terhubung database", {
        description:
          err instanceof Error
            ? err.message
            : "Data tidak dimuat dari server — periksa koneksi lalu coba sambungkan ulang.",
      });
    });
  };

  // ── Paksa Sinkronkan / Muat Ulang (header Denah) ────────────────────────────
  // Tarik ulang SELURUH data dashboard dari Supabase tanpa reload halaman:
  // kamar + tagihan + kas (reloadDashboardData), daftar properti switcher,
  // tiket komplain & pengumuman — semuanya ter-scope properti aktif. Dipakai
  // saat indikator menampilkan "Belum tersinkron (Offline)", setelah gagal
  // validasi, atau sekadar ingin memastikan data terbaru tampil realtime.
  // Sukses → indikator sinkron kembali hijau (operasi cloud terakhir berhasil).
  const [forceSyncing, setForceSyncing] = useState(false);
  const handleForceSync = () => {
    if (instantDemo || isDemoSession || isTrialMode) {
      toast.info("Mode demo memakai data simulasi lokal", {
        description:
          "Sesi demo tidak tersambung ke cloud — gunakan Reset Data Demo untuk memulihkan kondisi awal.",
      });
      return;
    }
    if (forceSyncing) return;
    setForceSyncing(true);
    Promise.all([
      reloadDashboardData(),
      api.getProperty().then((res) => {
        applyPropertyList(res.properties ?? [], res.property?.id ?? null);
      }),
      activePropertyId
        ? api.getTickets(activePropertyId).then((res) => setTickets(res.tickets))
        : Promise.resolve(),
      activePropertyId
        ? api.getAnnouncements(activePropertyId).then((res) => setAnnouncements(res.announcements))
        : Promise.resolve(),
    ])
      .then(() => {
        toast.success("Data berhasil dimuat ulang", {
          description:
            "Kamar, tagihan, buku kas, komplain & pengumuman ditarik langsung dari cloud Supabase.",
        });
      })
      .catch((err: unknown) => {
        toast.error("Gagal memuat ulang data", { description: errMsg(err) });
      })
      .finally(() => setForceSyncing(false));
  };

  // ── Guard onboarding + gerbang lisensi (jual putus Mayar) ───────────────────
  // Semua panggilan ber-timeout (api.getAuthMe/getLicense/getProperty) sehingga
  // guard tidak pernah menggantung; kegagalan ditangani try-catch per langkah.
  useEffect(() => {
    if (instantDemo) return; // demo: banner & data mock sudah aktif — tanpa API
    let alive = true;
    (async () => {
      let info: Awaited<ReturnType<typeof api.getAuthMe>> | null = null;
      try {
        info = await getAuthMeOnce(); // cache bersama bootstrap — konsisten & hemat
      } catch {
        return; // /api/auth/me gagal — middleware sudah menangani sesi
      }
      if (!alive || !info?.user) return;
      // Tandai sesi Super Admin — mengaktifkan notifikasi pendaftar baru
      setIsSuperAdmin(info.isSuperAdmin === true);
      // Sesi demo/trial → tanpa gerbang lisensi & tanpa redirect onboarding.
      // Sesi TRIAL (email khusus "trial@unitku.id") → dashboard FRESH STATE
      // (bukan dataset demo) — jalur ini menangani owner trial yang membuka
      // /dashboard langsung tanpa ?trial=1 (bookmark/PWA/reload tab lama).
      if (info.demo) {
        if (isTrialSessionEmail(info.user?.email)) {
          activateTrialDataset(); // selalu terapkan — idempoten, pulihan per-token
        } else {
          // Bila bootstrap masih menggantung (database hang), selamatkan UI
          // dengan data simulasi instan — demo tidak menunggu database.
          activateDemoDataset(true);
        }
        return;
      }
      // Gerbang lisensi dulu: belum lunas → layar gembok (sebelum onboarding)
      try {
        const lic = await api.getLicense();
        if (!alive) return;
        if (lic && lic.licensed === false) {
          setLicenseGate({
            email: info.user?.email ?? "",
            checkoutUrl: typeof lic.checkoutUrl === "string" ? lic.checkoutUrl : "",
          });
          return;
        }
        // API lisensi gagal (offline) → fail-open; lanjut cek properti
      } catch {
        if (!alive) return;
      }
      // Lisensi OK → pastikan properti ada; belum → wizard onboarding
      try {
        const res = await api.getProperty();
        if (alive && res.property === null) {
          window.location.replace("/onboarding");
        }
      } catch {
        /* offline — biarkan mode demo/offline berjalan */
      }
    })();
    return () => {
      alive = false;
    };
  }, [instantDemo, activateTrialDataset]);

  // ── Sinkron profil properti & rekening dari database (cloud = sumber kebenaran)
  // Sesi TRIAL: identitas profil milik owner trial (persistensi per-token) —
  // identitas properti demo "kgp" dari database tidak pernah menimpanya.
  useEffect(() => {
    if (instantDemo || instantTrial) return; // demo/trial: profil lokal — tanpa API
    let alive = true;
    api
      .getProperty()
      .then((res) => {
        // trialModeRef — respons yang datang setelah sesi trial terdeteksi
        // dibuang (lihat catatan efek tiket); identitas trial dipertahankan.
        if (!alive || trialModeRef.current) return;
        // Daftar & properti TERPILIH (multi-cabang) — konsisten dgn bootstrap;
        // fallback ke res.property bila daftar tak tersedia (API lama/offline).
        const p =
          applyPropertyList(res.properties ?? [], res.property?.id ?? null) ?? res.property;
        // Belum onboarding (properti null) → guard onboarding yang menangani
        if (!p) return;
        // pauseCloudSync: nilai ini BERSUMBER dari server — jangan di-push balik
        pauseCloudSync(() =>
          updateStoredSettings((s) => ({
            propertyProfile: {
              ...s.propertyProfile,
              nama: p.name,
              tipe: (p.tipe in PROPERTY_TYPE_META
                ? p.tipe
                : s.propertyProfile.tipe) as PropertyProfile["tipe"],
              alamat: p.alamat ?? s.propertyProfile.alamat,
              fotoUrl: p.fotoUrl ?? s.propertyProfile.fotoUrl,
            },
            rekening: {
              bank: p.bankName ?? s.rekening.bank,
              noRek: p.bankAccountNo ?? s.rekening.noRek,
              atasNama: p.bankAccountName ?? s.rekening.atasNama,
              qrisImageUrl: p.qrisImageUrl ?? s.rekening.qrisImageUrl,
              qrisNmid: p.qrisNmid ?? s.rekening.qrisNmid,
            },
          })),
        );
      })
      .catch(() => {
        /* offline — biarkan pengaturan lokal */
      });
    return () => {
      alive = false;
    };
  }, [instantDemo, instantTrial, applyPropertyList]);

  // ── Sinkron PENGATURAN owner dari cloud (Profil Saya, Staf, Template WA,
  // Fasilitas, Tema) — perbaikan data-reset: bagian pengaturan ini dulu HANYA
  // di localStorage, sehingga login dari perangkat lain / clear storage
  // menampilkan data dummy. Sekarang cloud = sumber kebenaran (owner_settings);
  // localStorage tinggal cache instan. Sesi demo & TRIAL tetap murni perangkat
  // (trial memakai identitas bersih + persistensi per-token, bukan cloud).
  useEffect(() => {
    if (instantDemo || instantTrial) {
      setSettingsCloudSync(false); // demo/trial: tidak pernah push ke cloud
      return;
    }
    let alive = true;
    (async () => {
      // Bedakan sesi demo (cookie) vs akun riil SEBELUM menyentuh cache lokal —
      // sesi demo pada perangkat baru memang berbasis dataset default.
      let isDemo = false;
      let sessionEmail = "";
      try {
        const me = await getAuthMeOnce();
        isDemo = me.demo === true;
        sessionEmail = me.user?.email ?? "";
      } catch {
        /* tak terkonfirmasi — perlakukan sebagai akun riil (aman) */
      }
      if (!alive) return;
      if (isDemo) {
        setSettingsCloudSync(false);
        return;
      }

      // ARSITEKTUR DATA (akun riil): bila cache lokal masih persis dataset
      // default (perangkat baru / clear storage), NETRALKAN identitas agar
      // dashboard tidak pernah memamerkan "Kost Griya Pratama · 12 Kamar"
      // seolah-olah itu data owner. Perangkat yang sudah punya data owner asli
      // (cache ≠ default) tidak disentuh. Cloud yang menjawab akan mengisi
      // identitas sebenarnya via applyRemoteSettings.
      pauseCloudSync(() =>
        updateStoredSettings((s) => {
          const untouchedDefaults =
            s.propertyProfile.nama === DEFAULT_SETTINGS.propertyProfile.nama &&
            s.owner.nama === DEFAULT_SETTINGS.owner.nama &&
            s.rekening.noRek === DEFAULT_SETTINGS.rekening.noRek &&
            s.properties.length === DEFAULT_SETTINGS.properties.length &&
            s.properties[0]?.name === DEFAULT_SETTINGS.properties[0]?.name;
          if (!untouchedDefaults) return {};
          return {
            propertyProfile: {
              ...s.propertyProfile,
              nama: "Properti Saya",
              alamat: "",
            },
            owner: { ...s.owner, nama: "Owner" },
            properties: [],
          };
        }),
      );

      try {
        const res = await api.getSettings();
        if (!alive) return;
        // degraded = tabel owner_settings belum dibuat (SQL belum dijalankan)
        // → tetap mode lokal, tanpa error — tabel dibuat otomatis via self-heal
        // di /api/settings (ensureOwnerSettingsTable).
        if (res.demo || !res.settings) {
          setSettingsCloudSync(false);
          return;
        }
        // OVERWRITE CACHE LINTAS AKUN: bila cloud belum menyimpan daftar
        // properti (baris owner_settings masih kosong) dan cache lokal berasal
        // dari akun LAIN di perangkat yang sama (email pemilik cache ≠ email
        // sesi), buang daftar properti/staf/template cache tersebut — cloud
        // WAJIB menimpa cache supaya akun lain tidak melihat data akun lain.
        const cachedEmail = getSettingsSnapshot().owner.email;
        if (
          res.settings.properties == null &&
          cachedEmail &&
          sessionEmail &&
          cachedEmail !== sessionEmail
        ) {
          console.info(
            "[UnitKu] Cache pengaturan lokal milik akun lain — dibuang, menunggu data cloud akun ini.",
          );
          pauseCloudSync(() =>
            updateStoredSettings((s) => ({
              ...s,
              properties: [],
              staff: [],
            })),
          );
        }
        applyRemoteSettings(res.settings); // cloud menang atas cache lokal
        // Profil properti kembali ke cabang TERPILIH — nilai cloud basi (dari
        // sesi lama dgn default salah) tidak boleh menimpa pilihan aktif.
        applyChosenPropertyToSettings();
        setSettingsCloudSync(true); // edit berikutnya otomatis di-push
      } catch (err: unknown) {
        // offline — pengaturan lokal (netral/owner asli) tetap dipakai;
        // banner offline dashboard sudah menandai koneksi bermasalah.
        if (alive) setSettingsCloudSync(false);
        console.warn(
          "[UnitKu] Pengaturan gagal dimuat dari server:",
          err instanceof Error ? err.message : err,
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [instantDemo, instantTrial, applyChosenPropertyToSettings]);

  // ── Anti-stuck akun baru: bila dashboard jatuh ke mode offline saat mount
  // (getProperty sempat menggantung), verifikasi properti SEKALI database
  // menjawab — akun yang ternyata belum onboarding langsung diarahkan ke
  // wizard, bukan tertahan di data demo perangkat tanpa penjelasan.
  // Sesi TRIAL tidak pernah offline (snapshot lokal langsung "ready") — guard
  // demo/trial di bawah murni pengaman berlapis.
  useEffect(() => {
    if (dbState !== "offline" || instantDemo || instantTrial || licenseGate) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      api
        .getProperty()
        .then(async (res) => {
          if (!alive || res.property !== null) return; // properti ada → biarkan banner offline + retry bekerja
          // ANTI PING-PONG: properti null + sesi demo → wizard akan memantul
          // balik ke /dashboard?demo=1 (reload abadi). Cukup aktifkan snapshot
          // demo instan di sini — JANGAN lempar sesi demo ke /onboarding.
          try {
            const me = await getAuthMeOnce();
            if (!alive) return;
            if (me.demo) {
              if (isTrialSessionEmail(me.user?.email)) {
                activateTrialDataset(); // trial → fresh state, bukan dataset demo
              } else {
                activateDemoDataset(true);
              }
              return;
            }
          } catch {
            return; // sesi tak terkonfirmasi → jangan redirect membuta
          }
          if (alive) window.location.replace("/onboarding");
        })
        .catch(() => {
          if (alive) timer = setTimeout(check, 8_000); // DB belum menjawab
        });
    };
    check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [dbState, instantDemo, instantTrial, licenseGate, activateTrialDataset]);

  const manageRoom = useMemo(
    () => rooms.find((r) => r.id === manageRoomId) ?? null,
    [rooms, manageRoomId]
  );

  // Only ready-to-rent vacant rooms are bookable (perbaikan/nonaktif excluded)
  const vacantRooms = useMemo(
    () =>
      rooms.filter(
        (r) => r.status === "kosong" && (r.operational ?? "siap") === "siap"
      ),
    [rooms]
  );

  // Tab counts reflect the current search query (Denah view) — status dinamis
  const searchedRooms = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return effectiveRooms;
    return effectiveRooms.filter(
      (r) =>
        roomNomor(r).toLowerCase().includes(q) ||
        (r.tenant?.name.toLowerCase().includes(q) ?? false)
    );
  }, [effectiveRooms, query]);

  const invoiceAlerts = useMemo(
    () =>
      effectiveRooms.filter((r) => r.status === "jatuhTempo" || r.status === "menunggak").length,
    [effectiveRooms]
  );

  const ticketAlerts = useMemo(
    () => tickets.filter((t) => t.status === "menunggu").length,
    [tickets]
  );

  // ── Portal Penyewa (magic token link) ──────────────────────────────
  // Pratinjau in-app memakai token penyewa dengan tagihan tertunggak
  // (fallback: Kamar 102, lalu penyewa mana pun). Halaman /portal?token=
  // selalu me-resolve data milik token tersebut saja.
  const portalPreviewToken = useMemo(() => {
    const unpaidRoom = rooms.find((r) => {
      if (!r.tenant) return false;
      const inv = invoices.find((i) => i.roomId === r.id && i.tenantName);
      return inv != null && inv.status !== "lunas";
    });
    const fallback =
      rooms.find((r) => r.id === "102" && r.tenant) ?? rooms.find((r) => r.tenant);
    return (unpaidRoom ?? fallback)?.tenant?.portalToken ?? null;
  }, [rooms, invoices]);

  const portalRoom = useMemo(
    () =>
      portalPreviewToken
        ? rooms.find((r) => r.tenant?.portalToken === portalPreviewToken) ?? null
        : null,
    [rooms, portalPreviewToken]
  );

  // Mirror state → localStorage: halaman publik /portal (tab baru) membaca
  // data terkini (lunas, check-in baru, banner pengumuman, reset) tanpa backend.
  useEffect(() => {
    savePortalMirror({ rooms: effectiveRooms, invoices, announcements, propertyName: property });
  }, [effectiveRooms, invoices, announcements, property]);

  const handleNavigate = (key: string) => {
    setMobileOpen(false);
    setSelectedRoomId(null);
    setView(key as ViewKey);
  };

  /** Open Pengaturan → tab "Zona Berbahaya" (sidebar footer shortcut) */
  const handleOpenDangerZone = () => {
    setMobileOpen(false);
    setSelectedRoomId(null);
    setView("pengaturan");
    setSettingsTab("danger");
  };

  // ── Skeleton in-place: selama sinkron awal berjalan, shell dashboard tetap
  // tampil penuh (sidebar, topbar, banner properti, tab) — hanya kartu data
  // (metrik, denah, tabel) yang memakai placeholder shimmer. Layar penuh tidak
  // pernah diblokir halaman kosong/spinner saat data disinkronkan.
  const isDataLoading = dbState === "loading";

  // ── Mode data lokal: sesi demo (?demo=1 / sesi demo cookie) atau akun riil
  // yang sedang offline (database tak terjangkau → data kosong + banner).
  // Di sesi demo, data di memori adalah dataset simulasi yang TIDAK ada di
  // cloud — mutasi pembayaran wajib murni lokal; memanggil API dulu-lah yang
  // memicu error "Tagihan tidak ditemukan" / 401. Di mode offline akun riil
  // datanya kosong sehingga cabang ini praktis no-op (tidak ada yang bisa
  // dimutasi) — simpan ulang hanya bisa setelah koneksi pulih.

  // ── Pengunjung mode demo (?demo=1 / sesi demo cookie) → target konversi
  // Meta Ads: sticky bottom bar "Beli Lisensi Sekarang" (DemoConvertBar).
  const isDemoVisitor = instantDemo || isDemoSession || isTrialMode;

  // ── Ganti tema — SERVER-FIRST utk akun riil (sinkron lintas perangkat) ────
  // Dulu: hanya localStorage + push debounce (1,2 dtk) — tema bisa tertinggal
  // di perangkat saat tab ditutup cepat & tak ada jaminan sampai ke cloud.
  // Kini: PUT /api/settings (commitSettingsToCloud) dikirim DULU; tema baru
  // diterapkan ke seluruh aplikasi hanya setelah server mengonfirmasi. Gagal
  // → tema lama tetap dipakai + toast merah (doktrin cloud-first, tanpa
  // pura-pura sukses). Demo & sesi sebelum bootstrap cloud → lokal instan.
  const handleThemeChange = useCallback(
    (t: ThemeKey) => {
      if (isDemoVisitor || !isSettingsCloudSyncEnabled()) {
        updateSettings({ theme: t }); // demo / staf / bootstrap belum siap → lokal saja
        return;
      }
      void (async () => {
        const ok = await commitSettingsToCloud({ theme: t });
        if (!ok) {
          toast.error("Gagal mengganti tema", {
            description:
              "Tema belum tersimpan ke cloud — periksa koneksi internet lalu coba lagi.",
          });
        }
      })();
    },
    [isDemoVisitor, updateSettings],
  );

  // ── Refresh manual data cloud (tombol ikon di header) ────────────────
  // Tarik ulang SEMUA dataset dari Supabase tanpa reload tab: kamar, tagihan,
  // kas (reloadDashboardData), profil properti & rekening, pengaturan owner
  // (termasuk TEMA — overwrite lintas perangkat), tiket komplain & pengumuman.
  // Feedback: ikon berputar + tombol disabled selama fetch, toast ringkas saat
  // selesai. Demo disembunyikan (sesi demo tidak pernah menyentuh cloud).
  const [refreshingCloud, setRefreshingCloud] = useState(false);

  const handleRefreshCloud = useCallback(async () => {
    if (refreshingCloud || isDemoVisitor) return;
    setRefreshingCloud(true);
    try {
      const [propertyRes, settingsRes, ticketsRes, announcementsRes] = await Promise.all([
        api.getProperty(),
        api.getSettings(),
        api.getTickets(),
        api.getAnnouncements(),
      ]);
      // Daftar properti terbaru + properti TERPILIH (multi-cabang) — scope
      // fetch dashboard diperbarui SEBELUM reload kamar/tagihan/kas.
      const chosen =
        applyPropertyList(propertyRes.properties ?? [], propertyRes.property?.id ?? null) ??
        propertyRes.property;
      await Promise.all([
        reloadDashboardData(), // kamar + tagihan + kas (melempar bila gagal)
        (async () => {
          // Profil properti & rekening cabang TERPILIH — cloud menang atas cache lokal
          const p = chosen;
          if (p) {
            pauseCloudSync(() =>
              updateStoredSettings((s) => ({
                propertyProfile: {
                  ...s.propertyProfile,
                  nama: p.name,
                  tipe: (p.tipe in PROPERTY_TYPE_META
                    ? p.tipe
                    : s.propertyProfile.tipe) as PropertyProfile["tipe"],
                  alamat: p.alamat ?? s.propertyProfile.alamat,
                  fotoUrl: p.fotoUrl ?? s.propertyProfile.fotoUrl,
                },
                rekening: {
                  bank: p.bankName ?? s.rekening.bank,
                  noRek: p.bankAccountNo ?? s.rekening.noRek,
                  atasNama: p.bankAccountName ?? s.rekening.atasNama,
                  qrisImageUrl: p.qrisImageUrl ?? s.rekening.qrisImageUrl,
                  qrisNmid: p.qrisNmid ?? s.rekening.qrisNmid,
                },
              })),
            );
          }
          // Pengaturan owner (profil, staf, template, fasilitas & TEMA) —
          // applyRemoteSettings menimpa cache localStorage dgn nilai cloud.
          if (!settingsRes.demo && settingsRes.settings) {
            applyRemoteSettings(settingsRes.settings);
            // Profil kembali ke cabang TERPILIH setelah cloud menimpa cache
            applyChosenPropertyToSettings();
          }
        })(),
      ]);
      setTickets(ticketsRes.tickets);
      setAnnouncements(announcementsRes.announcements);
      toast.success("Data cloud berhasil diperbarui!", {
        description:
          "Kamar, tagihan, kas, penghuni, pengumuman & tema ditarik ulang dari Supabase.",
      });
    } catch (err: unknown) {
      toast.error("Gagal memperbarui data cloud", {
        description: errMsg(err),
      });
    } finally {
      setRefreshingCloud(false);
    }
  }, [refreshingCloud, isDemoVisitor, applyPropertyList, applyChosenPropertyToSettings]);

  /** Id unik entri kas lokal (demo/offline) — hindari tabrakan KAS-… */
  const localCashId = () => `KAS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  /** Tandai lunas versi lokal (demo & offline) — instan di memori, tanpa API:
   *  invoice lunas, kartu kamar badge hijau, pemasukan masuk Buku Kas lokal,
   *  dan nextBillingDate maju SATU siklus sewa (decoupled billing — cermin
   *  PATCH /api/invoices). Bila tagihan belum ada di state (tanpa stateInv),
   *  record invoice periode terkait langsung dibuat berstatus lunas — persis
   *  perilaku auto-create server, jadi mode demo tidak pernah kehilangan
   *  fungsi pembayaran. */
  const markPaidLocal = (roomId: string, stateInv?: Invoice) => {
    const room = rooms.find((r) => r.id === roomId);
    if (!room) {
      toast.info(`Kamar ${roomId} tidak ada di denah saat ini.`);
      return;
    }
    const roomLabel = roomNomor(room);
    const now = new Date();
    const todayLabel = dateToLabel(now);
    const periodKey = stateInv?.periodKey ?? currentPeriodKey();
    const cycleDay = cycleDayOfRoom(room);
    const inv: Invoice =
      stateInv ?? {
        id: `#INV-${periodKey.replace("-", "")}-${roomId}`,
        roomId,
        tenantName: room.tenant?.name ?? null,
        tenantPhone: room.tenant?.phone ?? null,
        roomType: room.type,
        // Label sadar-siklus masuk ("25 Des 2026 – 24 Jan 2027") — paritas
        // mapper server; tanggal 1 tetap kalender "1 Des – 31 Des 2026".
        periodLabel: cyclePeriodLabel(periodKey, cycleDay, room.contract?.duration),
        periodKey,
        dueDate: todayLabel,
        lines: [{ label: "Sewa Kamar", amount: room.price }],
        total: room.price,
        status: "lunas",
        paidAt: todayLabel,
        // Sortable "Kwitansi Terakhir" (paritas server — paidAt DESC)
        paidAtSort: dateSortFromLabel(todayLabel),
        createdAtISO: now.toISOString(),
      };
    const paidInvoice: Invoice = { ...inv, status: "lunas", paidAt: todayLabel, dayOffset: undefined };
    updateInvoices((prev) =>
      prev.some((i) => i.id === inv.id)
        ? prev.map((i) => (i.id === inv.id ? paidInvoice : i))
        : [paidInvoice, ...prev],
    );
    // ── DECOUPLED BILLING: majukan jatuh tempo tagihan satu siklus sewa ──
    // anchor = nextBillingDate eksplisit (jadwal siklus dipertahankan); kamar
    // lama tanpa penanda → max(contractEnd, hari ini) — lunas pertama
    // menyehatkan status. contractEnd TIDAK disentuh (masa komitmen).
    const explicitBilling = room.nextBillingDate ? parseDateLabel(room.nextBillingDate) : null;
    const billingAnchor =
      explicitBilling ??
      (() => {
        const end = contractEndOf(room).date;
        return end && end.getTime() > now.getTime() ? end : now;
      })();
    const newBilling = advanceOneCycle(billingAnchor, room.contract?.duration);
    const newBillingLabel = dateToLabel(
      explicitBilling && newBilling.getTime() < explicitBilling.getTime()
        ? explicitBilling
        : newBilling,
    );
    // Kartu kamar: status dasar "lunas" + penanda tagihan berikutnya. Kartu
    // Denah mengikuti derivasi dinamis dari nextBillingDate — siklus yang
    // baru dibayar otomatis hijau, alarm muncul lagi saat tempo berikutnya.
    updateRooms((prev) =>
      prev.map((r) =>
        r.id === roomId
          ? {
              ...r,
              status: "lunas" as const,
              nextBillingDate: newBillingLabel,
              invoice: r.invoice ? { ...r.invoice, dayOffset: undefined } : r.invoice,
            }
          : r,
      ),
    );
    // Tagihan berikutnya melewati akhir masa komitmen → tawarkan Perpanjang
    // Masa Kontrak (keputusan pemilik — kontrak tidak pernah berubah diam-diam).
    const contractEnd = contractEndOf(room).date;
    if (contractEnd && newBilling.getTime() > contractEnd.getTime()) {
      setBillingExtend({
        roomId,
        roomLabel,
        tenantName: room.tenant?.name ?? "Penyewa",
        newEndLabel: newBillingLabel,
        contractEndLabel: dateToLabel(contractEnd),
      });
    }
    // Pemasukan sewa tercatat ke Buku Kas (format identik dgn catatan server)
    const entry: CashEntry = {
      id: localCashId(),
      dateLabel: todayLabel,
      dateSort: dateSortFromLabel(todayLabel),
      type: "masuk",
      category: "Sewa Kamar",
      description: `Pembayaran sewa Kamar ${roomLabel} - ${paidInvoice.tenantName ?? "Penyewa"} (Sewa ${periodShortLabel(paidInvoice.periodKey)})`,
      amount: paidInvoice.total,
    };
    updateCashEntries((prev) => [entry, ...prev]);
    toast.success("Tagihan berhasil ditandai lunas!", {
      description: `Kamar ${roomLabel} · ${formatIDR(paidInvoice.total)} diterima ${todayLabel} · tagihan berikutnya ${newBillingLabel} · pemasukan dicatat ke Buku Kas${
        dbState === "offline" && !instantDemo && !isDemoSession
          ? " (lokal — database sedang offline)"
          : " (mode demo)"
      }.`,
    });
  };

  /** Terapkan hasil server: sinkronkan invoice/kamar/Buku Kas dari respons.
   *  Bila server menyelesaikan lewat fallback (id klien basi → tagihan aktif
   *  lain), sisa tagihan belum-lunas kamar yang sama dibersihkan agar denah
   *  tidak menampilkan menunggak palsu. */
  const applyServerPayment = (
    invoice: Invoice,
    room: Room,
    cashEntry: CashEntry | undefined,
    staleInvoiceId: string | undefined,
  ) => {
    updateInvoices((prev) => {
      const replaced = prev.some((i) => i.id === invoice.id)
        ? prev.map((i) => (i.id === invoice.id ? invoice : i))
        : [invoice, ...prev];
      if (staleInvoiceId && staleInvoiceId !== invoice.id) {
        return replaced.filter(
          (i) =>
            !(
              i.roomId === invoice.roomId &&
              i.id !== invoice.id &&
              i.status !== "lunas" &&
              i.status !== "verifikasi"
            ),
        );
      }
      return replaced;
    });
    updateRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
    if (cashEntry) updateCashEntries((prev) => [cashEntry, ...prev]);
  };

  /** Shared payment flip — server ditandai lunas lalu kamar+invoice diperbarui
   *  dari respons (nextBillingDate sudah dimajukan server satu siklus sewa).
   *  id basi / tanpa tagihan BUKAN kegagalan: server memakai tagihan aktif
   *  kamar atau auto-create invoice periode terkait (lunas). Bila tagihan
   *  berikutnya melewati akhir masa kontrak, tawarkan Perpanjang Masa Kontrak. */
  const afterServerPayment = (
    roomId: string,
    room: Room,
    contractExceeded: boolean | undefined,
  ) => {
    if (!contractExceeded || !room.nextBillingDate) return;
    const contractEnd = contractEndOf(room).date;
    if (!contractEnd) return;
    setBillingExtend({
      roomId,
      roomLabel: roomNomor(room),
      tenantName: room.tenant?.name ?? "Penyewa",
      newEndLabel: room.nextBillingDate,
      contractEndLabel: dateToLabel(contractEnd),
    });
  };

  const markRoomPaid = (roomId: string) => {
    const stateInvoice = invoices.find((i) => i.roomId === roomId && i.status !== "lunas");

    // MODE DEMO: manipulasi state lokal — instan, tanpa API. (Akun riil yang
    // database-nya offline TIDAK memanipulasi lokal — biarkan API gagal dengan
    // toast merah agar tidak ada perubahan yang hilang saat reload.)
    if (instantDemo || isDemoSession || isTrialMode) {
      markPaidLocal(roomId, stateInvoice);
      return;
    }

    api
      .markInvoicePaid(stateInvoice?.id ?? null, roomId, stateInvoice?.periodKey)
      .then(({ invoice, room, cashEntry, created, contractExceeded }) => {
        applyServerPayment(invoice, room, cashEntry, stateInvoice?.id);
        afterServerPayment(room.id, room, contractExceeded);
        toast.success(`Pembayaran Kamar ${roomNomor(room)} dicatat lunas`, {
          description: created
            ? `Tagihan periode terkait dibuat otomatis · ${formatIDR(invoice.total)} diterima ${invoice.paidAt ?? "hari ini"}${cashEntry ? " · pemasukan dicatat ke Buku Kas" : ""} · tersimpan ke cloud.`
            : `${room.tenant?.name ?? "Penyewa"} · ${formatIDR(invoice.total)} diterima ${invoice.paidAt ?? "hari ini"}${cashEntry ? " · pemasukan dicatat ke Buku Kas" : ""} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menandai lunas", { description: errMsg(err) }),
      );
  };

  const handleMarkPaid = (room: Room) => markRoomPaid(room.id);

  /** Tagihan table "Tandai Lunas / Konfirmasi" — server-first dgn fallback
   *  roomId, kamar & Buku Kas ikut disinkronkan; demo/offline murni lokal. */
  const handleInvoiceMarkPaid = (inv: Invoice) => {
    if (instantDemo || isDemoSession || isTrialMode) {
      markPaidLocal(inv.roomId, inv);
      return;
    }
    api
      .markInvoicePaid(inv.id, inv.roomId, inv.periodKey)
      .then(({ invoice, room, cashEntry, created, contractExceeded }) => {
        applyServerPayment(invoice, room, cashEntry, inv.id);
        afterServerPayment(inv.roomId, room, contractExceeded);
        toast.success(`Kamar ${inv.roomNomor ?? inv.roomId} ditandai lunas`, {
          description: created
            ? `${invoice.id} (dibuat otomatis) · ${formatIDR(invoice.total)} diterima ${invoice.paidAt ?? "hari ini"}${cashEntry ? " · pemasukan dicatat ke Buku Kas" : ""}.`
            : `${invoice.id} · ${formatIDR(invoice.total)} diterima ${invoice.paidAt ?? "hari ini"}${cashEntry ? " · pemasukan dicatat ke Buku Kas" : ""}.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menandai lunas", { description: errMsg(err) }),
      );
  };

  /** Konfirmasi "Perpanjang Masa Kontrak" (dialog setelah Tandai Lunas) —
   *  setujui akhir kontrak baru = jatuh tempo tagihan berikutnya. Demo murni
   *  state lokal; akun riil lewat PATCH /api/tenants (renewTenant) yang juga
   *  memajukan nextBillingDate (tidak pernah mundur) & mereset status lunas. */
  const confirmBillingExtend = () => {
    const prompt = billingExtend;
    setBillingExtend(null);
    if (!prompt) return;
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === prompt.roomId && r.contract
            ? { ...r, contract: { ...r.contract, endDate: prompt.newEndLabel } }
            : r,
        ),
      );
      toast.success(`Kontrak Kamar ${prompt.roomLabel} diperpanjang`, {
        description: `${prompt.tenantName} · masa kontrak kini berakhir ${prompt.newEndLabel} — sejajar dengan siklus tagihan (mode demo).`,
      });
      return;
    }
    api
      .renewTenant(prompt.roomId, prompt.newEndLabel)
      .then(({ room: updated }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        toast.success(`Kontrak Kamar ${prompt.roomLabel} diperpanjang`, {
          description: `${prompt.tenantName} · masa kontrak kini berakhir ${prompt.newEndLabel} — sejajar dengan siklus tagihan.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal memperpanjang kontrak", { description: errMsg(err) }),
      );
  };

  /** Generator tagihan bulanan — pindai kamar terisi, terbitkan draft baru */
  const handleGenerateInvoices = async (periodKey: string) => {
    try {
      const res = await api.generateInvoices(periodKey, activePropertyId);
      if (res.created.length > 0) {
        updateInvoices((prev) => [...res.created, ...prev]);
        await refreshDashboard(); // sinkronkan pill status kamar dari server
        toast.success(
          `${res.created.length} tagihan dibuat untuk ${periodKey.replace("-", " ")}`,
          {
            description: `${res.scanned} kamar terisi dipindai · ${res.skipped} sudah ditagih sebelumnya (anti-duplikat) · tersimpan ke cloud.`,
          },
        );
      } else {
        toast.info(`Semua tagihan sudah terbit`, {
          description: `${res.scanned} kamar terisi dipindai — tidak ada tagihan baru untuk periode ini.`,
        });
      }
    } catch (err: unknown) {
      toast.error("Generator tagihan gagal", { description: errMsg(err) });
    }
  };

  /** "Simpan & Siap Ditagih" — perbarui rincian add-on invoice */
  const handleUpdateInvoiceLines = (inv: Invoice, lines: InvoiceLine[]) => {
    api
      .updateInvoiceLines(inv.id, lines)
      .then(({ invoice }) => {
        updateInvoices((prev) => prev.map((i) => (i.id === invoice.id ? invoice : i)));
        toast.success(`Rincian ${invoice.id} disimpan — siap ditagih`, {
          description: `Kamar ${invoice.roomNomor ?? invoice.roomId} · total ${formatIDR(invoice.total)} (${invoice.lines.length} baris biaya).`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan rincian tagihan", { description: errMsg(err) }),
      );
  };

  /** EDIT KWITANSI tersimpan (modal pratinjau & halaman Tagihan) — perbarui
   *  state invoice DAN entri Buku Kas pasangannya (bila server menyinkronkan)
   *  agar kwitansi, tabel tagihan & Buku Kas 100% sama tanpa reload. */
  const handleKwitansiUpdated = (inv: Invoice, cash?: CashEntry) => {
    updateInvoices((prev) => prev.map((i) => (i.id === inv.id ? inv : i)));
    if (cash) {
      updateCashEntries((prev) => prev.map((e) => (e.id === cash.id ? cash : e)));
    }
  };

  /** Konteks pesan WA: nama properti + rekening cloud + link portal penyewa.
   *  qrisAvailable = QRIS statis terunggah → pesan menyebut opsi QRIS. */
  const waBillingContext = (inv: Invoice): WaBillingContext => {
    const origin = typeof window === "undefined" ? undefined : window.location.origin;
    const token = rooms.find((r) => r.id === inv.roomId)?.tenant?.portalToken;
    return {
      propertyName: property,
      bank: {
        bank: settings.rekening.bank,
        number: settings.rekening.noRek,
        holder: settings.rekening.atasNama,
      },
      portalUrl: token ? portalLink(token, origin) : `${origin ?? "https://unitku.id"}/portal`,
      qrisAvailable: !!settings.rekening.qrisImageUrl,
    };
  };

  /** Buka WhatsApp dgn pesan terkode — shared utk tagihan & kwitansi lunas.
   *  Navigasi via anchor sinkron (lihat open-external.ts) — tidak kena
   *  pop-up blocker Chrome/Edge, jadi toast sukses langsung dipicu. */
  const openWaFor = (inv: Invoice, message: string, label: string) => {
    const digits = (inv.tenantPhone ?? "").replace(/[^0-9]/g, "");
    if (!digits) {
      toast.error("Nomor WhatsApp penyewa belum tersedia", {
        description: `Kamar ${inv.roomNomor ?? inv.roomId} — lengkapi No. WhatsApp penghuni terlebih dahulu.`,
      });
      return;
    }
    const waUrl = `${waLink(digits)}?text=${encodeURIComponent(message)}`;
    openExternal(waUrl);
    toast.success(`${label} — Kamar ${inv.roomNomor ?? inv.roomId}`, {
      description: `${inv.tenantName ?? "Penyewa"} · ${formatIDR(inv.total)} → draf WhatsApp terbuka.`,
    });
  };

  /** Tombol hijau "Tagih via WhatsApp" — wa.me dgn template tagihan rapi */
  const handleTagihWa = (inv: Invoice) => {
    openWaFor(inv, buildBillingWaMessage(inv, waBillingContext(inv)), "Draf tagihan dibuka");
  };

  /** "Kirim Kwitansi Lunas via WA" — konfirmasi pembayaran diterima */
  const handleReceiptWa = (inv: Invoice) => {
    openWaFor(inv, buildReceiptWaMessage(inv, waBillingContext(inv)), "Kwitansi lunas dibuka");
  };

  const handleInvoiceCancel = (inv: Invoice) => {
    updateInvoices((prev) => prev.filter((i) => i.id !== inv.id));
    toast.warning(`Tagihan ${inv.id} dibatalkan`, {
      description: `Kamar ${inv.roomNomor ?? inv.roomId} · ${formatIDR(inv.total)} dihapus dari daftar.`,
    });
    api.cancelInvoice(inv.id).catch((err: unknown) => {
      toast.error("Gagal membatalkan tagihan di database", { description: errMsg(err) });
      void refreshDashboard();
    });
  };

  /** Isi placeholder Template WhatsApp: {nama} {kos} {kamar} {nominal} {tempo} {rekening} */
  const fillWaTemplate = (tpl: string, v: Record<string, string>) =>
    tpl
      .replaceAll("{nama}", v.nama)
      .replaceAll("{kos}", v.kos)
      .replaceAll("{kamar}", v.kamar)
      .replaceAll("{nominal}", v.nominal)
      .replaceAll("{tempo}", v.tempo)
      .replaceAll("{rekening}", v.rekening ?? "");

  /** Blok instruksi transfer utk pesan tagihan WA (spec Task 99) — dari
   *  rekening aktif (database properti pada akun riil, dummy state di demo —
   *  keduanya mengalir lewat settings.rekening). Null bila belum lengkap. */
  const rekeningWaBlock = (): string | null => {
    const bank = settings.rekening.bank.trim();
    const noRek = settings.rekening.noRek.trim();
    const atasNama = settings.rekening.atasNama.trim();
    if (!bank || !noRek || !atasNama) return null;
    return `Pembayaran dapat ditransfer melalui:\n🏦 ${bank}: ${noRek} (a.n. ${atasNama})`;
  };

  /** "Kirim Tagihan WA" (panel tagihan RoomDrawer) — BUKA WhatsApp asli:
   *  nomor dibersihkan → wa.me/<digits>?text=<encodeURIComponent(pesan)>;
   *  pesan dari Template WhatsApp (Pengaturan) sesuai status tagihan + blok
   *  rekening pemilik selalu tersisip (template lama tanpa {rekening} pun
   *  tetap mendapatkannya — disisipkan sebelum paragraf penutup).
   *  Dibuka via anchor sinkron (open-external.ts) — imun pop-up blocker. */
  const handleSendInvoice = (room: Room) => {
    const phone = room.tenant?.phone ?? "";
    const digits = phone.replace(/[^0-9]/g, "");
    const amount = room.invoice?.amount ?? 0;
    if (!digits) {
      toast.error("Nomor WhatsApp penyewa belum tersedia", {
        description: `Kamar ${roomNomor(room)} — lengkapi No. WhatsApp penghuni terlebih dahulu.`,
      });
      return;
    }
    const isReceipt = room.status === "lunas";
    const tpl = isReceipt ? settings.templates.lunas : settings.templates.hariH;
    // Kwitansi lunas tidak menyertakan instruksi transfer; tagihan menyertakan.
    const block = isReceipt ? "" : (rekeningWaBlock() ?? "");
    let body = fillWaTemplate(tpl, {
      nama: room.tenant?.name ?? "Penyewa",
      kos: settings.propertyProfile.nama,
      kamar: roomNomor(room),
      nominal: formatIDR(amount),
      tempo: (room.invoice?.dueLabel ?? "").replace("Tempo: ", ""),
      rekening: block,
    })
      .replace(/\n{3,}/g, "\n\n") // placeholder kosong tak menyisakan baris kosong beruntun
      .trim();
    // Kompatibilitas template lama/kustom tanpa {rekening}: sisipkan blok
    // sebelum paragraf penutup agar urutan pesan selaras spec (sapaan →
    // rincian → rekening → konfirmasi).
    if (block && !body.includes("Pembayaran dapat ditransfer")) {
      const parts = body.split("\n\n");
      if (parts.length >= 2) parts.splice(parts.length - 1, 0, block);
      else parts.push(block);
      body = parts.join("\n\n");
    }
    const message = [body, BRAND_WA_FOOTER].join("\n\n");
    const waUrl = `${waLink(digits)}?text=${encodeURIComponent(message)}`;
    openExternal(waUrl);
    toast.success(`Draf WhatsApp dibuka — Kamar ${roomNomor(room)}`, {
      description: `${room.tenant?.name ?? "Penyewa"} · ${formatIDR(amount)} → ${phone}`,
    });
  };

  // ── Check-in Penghuni Baru ─────────────────────────────────────────────────

  const openCheckin = (roomId?: string) => {
    if (vacantRooms.length === 0) {
      toast.info("Semua kamar sedang terisi.", {
        description: "Proses check-out terlebih dahulu untuk mengosongkan kamar.",
      });
      return;
    }
    setCheckinPreselect(roomId ?? vacantRooms[0].id);
    setSelectedRoomId(null);
    setCheckinOpen(true);
  };

  const handleCheckinSubmit = (p: CheckinPayload) => {
    const moveInLabel = formatDateLabel(p.tanggalMasuk);
    const isHarian = p.siklus === "Harian";
    const nights = isHarian ? diffNights(p.tanggalMasuk, p.tanggalCheckout ?? "") : 0;

    // MODE DEMO: check-in murni di state lokal — replika persis logika server
    // (penghuni + token portal, kontrak & deposit terkunci, invoice pertama
    // berstatus lunas) tanpa menyentuh database, karena sesi demo tidak punya
    // properti terdaftar; POST /api/tenants hanya memicu toast merah 401/403.
    if (instantDemo || isDemoSession || isTrialMode) {
      const room = rooms.find((r) => r.id === p.roomId);
      if (!room) {
        toast.info(`Kamar ${p.roomId} tidak ada di denah saat ini.`);
        return;
      }
      const roomLabel = roomNomor(room);
      if (isHarian && (!p.tanggalCheckout || nights < 1 || !p.totalTagihan)) {
        toast.error("Rentang menginap belum valid", {
          description: "Tanggal check-out harus minimal 1 malam setelah check-in.",
        });
        return;
      }
      const [yy, mm, dd] = p.tanggalMasuk.split("-").map(Number);
      const moveIn = new Date(yy, (mm ?? 1) - 1, dd ?? 1);
      const checkOutLabel = isHarian ? formatDateLabel(p.tanggalCheckout!) : "";
      const contractEnd = isHarian
        ? parseIsoDate(p.tanggalCheckout ?? "") ?? moveIn
        : advanceOneCycle(moveIn, p.siklus);
      // Jatuh tempo tagihan berikutnya — TERPISAH dari kontrak (default sesuai
      // siklus: Mingguan +7 hari, Bulanan +1 bln, Per 3 Bulan +3, Tahunan +12;
      // Harian = tanggal check-out — menginap dibayar di muka).
      const nextBilling = isHarian
        ? parseIsoDate(p.tanggalCheckout ?? "") ?? moveIn
        : advanceOneCycle(moveIn, p.siklus);
      const nextBillingLabel = dateToLabel(nextBilling);
      const monthName = MONTH_NAMES[moveIn.getMonth()];
      const lastDay = new Date(moveIn.getFullYear(), moveIn.getMonth() + 1, 0).getDate();
      const periodKey = `${moveIn.getFullYear()}-${String(moveIn.getMonth() + 1).padStart(2, "0")}`;
      const phoneDisplay = `+62 ${formatPhone(p.phone.replace(/\D/g, ""))}`;
      // ── Sewa MULTI-BULAN (cermin server): total = tarif × jumlah bulan + add-on
      const siklusMonths = monthsPerCycle(p.siklus);
      const sewaTotalDemo = Math.round(p.hargaSewa) * siklusMonths;
      const addonTotalDemo = p.addons.reduce((a, x) => a + (DEMO_ADDON_PRICE[x] ?? 0), 0);
      const invoiceTotal = isHarian
        ? Math.round(p.totalTagihan ?? 0)
        : sewaTotalDemo + addonTotalDemo;

      const updatedRoom: Room = {
        ...room,
        status: "lunas",
        price: Math.round(isHarian ? p.hargaSewa : p.totalPerBulan),
        nextBillingDate: nextBillingLabel,
        tenant: {
          name: p.nama,
          phone: phoneDisplay,
          moveInDate: moveInLabel,
          emergencyContact: {
            name: p.emergencyName.trim() || "—",
            phone: p.emergencyPhone.trim() || "—",
          },
          portalToken: newPortalToken(p.roomId),
          // Foto KTP ikut tersimpan di sesi demo (replika perilaku server)
          ...(p.ktpImage ? { ktpImage: p.ktpImage } : {}),
        },
        invoice: {
          amount: invoiceTotal,
          periodLabel: isHarian
            ? `Check-in ${moveInLabel} – ${checkOutLabel}`
            : `Sewa ${monthName} ${moveIn.getFullYear()}`,
          dueLabel: `Tempo: ${moveInLabel.replace(/\s\d{4}$/, "")}`,
        },
        contract: {
          duration: p.siklus,
          startDate: moveInLabel,
          endDate: isHarian ? checkOutLabel : dateToLabel(contractEnd),
          deposit: p.deposit,
          depositHeld: true,
          depositStatus: "ditahan",
        },
      };
      const invoice: Invoice = {
        id: `#INV-${periodKey.replace("-", "")}-${p.roomId}`,
        roomId: p.roomId,
        tenantName: p.nama,
        tenantPhone: phoneDisplay,
        roomType: room.type,
        periodLabel: isHarian
          ? `${moveInLabel} – ${checkOutLabel} (${nights} Malam)`
          : siklusMonths > 1
            ? // Rentang siklus penuh (cermin server rangePeriodLabel)
              rangePeriodLabel(moveIn, siklusMonths)
            : `1 ${monthName} – ${lastDay} ${monthName} ${moveIn.getFullYear()}`,
        periodKey,
        dueDate: moveInLabel,
        lines: isHarian
          ? [{ label: "Sewa Harian", amount: Math.round(p.hargaSewa) }]
          : [
              { label: sewaLineLabel(siklusMonths), amount: sewaTotalDemo },
              ...p.addons.map((a) => ({ label: a, amount: DEMO_ADDON_PRICE[a] ?? 0 })),
            ],
        total: invoiceTotal,
        status: "lunas",
        // Pembayaran pertama = saat check-in (tanggal masuk), BUKAN hari ini —
        // label paidAt yang jujur menjaga arsip & kwitansi WA akurat. Status
        // kamar dinamis (room-status.ts) murni tanggal: kontrak yang lewat
        // tetap tampil "Menunggak" apa pun pembayaran — sampai kontrak
        // diperpanjang (Perpanjang Sewa) atau penghuni check-out.
        paidAt: moveInLabel,
        paidAtSort: dateSortFromLabel(moveInLabel),
        createdAtISO: new Date().toISOString(),
        ...(isHarian
          ? { checkIn: moveInLabel, checkOut: checkOutLabel, nights }
          : {}),
      };
      updateRooms((prev) => prev.map((r) => (r.id === p.roomId ? updatedRoom : r)));
      updateInvoices((prev) =>
        prev.some((i) => i.id === invoice.id)
          ? prev.map((i) => (i.id === invoice.id ? invoice : i))
          : [invoice, ...prev],
      );
      // Pembayaran pertama = pemasukan → Buku Kas lokal (cermin perilaku
      // server). Tanggal = tanggal check-in — jujur utk data mundur.
      const checkinEntry: CashEntry = {
        id: localCashId(),
        dateLabel: moveInLabel,
        dateSort: dateSortFromLabel(moveInLabel),
        type: "masuk",
        category: "Sewa Kamar",
        description: `Pembayaran sewa Kamar ${roomLabel} - ${p.nama}${
          isHarian
            ? ` · ${nights} malam`
            : ` (Sewa ${periodSpanShortLabel(periodKey, siklusMonths)})`
        }`,
        amount: invoiceTotal,
      };
      updateCashEntries((prev) => [checkinEntry, ...prev]);
      const addons = p.addons.length > 0 ? ` · Add-on: ${p.addons.join(", ")}` : "";
      const tarifLabel = isHarian
        ? ""
        : p.siklus === "Mingguan"
          ? "/minggu"
          : "/bln";
      toast.success(`${p.nama} check-in ke ${isHarian ? "Unit" : "Kamar"} ${p.roomId}`, {
        description: isHarian
          ? `${formatIDR(invoiceTotal)} · ${nights} malam (${formatIDR(p.hargaSewa)}/hari) · check-out ${checkOutLabel} · pemasukan tercatat di Buku Kas · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`
          : `${formatIDR(p.totalPerBulan)}${tarifLabel} · deposit ${formatIDR(p.deposit)} ditahan · kontrak hingga ${dateToLabel(contractEnd)} · tagihan berikutnya ${nextBillingLabel} · pemasukan tercatat di Buku Kas · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
      });
      return;
    }

    api
      .checkinTenant({
        roomId: p.roomId,
        name: p.nama,
        phone: p.phone,
        emergencyName: p.emergencyName,
        emergencyPhone: p.emergencyPhone,
        tanggalMasuk: p.tanggalMasuk,
        siklus: p.siklus,
        hargaSewa: p.hargaSewa,
        deposit: p.deposit,
        addons: p.addons,
        // Foto KTP (dataURL terkompresi) — persist ke tenants.ktpImage
        ...(p.ktpImage ? { ktpImage: p.ktpImage } : {}),
        totalPerBulan: p.totalPerBulan,
        ...(isHarian
          ? {
              tanggalCheckout: p.tanggalCheckout ?? "",
              durasiHari: nights,
              totalTagihan: p.totalTagihan ?? 0,
            }
          : {}),
      })
      .then(({ room, invoice, cashEntry }) => {
        updateRooms((prev) => prev.map((r) => (r.id === room.id ? room : r)));
        updateInvoices((prev) => [invoice, ...prev]);
        // Pemasukan pertama tercatat server → gabung ke Buku Kas tanpa reload
        if (cashEntry) updateCashEntries((prev) => [cashEntry, ...prev]);
        const addons = p.addons.length > 0 ? ` · Add-on: ${p.addons.join(", ")}` : "";
        const kasNote = cashEntry ? ` · pemasukan ${formatIDR(cashEntry.amount)} tercatat di Buku Kas` : "";
        toast.success(`${p.nama} check-in ke ${isHarian ? "Unit" : "Kamar"} ${p.roomId}`, {
          description: isHarian
            ? `${formatIDR(p.totalTagihan ?? 0)} · ${nights} malam (${formatIDR(p.hargaSewa)}/hari) · check-out ${p.tanggalCheckout ? formatDateLabel(p.tanggalCheckout) : "—"}${kasNote} · tersimpan ke cloud.`
            : `${formatIDR(p.totalPerBulan)}/bln · deposit ${formatIDR(p.deposit)} ditahan · kontrak hingga ${
                room.contract?.endDate ?? moveInLabel
              }${addons}${kasNote} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Check-in gagal diproses", { description: errMsg(err) }),
      );
  };

  // ── Data Penghuni: perpanjang & check-out ──────────────────────────────────

  /** Edit Data Penghuni — simpan profil penyewa (termasuk kolom kustom JSONB,
   *  nominal & status deposit, dan foto KTP). Respons PATCH berisi room
   *  terbaru (tenant ter-mapping) → UI ter-update langsung tanpa reload. */
  const handleEditTenant = (room: Room, payload: TenantProfilePayload) => {
    // MODE DEMO: profil cukup di state lokal — dataset simulasi tidak ada di DB.
    if (instantDemo || isDemoSession || isTrialMode) {
      // Pisahkan tujuan data: profil + foto KTP → tenant; deposit/status →
      // contract (replika pemisahan tabel di server: rooms vs tenants).
      const { deposit, depositStatus, ktpImage, ...profile } = payload;
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === room.id && r.tenant
            ? {
                ...r,
                tenant: { ...r.tenant, ...profile, ...(ktpImage ? { ktpImage } : {}) },
                contract: r.contract
                  ? {
                      ...r.contract,
                      ...(deposit !== undefined ? { deposit } : {}),
                      ...(depositStatus !== undefined ? { depositStatus } : {}),
                    }
                  : r.contract,
              }
            : r,
        ),
      );
      toast.success(`Data penghuni ${payload.name} diperbarui`, {
        description: `Kamar ${roomNomor(room)} · profil, deposit & foto KTP tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
      });
      return;
    }
    api
      .updateTenantProfile(room.id, payload)
      .then(({ room: updated }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        toast.success(`Data penghuni ${updated.tenant?.name ?? payload.name} diperbarui`, {
          description: `Kamar ${roomNomor(room)} · profil, deposit & foto KTP tersimpan ke database.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal memperbarui data penghuni", { description: errMsg(err) }),
      );
  };

  /** Unggah/ganti foto KTP oleh owner — kartu "Dokumen Identitas (KTP)" di
   *  Detail Penghuni. Demo → state lokal; akun riil → PATCH /api/tenants
   *  (ktpImage saja) → updateRooms dari respons; penyewa langsung melihat
   *  fotonya di Portal Penyewa (GET /api/portal membawa ktpImage). */
  const handleUploadTenantKtp = (room: Room, ktpImage: string) => {
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === room.id && r.tenant
            ? { ...r, tenant: { ...r.tenant, ktpImage } }
            : r,
        ),
      );
      toast.success("Foto KTP tersimpan", {
        description: `Kamar ${roomNomor(room)} · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar tersimpan permanen di cloud.`,
      });
      return;
    }
    api
      .updateTenantKtp(room.id, ktpImage)
      .then(({ room: updated }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        toast.success("Foto KTP tersimpan", {
          description: `Kamar ${roomNomor(room)} · dokumen identitas ${updated.tenant?.name ?? "penyewa"} tersimpan ke database & tampil di Portal Penyewa.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan foto KTP", { description: errMsg(err) }),
      );
  };

  /** Hapus foto KTP oleh owner — tombol "Hapus" (kartu "Dokumen Identitas
   *  (KTP)", konfirmasi window.confirm ada di kartu). Demo → state lokal;
   *  akun riil → PATCH /api/tenants dgn ktpImage "" (server → null) →
   *  updateRooms dari respons — kartu langsung kembali ke keadaan kosong &
   *  foto hilang dari Portal Penyewa tanpa reload. */
  const handleDeleteTenantKtp = (room: Room) => {
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === room.id && r.tenant
            ? { ...r, tenant: { ...r.tenant, ktpImage: undefined } }
            : r,
        ),
      );
      toast.success("Foto KTP dihapus", {
        description: `Kamar ${roomNomor(room)} · dihapus di sesi demo — dapatkan Lisensi Seumur Hidup untuk pengelolaan dokumen permanen di cloud.`,
      });
      return;
    }
    api
      .updateTenantKtp(room.id, "") // "" = hapus foto → tenants.ktpImage null
      .then(({ room: updated }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        toast.success("Foto KTP dihapus", {
          description: `Kamar ${roomNomor(room)} · dokumen identitas ${updated.tenant?.name ?? "penyewa"} dihapus dari database & Portal Penyewa.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menghapus foto KTP", { description: errMsg(err) }),
      );
  };

  /** durationLabel: "+6 bulan" / "+15 hari" (durasi kustom atur bebas) /
   *  "hingga {tgl}" (tanggal akhir manual) — hanya utk teks toast. */
  const handleRenew = (room: Room, newEndDate: string, durationLabel: string) => {
    // Perpanjangan = pembayaran periode baru → invoice LUNAS per siklus periode
    // (kwitansi siap di Tagihan & Invoice, paidAt = hari aksi) + pemasukan per
    // invoice di Buku Kas — cermin PATCH /api/tenants dgn recordIncome (server).
    // Nominal = jumlah siklus sewa dari anchor tempo lama menuju akhir kontrak
    // baru × harga sewa.
    const renewEnd = parseDateLabel(newEndDate);
    const renewAnchor = room.nextBillingDate
      ? parseDateLabel(room.nextBillingDate)
      : contractEndOf(room).date;
    const renewCycleDues: Date[] = [];
    if (!renewAnchor || renewAnchor.getTime() >= renewEnd.getTime()) {
      renewCycleDues.push(renewAnchor ?? renewEnd); // niat bayar eksplisit — minimal satu siklus
    } else {
      let cursor = new Date(renewAnchor);
      let guard = 0;
      while (cursor.getTime() < renewEnd.getTime() && guard < 120) {
        renewCycleDues.push(new Date(cursor.getTime()));
        cursor = advanceOneCycle(cursor, room.contract?.duration);
        guard += 1;
      }
      if (renewCycleDues.length === 0) renewCycleDues.push(new Date(renewAnchor.getTime()));
    }
    const renewCycles = Math.max(1, renewCycleDues.length);
    const renewAmount = Math.max(0, Math.round(room.price)) * renewCycles;
    // Siklus pendek (Mingguan/Harian) — cermin server: satu entri agregat
    // legacy (KM-AUTO-RENEW-…) tanpa invoice per periode bulanan.
    const renewShortCycle =
      room.contract?.duration === "Mingguan" || room.contract?.duration === "Harian";

    // MODE DEMO: perpanjangan kontrak cukup di state lokal — dataset simulasi
    // tidak ada di database; PATCH /api/tenants hanya memicu toast merah.
    // Perpanjangan = pembayaran periode baru → nextBillingDate ikut dimajukan
    // (tidak pernah mundur) + invoice lunas per periode siklus + pemasukan per
    // invoice di Buku Kas — persis cermin perilaku PATCH /api/tenants server.
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) => {
          if (r.id !== room.id || !r.contract) return r;
          const alarmFromExpired =
            (r.status === "menunggak" || r.status === "jatuhTempo") &&
            isContractPastEnd(r, new Date());
          const currentBilling = r.nextBillingDate ? parseDateLabel(r.nextBillingDate) : null;
          return {
            ...r,
            status:
              (renewAmount > 0 && !renewShortCycle) || alarmFromExpired ? "lunas" : r.status,
            contract: { ...r.contract, endDate: newEndDate },
            nextBillingDate:
              !currentBilling || renewEnd.getTime() > currentBilling.getTime()
                ? newEndDate
                : r.nextBillingDate,
          };
        }),
      );
      // Pembayaran periode baru → kwitansi + pemasukan (cermin server)
      if (renewAmount > 0) {
        const todayLabel = dateToLabel(new Date());
        if (renewShortCycle) {
          // Fallback agregat legacy — cermin recordLegacyRenewEntry server
          const cycleLabels = renewCycleDues.map((due) => periodShortLabel(periodKeyOf(due)));
          const periodSpan =
            cycleLabels.length === 0
              ? null
              : cycleLabels.length === 1
                ? cycleLabels[0]
                : `${cycleLabels[0]} – ${cycleLabels[cycleLabels.length - 1]}`;
          updateCashEntries((prev) => [
            {
              // Cermin renewalCashId server — id deterministik per kamar+akhir
              // kontrak agar dedup & atribusi perilakunya identik
              id: `KM-AUTO-RENEW-${room.id}-${String(renewEnd.getFullYear())}${String(renewEnd.getMonth() + 1).padStart(2, "0")}${String(renewEnd.getDate()).padStart(2, "0")}`,
              dateLabel: todayLabel,
              dateSort: dateSortFromLabel(todayLabel),
              type: "masuk",
              category: "Sewa Kamar",
              description: `Perpanjangan sewa Kamar ${roomNomor(room)} - ${
                room.tenant?.name ?? "Penyewa"
              }${periodSpan ? ` (Periode ${periodSpan})` : ""}${
                renewCycles > 1 ? ` · ${renewCycles} siklus` : ""
              }`,
              amount: renewAmount,
            },
            ...prev,
          ]);
        } else {
          // ── KWITANSI KONSOLIDASI MULTI-BULAN (cermin server PATCH
          // /api/tenants): semua siklus yang dibayar direkam sebagai SATU
          // invoice lunas — total = tarif × jumlah bulan, rincian "Sewa
          // Kamar (N Bulan)", satu entri kas dengan nominal penuh.
          const price = Math.max(0, Math.round(room.price));
          const nomor = roomNomor(room);
          const monthsPer = monthsPerCycle(room.contract?.duration);
          const seen = new Set<string>();
          const coveredKeys: string[] = [];
          for (const due of renewCycleDues) {
            const pk = periodKeyOf(due);
            if (!seen.has(pk)) {
              seen.add(pk);
              coveredKeys.push(pk);
            }
          }
          // Periode yang sudah lunas/verifikasi tidak boleh diganti (anti-dobel)
          const snapshotInvoices = getDashboardSnapshot().invoices;
          const billableKeys = coveredKeys.filter((pk) => {
            const existing = snapshotInvoices.find(
              (i) => i.roomId === room.id && i.periodKey === pk,
            );
            return (
              !existing ||
              (existing.status !== "lunas" && existing.status !== "verifikasi")
            );
          });
          if (billableKeys.length > 0) {
            const totalMonths = Math.max(1, renewCycles * monthsPer);
            const firstDue = renewCycleDues.find(
              (d) => periodKeyOf(d) === billableKeys[0],
            ) ?? renewCycleDues[0];
            const sewaTotal = price * totalMonths;
            const consolidated: Invoice = {
              id: `#INV-${billableKeys[0].replace("-", "")}-${room.id}`,
              roomId: room.id,
              roomNomor: nomor,
              tenantName: room.tenant?.name ?? null,
              tenantPhone: room.tenant?.phone ?? null,
              roomType: room.type,
              // Rentang siklus pertama s.d. terakhir — sinkron "Tagihan
              // Berikutnya − 1 hari" (paritas mapper server)
              periodLabel: rangePeriodLabel(firstDue, totalMonths),
              periodKey: billableKeys[0],
              dueDate: dateToLabel(firstDue),
              lines: [{ label: sewaLineLabel(totalMonths), amount: sewaTotal }],
              total: sewaTotal,
              status: "lunas",
              paidAt: todayLabel,
              // Sortable "Kwitansi Terakhir" (paritas server — paidAt DESC)
              paidAtSort: dateSortFromLabel(todayLabel),
              createdAtISO: new Date().toISOString(),
            };
            const consolidatedCashId = `KM-AUTO-${consolidated.id.replace(/[^A-Za-z0-9-]/g, "")}`;
            updateInvoices((prev) => [
              consolidated,
              // Draft tagihan periode tercakup yang belum lunas dihapus —
              // kwitansi konsolidasi menggantikannya (anti dobel tagihan).
              ...prev.filter(
                (i) =>
                  i.id !== consolidated.id &&
                  !(
                    i.roomId === room.id &&
                    billableKeys.includes(i.periodKey) &&
                    i.status !== "lunas" &&
                    i.status !== "verifikasi"
                  ),
              ),
            ]);
            // Kwitansi Lunas konsolidasi langsung tampil — cetak / kirim WA
            setRenewReceipt(consolidated);
            // Pemasukan SEKALI (satu pembayaran) — id = autoCashId(invoice.id)
            updateCashEntries((prev) => [
              {
                id: consolidatedCashId,
                dateLabel: todayLabel,
                dateSort: dateSortFromLabel(todayLabel),
                type: "masuk" as const,
                category: "Sewa Kamar",
                description: `Perpanjangan sewa Kamar ${nomor} - ${
                  room.tenant?.name ?? "Penyewa"
                } (Periode ${periodSpanShortLabel(billableKeys[0], totalMonths)})`,
                amount: consolidated.total,
              },
              ...prev.filter((e) => e.id !== consolidatedCashId),
            ]);
          }
        }
      }
      toast.success(`Kontrak Kamar ${roomNomor(room)} diperpanjang ${durationLabel}`, {
        description: `${room.tenant?.name} · kontrak berakhir ${newEndDate}${
          renewAmount > 0
            ? ` · pemasukan ${formatIDR(renewAmount)} tercatat di Buku Kas${
                renewShortCycle ? "" : " · kwitansi Lunas terbuka — siap dicetak / dikirim via WA"
              }`
            : ""
        } · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
      });
      return;
    }
    api
      .renewTenant(room.id, newEndDate, { recordIncome: true })
      .then(({ room: updated, cashEntry, cashEntries, invoices }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        // Invoice lunas hasil perpanjangan (konsolidasi multi-bulan atau per
        // siklus) → kwitansi langsung tampil di Tagihan & Invoice tanpa reload.
        if (invoices && invoices.length > 0) {
          // Kwitansi KONSOLIDASI multi-bulan ("Sewa Kamar (3 Bulan)") menggantikan
          // seluruh draft bulan tercakupnya — buang draft belum-lunas kamar ini
          // pada bulan-bulan rentangnya agar tidak jadi tagihan hantu di layar.
          const consolidated = invoices[0];
          const nBulan = multiMonthOfLabel(consolidated.lines[0]?.label ?? "");
          const coveredKeys: string[] = [];
          if (nBulan > 1) {
            for (let k = 0; k < nBulan; k++) {
              coveredKeys.push(shiftMonthKey(consolidated.periodKey, k));
            }
          }
          updateInvoices((prev) => [
            ...invoices,
            ...prev.filter(
              (i) =>
                !invoices.some(
                  (n) => n.id === i.id || (i.roomId === updated.id && n.periodKey === i.periodKey),
                ) &&
                !(
                  i.roomId === updated.id &&
                  coveredKeys.includes(i.periodKey) &&
                  i.status !== "lunas" &&
                  i.status !== "verifikasi"
                ),
            ),
          ]);
          // Modal pratinjau kwitansi Lunas langsung terbuka — pemilik mencetak
          // atau mengirim via WA seketika, tanpa berpindah ke Tagihan & Invoice.
          setRenewReceipt(invoices[0]);
        }
        // Pemasukan periode baru tercatat server → gabung tanpa reload. Bila
        // pencatatan gagal saat itu, self-heal GET /api/cash mem-backfill.
        if (cashEntries && cashEntries.length > 0) {
          updateCashEntries((prev) => [...cashEntries, ...prev]);
        } else if (cashEntry) {
          updateCashEntries((prev) => [cashEntry, ...prev]);
        }
        const paidEntry = cashEntries && cashEntries.length > 0 ? cashEntries[0] : cashEntry;
        toast.success(`Kontrak Kamar ${roomNomor(room)} diperpanjang ${durationLabel}`, {
          description: `${room.tenant?.name} · kontrak berakhir ${newEndDate}${
            paidEntry
              ? ` · pemasukan ${formatIDR(paidEntry.amount)} tercatat di Buku Kas${
                  invoices && invoices.length > 0
                    ? " · kwitansi Lunas terbuka — siap dicetak / dikirim via WA"
                    : ""
                }`
              : ""
          }. Pengingat otomatis H-14 via WA.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal memperpanjang kontrak", { description: errMsg(err) }),
      );
  };

  const handleCheckout = (room: Room, payload: CheckoutPayload) => {
    if (!room.tenant) return;
    const dateLabel = formatDateLabel(payload.tanggal);
    const tenantName = room.tenant.name;

    // MODE DEMO: check-out murni di state lokal — kamar kembali kosong,
    // penghuni & kontrak dilepas persis perilaku server; refund deposit
    // (bila ada) masuk Buku Kas lokal. Tanpa database di sesi demo.
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === room.id
            ? { ...r, status: "kosong", tenant: undefined, invoice: undefined, contract: undefined }
            : r,
        ),
      );
      if (payload.refund > 0) {
        const entry: CashEntry = {
          id: localCashId(),
          dateLabel,
          dateSort: dateSortFromLabel(dateLabel),
          type: "keluar",
          category: "Refund Deposit",
          description: `Refund deposit — ${tenantName} (Kamar ${roomNomor(room)}) · ${payload.alasan}`,
          amount: payload.refund,
        };
        updateCashEntries((prev) => [entry, ...prev]);
      }
      toast.success(`Check-out Kamar ${roomNomor(room)} diproses`, {
        description:
          payload.refund > 0
            ? `${tenantName} keluar (${payload.alasan}) · refund ${formatIDR(payload.refund)} tercatat di Buku Kas · tersimpan di sesi demo.`
            : `${tenantName} keluar (${payload.alasan}) · tanpa refund deposit · tersimpan di sesi demo.`,
      });
      return;
    }

    api
      .checkoutTenant(room.id)
      .then(({ room: updated }) => {
        updateRooms((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));

        if (payload.refund > 0) {
          api
            .addCash({
              type: "keluar",
              category: "Refund Deposit",
              description: `Refund deposit — ${tenantName} (Kamar ${roomNomor(room)}) · ${payload.alasan}`,
              amount: payload.refund,
              dateLabel,
              // Isolasi multi-cabang — kas masuk buku cabang yang dikelola
              propertyId: activePropertyId,
            })
            .then(({ entry }) => updateCashEntries((prev) => [entry, ...prev]))
            .catch((err: unknown) =>
              toast.error("Refund gagal dicatat ke Buku Kas", { description: errMsg(err) }),
            );
        }

        toast.success(`Check-out Kamar ${roomNomor(room)} diproses`, {
          description:
            payload.refund > 0
              ? `${tenantName} keluar (${payload.alasan}) · refund ${formatIDR(payload.refund)} tercatat di Buku Kas.`
              : `${tenantName} keluar (${payload.alasan}) · tanpa refund deposit.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Check-out gagal diproses", { description: errMsg(err) }),
      );
  };

  // ── Buku Kas ───────────────────────────────────────────────────────────────

  /** Sinkronkan Data Sewa — self-heal manual Buku Kas (tombol di header),
   *  PERIODE-AWARE: menyembuhkan bulan-bulan DALAM RENTANG TAMPILAN aktif
   *  (mis. tampilan Nov 2026 → seluruh kamar aktif yang siklus Nov-nya
   *  terbayar langsung dibuatkan pemasukan Nov). Menyembuhkan kasus nyata
   *  "14-15 kamar check-in Okt, diperpanjang Nov, kas Nov tetap kosong walau
   *  sync ditekan" — sinkron lama hanya membuat SATU entri backfill per kamar
   *  seumur kamar. Idempoten via id deterministik KM-ROOMSYNC2-<roomId>-<tgl>
   *  — ditekan berulang pun tidak mendobel. Mengembalikan jumlah entri BARU,
   *  atau null bila gagal (toast error). */
  const handleSyncCashRooms = useCallback(
    async (range?: { fromISO: string | null; toISO: string | null }): Promise<number | null> => {
      // MODE DEMO: cermin pass kamar per-bulan di state lokal — dataset
      // simulasi tidak ada di database. Aturan identik dgn server: setiap
      // kamar terisi wajib punya bukti pemasukan utk setiap bulan siklusnya
      // yang terbayar (due < anchor nextBillingDate/contractEnd).
      if (instantDemo || isDemoSession || isTrialMode) {
        const { rooms: curRooms, cashEntries: curCash } = getDashboardSnapshot();
        const now = new Date();
        const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const fromSort = range?.fromISO ? Number(range.fromISO.replace(/-/g, "")) : null;
        const toSort = range?.toISO ? Number(range.toISO.replace(/-/g, "")) : null;
        const existingIds = new Set(curCash.map((e) => e.id));
        const created: CashEntry[] = [];
        for (const room of curRooms) {
          if (room.status === "kosong" || room.price <= 0) continue;
          const nomorLower = roomNomor(room).toLowerCase();
          const tenantLower = (room.tenant?.name ?? "").trim().toLowerCase();
          // Bulan yang sudah tercatat utk kamar ini — atribusi entri masuk
          const coveredMonths = new Set<string>();
          for (const e of curCash) {
            if (e.type !== "masuk") continue;
            const sortStr = String(e.dateSort).padStart(8, "0");
            const month = `${sortStr.slice(0, 4)}-${sortStr.slice(4, 6)}`;
            const desc = e.description.toLowerCase();
            let hit = false;
            const needle = `kamar ${nomorLower}`;
            let idx = desc.indexOf(needle);
            while (idx !== -1) {
              const after = desc[idx + needle.length] ?? "";
              if (!/[a-z0-9-]/.test(after)) {
                hit = true;
                break;
              }
              idx = desc.indexOf(needle, idx + 1);
            }
            if (!hit && tenantLower && e.amount === room.price && desc.includes(tenantLower)) {
              hit = true;
            }
            if (hit) {
              coveredMonths.add(month);
              // Atribusi PERIODE DESKRIPSI — entri menutup semua bulan siklus
              // yang disebut deskripsinya (tagihan dibayar telat & perpanjangan
              // multi-siklus), selaras dgn aturan server (cash-sync PASS 2).
              for (const covered of periodMonthsFromDescription(e.description)) {
                coveredMonths.add(covered);
              }
            }
          }
          // Siklus terbayar: due berjalan dari tanggal mulai s.d. satu langkah
          // sebelum anchor — due == anchor = siklus berjalan (belum dibayar).
          const startLabel =
            (room.tenant?.moveInDate && room.tenant.moveInDate !== "—" ? room.tenant.moveInDate : "") ||
            room.contract?.startDate ||
            "";
          const start = startLabel ? parseDateLabel(startLabel) : null;
          const anchor = room.nextBillingDate
            ? parseDateLabel(room.nextBillingDate)
            : contractEndOf(room).date;
          const dues: Date[] = [];
          if (start && anchor && anchor.getTime() > start.getTime()) {
            let cursor = new Date(start.getTime());
            let guard = 0;
            while (cursor.getTime() < anchor.getTime() && guard < 240) {
              if (cursor.getTime() <= todayMid.getTime()) dues.push(new Date(cursor.getTime()));
              cursor = advanceOneCycle(cursor, room.contract?.duration);
              guard += 1;
            }
          } else if (start && !anchor) {
            if (start.getTime() <= todayMid.getTime()) dues.push(new Date(start.getTime()));
          } else if (!start && anchor && anchor.getTime() >= todayMid.getTime()) {
            dues.push(stepBackOneCycle(anchor, room.contract?.duration));
          }
          const duesByMonth = new Map<string, Date[]>();
          for (const due of dues) {
            const key = periodKeyOf(due);
            const arr = duesByMonth.get(key);
            if (arr) arr.push(due);
            else duesByMonth.set(key, [due]);
          }
          for (const [monthKey, monthDues] of [...duesByMonth.entries()].sort((a, b) =>
            a[0].localeCompare(b[0]),
          )) {
            if (coveredMonths.has(monthKey)) continue;
            for (const due of monthDues) {
              const label = dateToLabel(due);
              const sort = dateSortFromLabel(label);
              if (fromSort !== null && sort < fromSort) continue;
              if (toSort !== null && sort > toSort) continue;
              const id = `KM-ROOMSYNC2-${room.id.replace(/[^A-Za-z0-9-]/g, "") || "room"}-${String(due.getFullYear())}${String(due.getMonth() + 1).padStart(2, "0")}${String(due.getDate()).padStart(2, "0")}`;
              if (existingIds.has(id)) continue; // idempoten
              existingIds.add(id);
              // Deskripsi backfill: siklus pendek (Mingguan/Harian) menyebut
              // TANGGAL siklusnya — unik per pembayaran, selaras dgn server.
              const shortCycle =
                room.contract?.duration === "Mingguan" || room.contract?.duration === "Harian";
              created.push({
                id,
                dateLabel: label,
                dateSort: sort,
                type: "masuk",
                category: "Sewa Kamar",
                description: shortCycle
                  ? `Pembayaran sewa Kamar ${roomNomor(room)} - ${
                      room.tenant?.name?.trim() || "Penyewa"
                    } (Sewa ${label})`
                  : `Pembayaran sewa Kamar ${roomNomor(room)} - ${
                      room.tenant?.name?.trim() || "Penyewa"
                    } (Sewa ${periodShortLabel(monthKey)})`,
                amount: room.price,
              });
            }
            coveredMonths.add(monthKey);
          }
        }
        if (created.length > 0) updateCashEntries((prev) => [...created, ...prev]);
        return created.length;
      }
      // AKUN RIIL — server menjalankan KEDUA pass (invoice lunas + kamar per
      // bulan siklus terbayar) secara idempoten utk RENTANG TAMPILAN aktif dan
      // mengembalikan isi Buku Kas terbaru; state diganti tanpa reload.
      try {
        const res = await api.syncCash(activePropertyId, range);
        if (Array.isArray(res.entries)) updateCashEntries(() => res.entries);
        return res.created;
      } catch (err) {
        console.error("[UnitKu] Sinkronkan Data Sewa gagal:", err);
        return null;
      }
    },
    [instantDemo, isDemoSession, isTrialMode, activePropertyId],
  );

  const handleAddExpense = (draft: ExpenseDraft) => {
    const dateLabel = formatDateLabel(draft.tanggal);

    // MODE DEMO: catat murni di state lokal — baris baru langsung tampil di
    // Buku Kas (kartu ringkasan ikut terhitung ulang) tanpa memanggil API kas,
    // karena sesi demo tidak pernah menyentuh database.
    if (instantDemo || isDemoSession || isTrialMode) {
      const entry: CashEntry = {
        id: localCashId(),
        dateLabel,
        dateSort: dateSortFromLabel(dateLabel),
        type: "keluar",
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        source: draft.source,
        ...(draft.attachment ? { attachment: draft.attachment } : {}),
      };
      updateCashEntries((prev) => [entry, ...prev]);
      toast.success(`Pengeluaran ${formatIDR(draft.amount)} tercatat`, {
        description: `${draft.category} · ${draft.description} · ${dateLabel} · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
      });
      return;
    }

    api
      .addCash({
        type: "keluar",
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        dateLabel,
        source: draft.source,
        attachment: draft.attachment,
        // Isolasi multi-cabang — kas tercatat milik cabang yang dikelola
        propertyId: activePropertyId,
      })
      .then(({ entry }) => {
        updateCashEntries((prev) => [entry, ...prev]);
        toast.success(`Pengeluaran ${formatIDR(draft.amount)} tercatat`, {
          description: `${draft.category} · ${draft.description} · ${dateLabel} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal mencatat pengeluaran", { description: errMsg(err) }),
      );
  };

  /** Pemasukan manual (modal "+ Tambah Pemasukan") — type masuk langsung ke Buku Kas */
  const handleAddIncome = (draft: IncomeDraft) => {
    const dateLabel = formatDateLabel(draft.tanggal);

    // MODE DEMO: catat murni di state lokal — instan, tanpa API database.
    if (instantDemo || isDemoSession || isTrialMode) {
      const entry: CashEntry = {
        id: localCashId(),
        dateLabel,
        dateSort: dateSortFromLabel(dateLabel),
        type: "masuk",
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        source: draft.source,
      };
      updateCashEntries((prev) => [entry, ...prev]);
      toast.success(`Pemasukan ${formatIDR(draft.amount)} tercatat`, {
        description: `${draft.category} · ${draft.description} · ${dateLabel} · tersimpan di sesi demo — dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
      });
      return;
    }

    api
      .addCash({
        type: "masuk",
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        dateLabel,
        source: draft.source,
        // Isolasi multi-cabang — kas tercatat milik cabang yang dikelola
        propertyId: activePropertyId,
      })
      .then(({ entry }) => {
        updateCashEntries((prev) => [entry, ...prev]);
        toast.success(`Pemasukan ${formatIDR(draft.amount)} tercatat`, {
          description: `${draft.category} · ${draft.description} · ${dateLabel} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal mencatat pemasukan", { description: errMsg(err) }),
      );
  };

  /** Edit pengeluaran manual — perubahan langsung tersinkron ke database.
   *  MODE DEMO: perbarui lokal tanpa API — catatan demo hidup di sesi ini. */
  const handleUpdateExpense = (entry: CashEntry, draft: ExpenseDraft) => {
    const dateLabel = formatDateLabel(draft.tanggal);

    if (instantDemo || isDemoSession || isTrialMode) {
      const updated: CashEntry = {
        ...entry,
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        dateLabel,
        dateSort: dateSortFromLabel(dateLabel),
        source: draft.source,
        attachment: draft.attachment, // undefined = nota dihapus
      };
      updateCashEntries((prev) => prev.map((e) => (e.id === entry.id ? updated : e)));
      toast.success(`Pengeluaran ${formatIDR(draft.amount)} diperbarui`, {
        description: `${draft.category} · ${dateLabel} · tersimpan di sesi demo.`,
      });
      return;
    }

    api
      .updateCash(entry.id, {
        category: draft.category,
        description: draft.description,
        amount: draft.amount,
        dateLabel,
        source: draft.source,
        attachment: draft.attachment ?? null,
      })
      .then(({ entry: updated }) => {
        updateCashEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
        toast.success(`Pengeluaran ${updated.id} diperbarui`, {
          description: `${draft.category} · ${formatIDR(draft.amount)} · ${dateLabel}.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal memperbarui pengeluaran", { description: errMsg(err) }),
      );
  };

  const handleDeleteEntry = (entry: CashEntry) => {
    // MODE DEMO: tanpa API — catatan demo hidup hanya di sesi ini.
    if (instantDemo || isDemoSession || isTrialMode) {
      updateCashEntries((prev) => prev.filter((e) => e.id !== entry.id));
      toast.success(`Transaksi ${entry.id} dihapus`, {
        description: `${entry.description} · ${formatIDR(entry.amount)} dikeluarkan dari rekap (sesi demo).`,
      });
      return;
    }
    // AKUN RIIL — server-first: hapus di database, baru perbarui Buku Kas.
    api.deleteCash(entry.id).then(() => {
      updateCashEntries((prev) => prev.filter((e) => e.id !== entry.id));
      toast.success(`Transaksi ${entry.id} dihapus`, {
        description: `${entry.description} · ${formatIDR(entry.amount)} dihapus permanen dari database.`,
      });
    }).catch((err: unknown) =>
      toast.error("Gagal menyimpan ke server", {
        description: `Transaksi ${entry.id} belum terhapus di database — ${errMsg(err)}`,
      }),
    );
  };

  // ── Pengaturan ─────────────────────────────────────────────────────────────

  /** Daftar properti utk switcher (sidebar, kartu atas & tabel Pengaturan).
   *
   *  AKUN RIIL (produksi): HANYA properti dari tabel `properties` database —
   *  entri Pengaturan/dataset demo (kgp/kmi/kpj, "Tambah Properti" lama yang
   *  hanya menyimpan settings) TIDAK PERNAH tampil di switcher. Inilah akar
   *  bug "data kamar identik di semua properti": entri tanpa property_id
   *  database tidak punya sumber data sendiri, sehingga klik-nya tidak
   *  memuat ulang apa pun dan denah terus menampilkan kamar cabang lama
   *  (terlihat seperti "di-reset dari dataset demo").
   *
   *  SESI DEMO (?demo=1 / cookie demo): memakai daftar Pengaturan — sesi demo
   *  memang berjalan di atas dataset simulasi tanpa database. */
  const switcherProperties: PropertyEntry[] = useMemo(() => {
    if (instantDemo || isDemoSession || isTrialMode) return settings.properties;
    return dbProperties.map((p) => ({
      id: p.id,
      name: p.name,
      type: (p.tipe in PROPERTY_TYPE_META ? p.tipe : "kost") as PropertyEntry["type"],
      unitCount: p.roomCount,
      address: p.alamat ?? "",
      photoUrl: p.fotoUrl ?? undefined,
    }));
  }, [instantDemo, isDemoSession, isTrialMode, dbProperties, settings.properties]);

  /** switchProperty(newPropertyId) — TERPUSAT: persist pilihan, RESET seluruh
   *  state tampilan (detail kamar terpilih, modal terbuka, filter & pencarian)
   *  supaya tidak ada sisa data properti sebelumnya yang terbawa ke layar, lalu
   *  memuat ulang (re-fetch) data MURNI milik properti baru dari database
   *  (kamar/tagihan/kas via reloadDashboardData — scope sudah dipindah, tiket &
   *  pengumuman otomatis via effect [activePropertyId]).
   *
   *  TANPA DEMO, TANPA SEED, TANPA FALLBACK DUMMY (produksi): tidak ada logika
   *  "reset otomatis dari dataset demo" — bila properti baru memang belum
   *  punya kamar, database menjawab array kosong dan denah tampil kosong
   *  (Total 0 Kamar + empty state resmi). Bila entri bukan properti database
   *  (guard defensif — switcher akun riil hanya memuat daftar database),
   *  switch DITOLAK dengan pesan jujur; data yang sedang tampil tidak diubah. */
  const switchProperty = (entry: PropertyEntry) => {
    const dbBacked = dbProperties.some((p) => p.id === entry.id);
    if (!dbBacked) {
      toast.error("Properti belum terdaftar di database", {
        description: `Cabang "${entry.name}" tidak memiliki property_id di cloud — tambahkan lewat Pengaturan → Daftar & Kelola Properti.`,
      });
      return;
    }
    // Reset state tampilan — penanda kamar, modal & filter tidak boleh
    // membawa data cabang sebelumnya ke layar cabang baru (kamar "101" milik
    // cabang lama tidak boleh menampilkan detail kamar "101" cabang baru).
    setSelectedRoomId(null);
    setAdRoomId(null);
    setManageRoomId(null);
    setConfirmDeleteRoom(null);
    setCheckinOpen(false);
    setActiveTab("all");
    setQuery("");
    // Persist pilihan + muat ulang data scoped milik cabang baru
    writeStoredActivePropertyId(entry.id);
    setActivePropertyId(entry.id);
    setDashboardPropertyScope(entry.id);
    toast.info(`Beralih ke ${entry.name}`, {
      description: `${entry.unitCount} ${PROPERTY_TYPE_META[entry.type].unit} · kamar, tagihan & kas cabang ini dimuat dari database.`,
    });
    reloadDashboardData().catch((err: unknown) =>
      toast.error("Gagal memuat data properti", { description: errMsg(err) }),
    );
  };

  /** Ganti properti aktif (dropdown kartu atas / pemilih sidebar) — sinkronkan
   *  profil & daftar Pengaturan, lalu serahkan ke switchProperty (reset state
   *  tampilan + re-fetch data cabang terpilih). Menerima id ATAU nama
   *  (kompatibel pemanggil lama). */
  const handleSwitchProperty = (idOrName: string) => {
    const entry = switcherProperties.find((p) => p.id === idOrName || p.name === idOrName);
    if (!entry) return;
    updateSettings((s) => ({
      properties: s.properties.some((p) => p.id === entry.id)
        ? s.properties.map((p) => ({ ...p, aktif: p.id === entry.id }))
        : s.properties,
      propertyProfile: {
        ...s.propertyProfile,
        nama: entry.name,
        tipe: entry.type,
        alamat: entry.address || s.propertyProfile.alamat,
        fotoUrl: entry.photoUrl ?? s.propertyProfile.fotoUrl,
      },
    }));
    // Guard no-op lewat ID (bukan nama) — dua cabang bernama sama harus tetap
    // bisa saling dipindahkan; nama hanya fallback saat activePropertyId null.
    if (activePropertyId != null ? entry.id === activePropertyId : entry.name === property) return;
    switchProperty(entry);
  };

  /** Ganti foto fasad langsung dari banner Denah — tersimpan ke database.
   *  MODE DEMO: foto cukup tampil lokal (sesi demo tidak menyentuh database) */
  const handleGantiFotoProperti = (file: File) => {
    fileToPhotoDataUrl(file)
      .then((url) => {
        // MODE DEMO: foto cukup tampil lokal (sesi demo tidak menyentuh database)
        if (instantDemo || isDemoSession || isTrialMode) {
          updateSettings({ propertyProfile: { ...settings.propertyProfile, fotoUrl: url } });
          toast.success("Foto properti diperbarui", {
            description:
              "Perubahan tersimpan di sesi demo! Dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.",
          });
          return;
        }
        // AKUN RIIL — server-first: unggah ke database dulu; cache lokal & UI
        // hanya diperbarui setelah server mengonfirmasi.
        api
          .updateProperty({ fotoUrl: url })
          .then(() => {
            pauseCloudSync(() =>
              updateStoredSettings((s) => ({
                propertyProfile: { ...s.propertyProfile, fotoUrl: url },
              })),
            );
            toast.success("Foto properti diperbarui", {
              description: "Banner identitas & modul Pengaturan ikut berganti — tersimpan ke cloud.",
            });
          })
          .catch((err: unknown) =>
            toast.error("Gagal menyimpan ke server", {
              description: `Foto belum masuk database — ${errMsg(err)}`,
            }),
          );
      })
      .catch((err: unknown) => {
        toast.error(err instanceof Error ? err.message : "Gagal memuat foto");
      });
  };

  // ── Multi-cabang SERVER-MODE: Tambah/Edit/Hapus properti → tabel database ──
  // Produksi: properti baru WAJIB lahir di tabel `properties` (property_id
  // asli) supaya switcher memuat data murni miliknya — bukan entri Pengaturan
  // tanpa sumber data (akar bug "6 kamar identik di semua properti"). Sesi
  // demo tidak memakai handler ini (jalur daftar Pengaturan lokal).
  const handleServerCreateProperty = useCallback(
    async (draft: {
      name: string;
      type: string;
      address: string;
      photoUrl?: string;
    }): Promise<PropertyEntry | null> => {
      if (instantDemo || isDemoSession || isTrialMode) return null;
      try {
        const { summary } = await api.createProperty({
          name: draft.name,
          tipe: draft.type,
          alamat: draft.address,
          ...(draft.photoUrl ? { fotoUrl: draft.photoUrl } : {}),
        });
        // Daftar switcher terbaru dari database (roomCount riil per cabang)
        const res = await api.getProperty();
        applyPropertyList(res.properties ?? [], res.property?.id ?? null);
        const created = (res.properties ?? []).find(
          (p) => p.id === (summary?.id ?? ""),
        );
        if (created) {
          toast.success(`Cabang "${created.name}" dibuat`, {
            description:
              "Tersimpan ke database dengan property_id asli — lahir kosong (0 kamar), langsung dikelola.",
          });
          // Langsung dikelola — denah kosong tampil (Total 0 Kamar), sesuai janji modal
          switchProperty({
            id: created.id,
            name: created.name,
            type: (created.tipe in PROPERTY_TYPE_META
              ? created.tipe
              : "kost") as PropertyEntry["type"],
            unitCount: created.roomCount,
            address: created.alamat ?? "",
            photoUrl: created.fotoUrl ?? undefined,
          });
          return {
            id: created.id,
            name: created.name,
            type: (created.tipe in PROPERTY_TYPE_META
              ? created.tipe
              : "kost") as PropertyEntry["type"],
            unitCount: created.roomCount,
            address: created.alamat ?? "",
            photoUrl: created.fotoUrl ?? undefined,
          };
        }
        return null;
      } catch (err: unknown) {
        toast.error("Gagal membuat properti", { description: errMsg(err) });
        return null;
      }
    },
    [instantDemo, isDemoSession, isTrialMode, applyPropertyList],
  );

  const handleServerUpdateProperty = useCallback(
    async (
      id: string,
      draft: { name: string; type: string; address: string; photoUrl?: string },
    ): Promise<boolean> => {
      if (instantDemo || isDemoSession || isTrialMode) return false;
      try {
        await api.updatePropertyById(id, {
          name: draft.name,
          tipe: draft.type,
          alamat: draft.address,
          fotoUrl: draft.photoUrl ?? null,
        });
        const res = await api.getProperty();
        applyPropertyList(res.properties ?? [], res.property?.id ?? null);
        // Identitas banner ikut segar bila cabang yang diedit sedang dikelola
        if (chosenPropertyRef.current?.id === id) applyChosenPropertyToSettings();
        return true;
      } catch (err: unknown) {
        toast.error("Gagal memperbarui properti", { description: errMsg(err) });
        return false;
      }
    },
    [instantDemo, isDemoSession, isTrialMode, applyPropertyList, applyChosenPropertyToSettings],
  );

  const handleServerDeleteProperty = useCallback(
    async (id: string): Promise<boolean> => {
      if (instantDemo || isDemoSession || isTrialMode) return false;
      const wasActive = id === activePropertyId;
      try {
        const res = await api.deleteProperty(id);
        toast.success(`${res.propertyName} dihapus`, {
          description:
            "Cabang & data terkait dibersihkan dari database — cabang lain tidak terpengaruh.",
        });
        const g = await api.getProperty();
        applyPropertyList(g.properties ?? [], g.property?.id ?? null);
        if (wasActive) {
          // Cabang aktif terhapus → scope pindah ke pilihan default + muat ulang
          setSelectedRoomId(null);
          setManageRoomId(null);
          setConfirmDeleteRoom(null);
          reloadDashboardData().catch((err: unknown) =>
            toast.error("Gagal memuat data properti", { description: errMsg(err) }),
          );
        }
        return true;
      } catch (err: unknown) {
        toast.error("Gagal menghapus properti", { description: errMsg(err) });
        return false;
      }
    },
    [instantDemo, isDemoSession, isTrialMode, activePropertyId, applyPropertyList],
  );

  const handleApplyTariff = (changes: { type: string; price: number }[]) => {
    // MODE DEMO: tarif cukup di state lokal — dataset simulasi tidak ada di
    // database; bulk PATCH hanya memicu toast merah.
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) =>
        prev.map((r) => {
          const change = changes.find((c) => c.type === r.type);
          return change ? { ...r, price: change.price } : r;
        })
      );
      toast.success("Tarif kamar diperbarui", {
        description: changes
          .map((c) => `${c.type}: ${formatIDR(c.price)}/bln`)
          .join(" · ")
          .concat(" — berlaku untuk tagihan periode berikutnya (sesi demo)."),
      });
      return;
    }

    // AKUN RIIL — server-first: bulk PATCH dulu, TUNGGU respons server.
    const targets = rooms.filter((r) => changes.some((c) => c.type === r.type));
    if (targets.length === 0) return;
    api
      .patchRoomsBulk(
        targets.map((r) => ({
          id: r.id,
          patch: { price: changes.find((c) => c.type === r.type)!.price },
        })),
      )
      .then(({ rooms: updated }) => {
        updateRooms((prev) =>
          prev.map((r) => updated.find((u) => u.id === r.id) ?? r),
        );
        toast.success("Tarif kamar diperbarui", {
          description: changes
            .map((c) => `${c.type}: ${formatIDR(c.price)}/bln`)
            .join(" · ")
            .concat(" — tersimpan ke cloud, berlaku untuk tagihan periode berikutnya."),
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Tarif belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  // ── Manajemen Kamar (CRUD) ────────────────────────────────────────────

  const handleAddRooms = (newRooms: Room[]) => {
    // MODE DEMO: kamar baru murni di state lokal — dataset simulasi tidak ada
    // di database, POST /api/rooms hanya memicu toast merah "Properti belum
    // terdaftar". Kotak kamar langsung tampil di denah lantai terpilih dengan
    // status kosong; total kamar & okupansi ikut terhitung ulang otomatis.
    if (instantDemo || isDemoSession || isTrialMode) {
      updateRooms((prev) => [...prev, ...newRooms]);
      toast.success(
        newRooms.length === 1
          ? "Kamar baru berhasil ditambahkan ke simulasi denah!"
          : `${newRooms.length} kamar baru berhasil ditambahkan ke simulasi denah!`,
        {
          description: `${newRooms.map((r) => roomNomor(r)).join(", ")} · ${newRooms[0]?.type ?? "Kamar"} · ${formatIDR(newRooms[0]?.price ?? 0)}/bln · status Kosong — tersimpan di sesi demo; dapatkan Lisensi Seumur Hidup agar data tersimpan permanen di cloud.`,
        },
      );
      return;
    }
    // Identitas properti aktif (id + nama + tipe) — ikut dikirim agar server
    // bisa MEMASTIKAN baris properti ada di tabel `properties` sebelum insert
    // kamar (auto-provision bila belum terdaftar → anti gagal foreign key).
    const activeEntry = dbProperties.find((p) => p.id === activePropertyId) ?? null;
    api
      .addRooms(
        newRooms.map((r) => ({
          id: r.id,
          floor: r.floor,
          type: r.type,
          price: r.price,
          facilities: r.facilities,
          operational: r.operational ?? "siap",
        })),
        // Kamar baru masuk ke cabang yang SEDANG dikelola (switcher aktif)
        activePropertyId,
        activeEntry?.name ?? settings.propertyProfile.nama,
        activeEntry?.tipe ?? settings.propertyProfile.tipe,
      )
      .then(({ rooms: created }) => {
        if (created.length === 0) {
          // Server 2xx tanpa satu pun kamar — JANGAN tampil toast sukses palsu
          // "0 kamar baru ditambahkan"; perlakukan sebagai kegagalan simpan.
          toast.error("Kamar belum tersimpan ke cloud", {
            description:
              "Server tidak mengembalikan data kamar — coba ulangi beberapa saat lagi atau gunakan tombol sambungkan ulang di banner atas.",
          });
          return;
        }
        updateRooms((prev) => [...prev, ...created]);
        // Nomor kamar tersimpan PERSIS seperti diminta — tanpa penamaan otomatis
        // "(2)"/"(3)" (nomor unik cukup per properti; duplikat ditolak server).
        toast.success(`${created.length} kamar baru ditambahkan`, {
          description: `${created.map((r) => roomNomor(r)).join(", ")} · ${created[0]?.type ?? newRooms[0].type} · ${formatIDR(
            created[0]?.price ?? newRooms[0].price,
          )}/bln · status kosong · tersimpan ke cloud.`,
        });
        // Sinkronkan daftar properti switcher (jumlah kamar terbaru & baris
        // properti yang baru saja di-provision server) — senyap, non-kritis.
        api
          .getProperty()
          .then((res) => applyPropertyList(res.properties ?? [], res.property?.id ?? null))
          .catch(() => {});
      })
      .catch((err: unknown) =>
        toast.error("Gagal menambah kamar", { description: errMsg(err) }),
      );
  };

  /** Katalog Fasilitas — tambah custom dari modal Tambah Kamar (master katalog
   *  fasilitas tersimpan di cloud owner_settings; demo: lokal murni). */
  const handleAddCustomFacility = (label: string) => {
    const inDemo = instantDemo || isDemoSession || isTrialMode;
    const s = getSettingsSnapshot();
    const facilities = {
      ...s.facilities,
      unit: [...s.facilities.unit, { id: nextSettingsId("fac"), label, custom: true }],
    };
    if (inDemo) {
      updateStoredSettings({ facilities });
      toast.success(`Fasilitas "${label}" masuk katalog`, {
        description: "Otomatis terpilih untuk kamar ini & tersedia saat menambah kamar berikutnya (sesi demo).",
      });
      return;
    }
    void commitSettingsToCloud({ facilities }).then((ok) => {
      if (ok) {
        toast.success("Tersimpan ke Cloud", {
          description: `Fasilitas "${label}" masuk katalog — otomatis terpilih untuk kamar ini & tersedia di semua perangkat.`,
        });
      } else {
        toast.error("Gagal menyimpan ke server", {
          description: `Fasilitas "${label}" belum masuk katalog di database — coba simpan ulang di Pengaturan → Katalog Fasilitas.`,
        });
      }
    });
  };

  /** Hapus fasilitas custom dari katalog (salah ketik) — kamar lama tak terpengaruh */
  const handleRemoveCustomFacility = (id: string) => {
    const removed = settings.facilities.unit.find((f) => f.id === id);
    const inDemo = instantDemo || isDemoSession || isTrialMode;
    const s = getSettingsSnapshot();
    const facilities = {
      ...s.facilities,
      unit: s.facilities.unit.filter((f) => f.id !== id),
    };
    if (inDemo) {
      updateStoredSettings({ facilities });
      if (removed) {
        toast.info(`Fasilitas "${removed.label}" dihapus dari katalog`, {
          description: "Kamar yang sudah memilikinya tidak berubah (sesi demo).",
        });
      }
      return;
    }
    void commitSettingsToCloud({ facilities }).then((ok) => {
      if (!ok) {
        toast.error("Gagal menyimpan ke server", {
          description: `Fasilitas belum terhapus dari katalog di database — coba ulang dari Pengaturan → Katalog Fasilitas.`,
        });
        return;
      }
      if (removed) {
        toast.success("Tersimpan ke Cloud", {
          description: `Fasilitas "${removed.label}" dihapus dari katalog — kamar yang sudah memilikinya tidak berubah.`,
        });
      }
    });
  };

  const handleUpdateRoom = (room: Room, patch: RoomPatch) => {
    // "patch.id" = NOMOR/NAMA kamar baru (bukan kunci internal) — nomor kini
    // MURNI tanpa suffix; identitas kamar (id) tetap sehingga tagihan, tiket &
    // penghuni tidak perlu dinomori ulang.
    const nomorChanged = patch.id !== roomNomor(room);
    const inDemo = instantDemo || isDemoSession || isTrialMode;

    // MODE DEMO: perubahan kamar cukup di state lokal — dataset simulasi tidak
    // ada di database; PATCH /api/rooms hanya memicu toast merah.
    if (inDemo) {
      updateRooms((prev) =>
        prev.map((r) =>
          r.id === room.id
            ? {
                ...r,
                // id kunci TIDAK berubah — hanya nomor tampilan yang diperbarui
                nomor: patch.id,
                floor: patch.floor,
                type: patch.type,
                price: patch.price,
                facilities: patch.facilities,
                operational: patch.operational,
              }
            : r
        )
      );
      toast.success(`Kamar ${patch.id} diperbarui`, {
        description: nomorChanged
          ? `Nomor kamar berubah menjadi "${patch.id}" — tagihan, tiket & penghuni tetap tersambung otomatis (sesi demo).`
          : `${patch.type} · ${formatIDR(patch.price)}/bln · Lantai ${patch.floor} · tersimpan di sesi demo.`,
      });
      return;
    }

    // AKUN RIIL — server-first: kirim PATCH, TUNGGU respons; state UI & toast
    // hijau hanya setelah server mengonfirmasi. Gagal → TIDAK ada perubahan
    // lokal (tidak ada kesan sukses palsu), hanya toast merah.
    api
      .patchRoom(room.id, {
        id: patch.id,
        floor: patch.floor,
        type: patch.type,
        price: patch.price,
        facilities: patch.facilities,
        operational: patch.operational,
      })
      .then(({ rooms: [updated] }) => {
        if (updated) updateRooms((prev) => prev.map((r) => (r.id === room.id ? updated : r)));
        // Kunci id kamar tidak berubah — invoice/tiket/penghuni otomatis tetap
        // tersambung; tidak ada penomoran ulang apa pun.
        toast.success(`Kamar ${updated ? roomNomor(updated) : patch.id} diperbarui`, {
          description: nomorChanged
            ? `Nomor kamar berubah menjadi "${patch.id}" — tagihan, tiket & penghuni tetap tersambung otomatis · tersimpan ke cloud.`
            : `${patch.type} · ${formatIDR(patch.price)}/bln · Lantai ${patch.floor} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Perubahan Kamar ${roomNomor(room)} belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  const handleDeleteRoom = (room: Room) => {
    if (room.tenant && room.status !== "kosong") {
      toast.error("Kamar tidak bisa dihapus", {
        description:
          "Kamar tidak bisa dihapus selama masih ada penghuni aktif. Lakukan check-out terlebih dahulu.",
      });
      return;
    }
    const inDemo = instantDemo || isDemoSession || isTrialMode;

    // MODE DEMO: penghapusan kamar cukup di state lokal — dataset simulasi
    // tidak ada di database; DELETE /api/rooms hanya memicu toast merah.
    if (inDemo) {
      updateRooms((prev) => prev.filter((r) => r.id !== room.id));
      updateInvoices((prev) => prev.filter((i) => i.roomId !== room.id));
      if (selectedRoomId === room.id) setSelectedRoomId(null);
      if (manageRoomId === room.id) setManageRoomId(null);
      toast.success(`Kamar ${roomNomor(room)} dihapus`, {
        description: `${room.type} (${formatIDR(room.price)}/bln) dikeluarkan dari denah & daftar tagihan di sesi demo.`,
      });
      return;
    }

    // AKUN RIIL — server-first: hapus di database dulu, baru perbarui denah.
    api.deleteRoom(room.id).then(() => {
      updateRooms((prev) => prev.filter((r) => r.id !== room.id));
      updateInvoices((prev) => prev.filter((i) => i.roomId !== room.id));
      if (selectedRoomId === room.id) setSelectedRoomId(null);
      if (manageRoomId === room.id) setManageRoomId(null);
      toast.success(`Kamar ${roomNomor(room)} dihapus`, {
        description: `${room.type} (${formatIDR(room.price)}/bln) dihapus permanen dari database.`,
      });
    }).catch((err: unknown) =>
      toast.error("Gagal menyimpan ke server", {
        description: `Kamar ${roomNomor(room)} belum terhapus di database — ${errMsg(err)}`,
      }),
    );
  };

  /** Kebab path — gate the destructive action behind a confirmation dialog */
  const handleRequestDeleteRoom = (room: Room) => {
    if (room.tenant && room.status !== "kosong") {
      handleDeleteRoom(room); // runs the validation branch → toast only
      return;
    }
    setConfirmDeleteRoom(room);
  };

  // ── Zona Berbahaya (Danger Zone) ────────────────────────────────────────

  const handleClearDemoData = () => {
    // MODE TRIAL: murni lokal — sesi trial tidak pernah menyentuh database
    // (panggilan API reset akun riil justru menyentuh data demo yang bukan
    // miliknya). Struktur kamar & profil properti dipertahankan; transaksi
    // dikosongkan; perubahan otomatis dipersist per-token (store trial).
    if (isTrialMode) {
      const keptRooms = rooms.length;
      updateInvoices(() => []);
      updateCashEntries(() => []);
      setTickets([]);
      setAnnouncements([]);
      setSelectedRoomId(null);
      toast.success("Data transaksi berhasil dibersihkan", {
        description: `${keptRooms} kamar & profil properti dipertahankan — penyewa, tagihan & kas dikosongkan dari sesi uji coba.`,
      });
      return;
    }
    const keptRooms = rooms.length;
    const removedTenants = rooms.filter((r) => r.tenant && r.status !== "kosong").length;
    api
      // Isolasi multi-cabang: reset HANYA properti aktif yang sedang dikelola —
      // data cabang lain dijamin tidak tersentuh.
      .resetData("demo", activePropertyId)
      .then(() => refreshDashboard())
      .then(() => {
        // Bersihkan state LOKAL hanya setelah server mengonfirmasi
        setTickets([]);
        setAnnouncements([]);
        setSelectedRoomId(null);
        toast.success("Data demo berhasil dihapus", {
          description: `${removedTenants} penyewa, seluruh invoice & transaksi kas dikosongkan dari database — struktur ${keptRooms} kamar & profil properti dipertahankan. Hanya cabang aktif yang terpengaruh.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Reset data belum diproses database — ${errMsg(err)}`,
        }),
      );
  };

  const handleFactoryReset = () => {
    // MODE TRIAL: kembali ke kondisi FRESH STATE (kamar, tagihan, kas,
    // komplain & pengumuman kosong) — murni lokal tanpa API; snapshot
    // per-token ikut diperbarui lewat mutator store trial.
    if (isTrialMode) {
      updateRooms(() => []);
      updateInvoices(() => []);
      updateCashEntries(() => []);
      setTickets([]);
      setAnnouncements([]);
      setSelectedRoomId(null);
      setView("denah");
      setActiveTab("all");
      setQuery("");
      toast.success("Factory reset selesai", {
        description:
          "Seluruh data sesi uji coba dikosongkan — dashboard kembali ke kondisi awal (fresh state).",
      });
      return;
    }
    const removedRooms = rooms.length;
    api
      // Isolasi multi-cabang: factory reset HANYA properti aktif — kamar & data
      // cabang lain tetap utuh di database.
      .resetData("factory", activePropertyId)
      .then(() => {
        // Kosongkan state LOKAL hanya setelah server mengonfirmasi
        updateRooms(() => []);
        updateInvoices(() => []);
        updateCashEntries(() => []);
        setTickets([]);
        setAnnouncements([]);
        setSelectedRoomId(null);
        setView("denah");
        setActiveTab("all");
        setQuery("");
        toast.success("Factory reset selesai", {
          description: `${removedRooms} kamar beserta seluruh data penyewa, tagihan & transaksi CABANG INI dihapus permanen dari database — cabang lain tetap aman.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Factory reset belum diproses database — ${errMsg(err)}`,
        }),
      );
  };

  // ── Maintenance / ticketing (Phase 3) ──────────────────────────────────────

  const handleTicketStatus = (ticket: Ticket, status: TicketStatus) => {
    if (status === ticket.status) return;

    // MODE DEMO: tiket simulasi lokal — tanpa API (dataset tidak ada di DB).
    if (instantDemo || isDemoSession || isTrialMode) {
      setTickets((prev) =>
        prev.map((t) =>
          t.id === ticket.id
            ? {
                ...t,
                status,
                selesaiLabel: status === "selesai" ? "Selesai hari ini" : t.selesaiLabel,
              }
            : t
        )
      );
      toast.success(`${ticket.id} → ${TICKET_STATUS_META[status].label}`, {
        description: `${ticketSubject(ticket)} · ${ticket.kategori} · urgensi ${
          TICKET_URGENSI_META[ticket.urgensi].label
        } (sesi demo).`,
      });
      return;
    }

    // AKUN RIIL — server-first: PATCH dulu, TUNGGU respons server.
    api
      .updateTicket(ticket.id, { status })
      .then((res) => {
        // Samakan label selesai dengan kanonik server ("Selesai 29 Sep, 14:05 WIB")
        setTickets((prev) =>
          prev.map((t) => (t.id === res.ticket.id ? { ...t, ...res.ticket } : t))
        );
        toast.success(`${ticket.id} → ${TICKET_STATUS_META[status].label}`, {
          description: `${ticketSubject(ticket)} · ${ticket.kategori} · urgensi ${
            TICKET_URGENSI_META[ticket.urgensi].label
          } · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Status ${ticket.id} belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  /** Hapus permanen tiket — server-first: DELETE ke database dulu; baris baru
   *  hilang dari daftar setelah server mengonfirmasi. Demo: lokal murni. */
  const handleDeleteTicket = (ticket: Ticket) => {
    if (instantDemo || isDemoSession || isTrialMode) {
      setTickets((prev) => prev.filter((t) => t.id !== ticket.id));
      toast.success(`Tiket ${ticket.id} berhasil dihapus`, {
        description: `${ticketSubject(ticket)} · ${ticket.kategori} — dihapus dari sesi demo.`,
      });
      return;
    }
    api.deleteTicket(ticket.id).then(() => {
      setTickets((prev) => prev.filter((t) => t.id !== ticket.id));
      toast.success(`Tiket ${ticket.id} berhasil dihapus`, {
        description: `${ticketSubject(ticket)} · ${ticket.kategori} — dihapus permanen dari database.`,
      });
    }).catch((err: unknown) =>
      toast.error("Gagal menyimpan ke server", {
        description: `Tiket ${ticket.id} belum terhapus di database — ${errMsg(err)}`,
      }),
    );
  };

  /** Shared ticket creator (modal owner + portal webhook) — baris placeholder
   *  tampil instan (modal & portal butuh id), LALU digantikan versi kanonik
   *  server (id #TKT-xxx resmi). Gagal → placeholder DIBUANG + toast merah
   *  (tidak ada kesan sukses palsu); demo: murni lokal tanpa API. */
  const insertTicket = (draft: CreateTicketDraft): Ticket => {
    const temp = ticketFromDraft(draft, tickets);
    setTickets((prev) => [temp, ...prev]);

    // MODE DEMO: tiket simulasi lokal — tanpa API.
    if (instantDemo || isDemoSession || isTrialMode) return temp;

    api
      .createTicket({
        sumber: draft.sumber,
        roomId: draft.roomId,
        lokasi: draft.lokasi,
        reporterName: draft.reporterName,
        reporterPhone: draft.reporterPhone,
        judul: draft.judul,
        kategori: draft.kategori,
        deskripsi: draft.deskripsi,
        urgensi: draft.urgensi,
        photos: draft.photos,
        // Isolasi multi-cabang — tiket terikat cabang yang dikelola
        propertyId: activePropertyId,
      })
      .then((res) => {
        setTickets((prev) => prev.map((t) => (t.id === temp.id ? res.ticket : t)));
      })
      .catch((err: unknown) => {
        // Buang placeholder — jangan tampilkan tiket yang gagal tersimpan
        setTickets((prev) => prev.filter((t) => t.id !== temp.id));
        toast.error("Gagal menyimpan ke server", {
          description: `Tiket "${draft.judul}" tidak jadi terbuat di database — ${errMsg(err)}`,
        });
      });
    return temp;
  };

  /** "+ Buat Laporan Komplain / Maintenance" modal → new Menunggu ticket (metrics & badge live) */
  const handleCreateTicket = (draft: CreateTicketDraft): string => {
    const ticket = insertTicket(draft);
    if (instantDemo || isDemoSession || isTrialMode) {
      toast.success(`Tiket ${ticket.id} dibuat — status Perlu Ditangani`, {
        description: `${ticket.judul} · ${ticketSubject(ticket)} · urgensi ${
          TICKET_URGENSI_META[ticket.urgensi].label
        }${ticket.photos.length > 0 ? ` · ${ticket.photos.length} foto lampiran` : ""} · tersimpan di sesi demo.`,
      });
    } else {
      toast.success(`Tiket ${ticket.id} dibuat — status Perlu Ditangani`, {
        description: `${ticket.judul} · ${ticketSubject(ticket)} · urgensi ${
          TICKET_URGENSI_META[ticket.urgensi].label
        }${ticket.photos.length > 0 ? ` · ${ticket.photos.length} foto lampiran` : ""} — disinkronkan ke cloud.`,
      });
    }
    return ticket.id;
  };

  /** Tenant portal report → new ticket in the owner panel. Returns ticket id. */
  const handleCreateIssue = (draft: IssueDraft): string => {
    const room = portalRoom;
    if (!room?.tenant) return "";
    return insertTicket({
      sumber: "penyewa",
      roomId: room.id,
      reporterName: room.tenant.name,
      reporterPhone: room.tenant.phone,
      kategori: draft.kategori,
      judul: "Laporan via Portal Penyewa",
      deskripsi: draft.catatan,
      urgensi: "sedang",
      photos: draft.photos,
    }).id;
  };

  // ── Pengumuman & Broadcast ─────────────────────────────────────────
  // SEMUA sesi (demo & akun riil) menulis ke DATABASE (tabel announcements,
  // Supabase) — bukan hanya local state — agar halaman Portal Penyewa
  // /portal?token=… yang membaca database selalu menampilkan pengumuman
  // terbaru (sinkron lintas perangkat, tanpa clear cache):
  //   Akun riil : SERVER-FIRST — TUNGGU respons; gagal → toast merah, TANPA
  //               perubahan lokal (tidak seolah tersimpan padahal tidak).
  //   Sesi demo : SERVER-FIRST juga (dataset simulasi ikut masuk cloud agar
  //               portal demo ?token=… menampilkannya); bila API gagal/offline
  //               → fallback dataset lokal agar demo tetap hidup.

  /** "+ Buat Pengumuman Baru" → tayang di portal sesuai periode & target */
  const handleCreateAnnouncement = (draft: AnnouncementDraft) => {
    // Sesi demo → server-first, fallback lokal bila API tidak terjangkau
    if (instantDemo || isDemoSession || isTrialMode) {
      api
        .createAnnouncement(draft, activePropertyId)
        .then((res) => {
          const a = res.announcement;
          setAnnouncements((prev) => [a, ...prev]);
          toast.success(`Pengumuman ${a.id} dipasang di Portal Penyewa`, {
            description: `${a.judul} · ${announcementTargetLabel(a)} · tayang ${periodeLabel(a)} · tersimpan ke database.`,
          });
        })
        .catch(() => {
          // Offline / sesi lokal murni → dataset simulasi (tanpa cloud)
          const a = announcementFromDraft(draft, announcements, announcementTodayISO);
          setAnnouncements((prev) => [a, ...prev]);
          toast.success(`Pengumuman ${a.id} dipasang di Portal Penyewa`, {
            description: `${a.judul} · ${targetLabel(a.targetFloor)} · tayang ${periodeLabel(a)} (mode lokal).`,
          });
        });
      return;
    }

    api
      .createAnnouncement(draft, activePropertyId)
      .then((res) => {
        const a = res.announcement;
        setAnnouncements((prev) => [a, ...prev]);
        toast.success(`Pengumuman ${a.id} dipasang di Portal Penyewa`, {
          description: `${a.judul} · ${targetLabel(a.targetFloor)} · tayang ${periodeLabel(a)} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Pengumuman "${draft.judul}" belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  const handleUpdateAnnouncement = (a: Announcement, draft: AnnouncementDraft) => {
    // Sesi demo → update lokal instan + ikutkan ke database (best-effort)
    if (instantDemo || isDemoSession || isTrialMode) {
      setAnnouncements((prev) =>
        prev.map((row) => (row.id === a.id ? { ...row, ...draft } : row))
      );
      api.updateAnnouncement(a.id, draft).catch(() => undefined);
      toast.success(`Pengumuman ${a.id} diperbarui`, {
        description: `${draft.judul} · tayang ${periodeLabel({ ...a, ...draft })} (sesi demo).`,
      });
      return;
    }

    api
      .updateAnnouncement(a.id, draft)
      .then((res) => {
        setAnnouncements((prev) =>
          prev.map((row) => (row.id === a.id ? res.announcement : row)),
        );
        toast.success(`Pengumuman ${a.id} diperbarui`, {
          description: `${draft.judul} · tayang ${periodeLabel({ ...a, ...draft })} · tersimpan ke cloud.`,
        });
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Perubahan ${a.id} belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  const handleToggleAnnouncement = (a: Announcement) => {
    // Sesi demo → toggle lokal instan + ikutkan ke database (best-effort)
    if (instantDemo || isDemoSession || isTrialMode) {
      setAnnouncements((prev) =>
        prev.map((row) => (row.id === a.id ? { ...row, aktif: !row.aktif } : row))
      );
      api.updateAnnouncement(a.id, { aktif: !a.aktif }).catch(() => undefined);
      toast.success(
        a.aktif ? `Pengumuman ${a.id} dinonaktifkan` : `Pengumuman ${a.id} diaktifkan kembali`,
        {
          description: a.aktif
            ? `"${a.judul}" ditarik dari Portal Penyewa (sesi demo).`
            : `"${a.judul}" kembali tayang sesuai periode & target (sesi demo).`,
        }
      );
      return;
    }

    api
      .updateAnnouncement(a.id, { aktif: !a.aktif })
      .then((res) => {
        setAnnouncements((prev) =>
          prev.map((row) => (row.id === a.id ? res.announcement : row)),
        );
        toast.success(
          a.aktif ? `Pengumuman ${a.id} dinonaktifkan` : `Pengumuman ${a.id} diaktifkan kembali`,
          {
            description: a.aktif
              ? `"${a.judul}" ditarik dari Portal Penyewa · tersimpan ke cloud.`
              : `"${a.judul}" kembali tayang sesuai periode & target lantai · tersimpan ke cloud.`,
          }
        );
      })
      .catch((err: unknown) =>
        toast.error("Gagal menyimpan ke server", {
          description: `Status ${a.id} belum masuk database — ${errMsg(err)}`,
        }),
      );
  };

  const handleDeleteAnnouncement = (a: Announcement) => {
    // Sesi demo → hapus lokal instan + ikutkan ke database (best-effort)
    if (instantDemo || isDemoSession || isTrialMode) {
      setAnnouncements((prev) => prev.filter((row) => row.id !== a.id));
      api.deleteAnnouncement(a.id).catch(() => undefined);
      toast.success(`Pengumuman ${a.id} dihapus`, {
        description: `"${a.judul}" dikeluarkan dari riwayat & Portal Penyewa.`,
      });
      return;
    }

    api.deleteAnnouncement(a.id).then(() => {
      setAnnouncements((prev) => prev.filter((row) => row.id !== a.id));
      toast.success(`Pengumuman ${a.id} dihapus`, {
        description: `"${a.judul}" dihapus permanen dari database.`,
      });
    }).catch((err: unknown) =>
      toast.error("Gagal menyimpan ke server", {
        description: `${a.id} belum terhapus di database — ${errMsg(err)}`,
      }),
    );
  };

  // ── Gerbang lisensi: akun belum lunas → layar gembok (akses ditahan) ──
  if (licenseGate) {
    return (
      <LicenseGate
        email={licenseGate.email}
        checkoutUrl={licenseGate.checkoutUrl}
      />
    );
  }

  // ── Portal Penyewa renders standalone (public page, no owner chrome) ──────
  // Skeleton in-place selama sinkron awal — tidak ada layar kosong penuh.
  if (view === "portal") {
    if (isDataLoading) return <PortalSkeleton />;
    return (
      <TenantPortal
        token={portalPreviewToken ?? ""}
        // Status EFEKTIF (dinamis) — pratinjau portal ikut aturan global
        rooms={effectiveRooms}
        invoices={invoices}
        announcements={announcements}
        todayISO={announcementTodayISO}
        propertyName={property}
        sharedFacilities={settings.facilities.shared.map((f) => f.label)}
        rekening={{
          bank: settings.rekening.bank,
          noRek: settings.rekening.noRek,
          atasNama: settings.rekening.atasNama,
          qrisImageUrl: settings.rekening.qrisImageUrl,
          qrisNmid: settings.rekening.qrisNmid,
        }}
        onExit={() => setView("denah")}
        onOpenTickets={() => setView("komplain")}
        onSubmitIssue={handleCreateIssue}
      />
    );
  }

  return (
    <div className="ik-shell flex h-screen overflow-hidden bg-background">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((c) => !c)}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
        property={property}
        ownerName={settings.owner.nama}
        properties={switcherProperties}
        // ID cabang aktif — centang hijau HANYA di cabang yang sedang dikelola
        // (pencocokan nama melenceng bila dua cabang bernama sama)
        activePropertyId={activePropertyId}
        // Jumlah kamar riil properti AKTIF (live dari database, ikut switcher)
        activeRoomCount={rooms.length > 0 ? rooms.length : null}
        onPropertyChange={(id) => {
          handleSwitchProperty(id);
          setMobileOpen(false);
        }}
        invoiceAlerts={invoiceAlerts}
        ticketAlerts={ticketAlerts}
        activeKey={view}
        onNavigate={handleNavigate}
        onOpenDangerZone={handleOpenDangerZone}
        staffSession={staffSession ? { name: staffSession.name, role: staffSession.role } : null}
        onStaffLogout={handleStaffLogout}
        showSyncStatus={!isDemoVisitor}
        showSuperAdminNav={isSuperAdmin && !isDemoVisitor}
        activePropertyType={settings.propertyProfile.tipe}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* TopBar + Sidebar tampil instan — sinkronisasi Supabase berjalan di
            latar belakang tanpa memblokir navigasi */}
        <TopBar
          property={property}
          current={VIEW_LABELS[view]}
          query={query}
          onQueryChange={setQuery}
          activeStatus={activeTab}
          onStatusChange={(s) => {
            setActiveTab(s);
            if (view !== "denah") setView("denah");
          }}
          onCheckIn={() => openCheckin()}
          canCheckIn={!isPenjaga}
          onOpenMobileNav={() => setMobileOpen(true)}
          propertyType={settings.propertyProfile.tipe}
          theme={settings.theme}
          onThemeChange={handleThemeChange}
          onRefresh={isDemoVisitor ? undefined : () => void handleRefreshCloud()}
          refreshing={refreshingCloud}
        />

        {/* Banner Mode Uji Coba (trial link mitra) — selalu di atas konten,
            di bawah TopBar; self-contained: cek sesi demo + fetch status trial
            server-side (LOCKED → paywall menutup dashboard otomatis). */}
        <TrialBanner />

        <main
          className="flex-1 overflow-y-auto scrollbar-thin"
          aria-label="Konten utama"
          aria-busy={isDataLoading}
        >
          {/* MODE DEMO (mobile): DemoConvertBar fixed menjorok ±144px ke atas
              area <main> — trailing space diperbesar agar tombol aksi terbawah
              (cth. "Simpan Perubahan" Pengaturan) tetap bisa diklik. */}
          <div
            className={
              isDemoVisitor
                ? "mx-auto max-w-[1440px] space-y-5 px-3.5 py-4 pb-48 sm:pb-4 lg:p-6"
                : "mx-auto max-w-[1440px] space-y-5 px-3.5 py-4 pb-24 sm:pb-4 lg:p-6"
            }
          >
            {/* Indikator muat awal yang tenang — pengganti banner saat skeleton
                data tampil; banner offline hanya muncul setelah jeda toleransi
                di dashboard-store dan request benar-benar gagal */}
            {isDataLoading && (
              <p
                className="flex items-center gap-2 rounded-lg border border-border bg-white px-3.5 py-2.5 text-[12.5px] font-medium text-zinc-600"
                role="status"
                aria-label="Memuat data dashboard"
              >
                <Loader2
                  className="size-4 animate-spin text-emerald-600"
                  strokeWidth={2.25}
                  aria-hidden="true"
                />
                Memuat data, mohon tunggu...
              </p>
            )}
            {isDemoSession && !hasTrialCookie && (
              <DemoBanner onReset={handleResetDemo} />
            )}
            {dbState === "offline" && <OfflineBanner onRetry={handleRetrySync} />}
            {view === "tagihan" ? (
              isDataLoading ? (
                <TagihanSkeleton />
              ) : (
              <TagihanView
                invoices={invoices}
                // Status EFEKTIF (dinamis) — aturan global semua view
                rooms={effectiveRooms}
                query={query}
                onQueryChange={setQuery}
                propertyName={property}
                ownerName={settings.owner.nama}
                bank={{
                  bank: settings.rekening.bank,
                  number: settings.rekening.noRek,
                  holder: settings.rekening.atasNama,
                }}
                qrisAvailable={!!settings.rekening.qrisImageUrl}
                onGenerate={handleGenerateInvoices}
                onMarkPaid={handleInvoiceMarkPaid}
                onUpdateLines={handleUpdateInvoiceLines}
                onTagihWa={handleTagihWa}
                onReceiptWa={handleReceiptWa}
                onCancelInvoice={handleInvoiceCancel}
                onInvoiceUpdated={handleKwitansiUpdated}
              />
              )
            ) : view === "komplain" ? (
              isDataLoading ? (
                <RowsSkeleton rows={5} />
              ) : (
              <MaintenancePanel
                tickets={tickets}
                // Status EFEKTIF (dinamis) — aturan global semua view
                rooms={effectiveRooms}
                propertyName={property}
                query={query}
                onQueryChange={setQuery}
                onStatusChange={handleTicketStatus}
                onDeleteTicket={handleDeleteTicket}
                onCreateTicket={handleCreateTicket}
              />
              )
            ) : view === "pengumuman" ? (
              isDataLoading ? (
                <RowsSkeleton rows={4} />
              ) : (
              <AnnouncementPanel
                announcements={announcements}
                // Status EFEKTIF (dinamis) — aturan global semua view
                rooms={effectiveRooms}
                query={query}
                onQueryChange={setQuery}
                propertyName={property}
                todayISO={announcementTodayISO}
                onCreate={handleCreateAnnouncement}
                onUpdate={handleUpdateAnnouncement}
                onToggleActive={handleToggleAnnouncement}
                onDelete={handleDeleteAnnouncement}
              />
              )
            ) : view === "penghuni" ? (
              isDataLoading ? (
                <RowsSkeleton rows={6} />
              ) : (
              <PenghuniView
                // Status EFEKTIF (dinamis) — direktori penghuni tampil konsisten
                // dgn Denah: kamar kontraknya lewat = Menunggak di sini juga
                rooms={effectiveRooms}
                invoices={invoices}
                query={query}
                onQueryChange={setQuery}
                onRenew={handleRenew}
                onCheckout={handleCheckout}
                onEditTenant={handleEditTenant}
                onUploadTenantKtp={handleUploadTenantKtp}
                onDeleteTenantKtp={handleDeleteTenantKtp}
                // Kwitansi terakhir (kartu Kontrak & Deposit) → pratinjau
                // kwitansi yang sama dgn alur perpanjangan: cetak / kirim WA
                // tanpa mencari filter bulan di Tagihan & Invoice.
                onViewLatestReceipt={(inv) => setRenewReceipt(inv)}
                propertyName={property}
                propertyType={settings.propertyProfile.tipe}
              />
              )
            ) : view === "kas" ? (
              isDataLoading ? (
                <KasSkeleton />
              ) : (
              <KasView
                entries={cashEntries}
                onAddExpense={handleAddExpense}
                onAddIncome={handleAddIncome}
                onUpdateExpense={handleUpdateExpense}
                onDeleteEntry={handleDeleteEntry}
                onSyncRooms={handleSyncCashRooms}
                // Chip "Kwitansi" di kolom Nota/Bukti — pemasukan sewa berpasangan
                // invoice lunas membuka pratinjau kwitansi digital langsung di
                // Buku Kas (modal sama dgn alur perpanjangan: cetak PDF & WA).
                invoices={invoices}
                onViewReceipt={(inv) => setRenewReceipt(inv)}
                propertyName={property}
                staffRole={staffSession?.role ?? null}
              />
              )
            ) : view === "pengaturan" ? (
              // Pengaturan: data profil tersimpan lokal + cloud — tampil instan
              <SettingsView
                propertyName={property}
                rooms={rooms}
                tab={settingsTab}
                onTabChange={setSettingsTab}
                settings={settings}
                switcherProperties={switcherProperties}
                // ID cabang aktif — badge "Aktif Dikelola" & kunci tombol Hapus
                // dicocokkan lewat ID persis, bukan nama
                activePropertyId={activePropertyId}
                onSwitchProperty={handleSwitchProperty}
                // ── Multi-cabang server-mode (akun riil) — Tambah/Edit/Hapus
                // properti menulis ke tabel `properties` database. Sesi demo:
                // tanpa handler → jalur daftar Pengaturan lokal.
                onServerCreateProperty={
                  isDemoVisitor ? undefined : handleServerCreateProperty
                }
                onServerUpdateProperty={
                  isDemoVisitor ? undefined : handleServerUpdateProperty
                }
                onServerDeleteProperty={
                  isDemoVisitor ? undefined : handleServerDeleteProperty
                }
                onUpdateSettings={updateSettings}
                onThemeChange={handleThemeChange}
                dangerCounts={{
                  rooms: rooms.length,
                  tenants: rooms.filter((r) => r.tenant && r.status !== "kosong").length,
                  invoices: invoices.length,
                  cash: cashEntries.length,
                  tickets: tickets.length,
                }}
                onClearDemo={handleClearDemoData}
                onFactoryReset={handleFactoryReset}
                onApplyTariff={handleApplyTariff}
                invoices={invoices}
                cashEntries={cashEntries}
                onRestoreComplete={() => void refreshDashboard()}
                staffSession={
                  staffSession ? { name: staffSession.name, role: staffSession.role } : null
                }
                onStaffLogout={handleStaffLogout}
                isDemoMode={isDemoVisitor}
              />
            ) : (
              <>
                {/* [1] Banner identitas properti — paling atas, tampil INSTAN
                    (profil dari settings lokal + cloud). Jumlah unit memakai
                    placeholder "···" selama sinkron awal agar tidak flashes 0. */}
                <PropertyBanner
                  profile={settings.propertyProfile}
                  unitCount={isDataLoading ? -1 : rooms.length}
                  onGantiFoto={handleGantiFotoProperti}
                  ownerName={staffSession?.name ?? settings.owner.nama}
                  ownerRole={staffSession ? staffRoleLabel(staffSession.role) : "Owner"}
                  properties={switcherProperties}
                  activePropertyId={activePropertyId}
                  onSelectProperty={staffSession ? undefined : handleSwitchProperty}
                  onKelola={
                    staffSession
                      ? undefined
                      : () => {
                          setView("pengaturan");
                          setSettingsTab("properti-list");
                        }
                  }
                />

                {/* [2] Page heading + aksi */}
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h1 className="ik-head text-lg font-bold tracking-tight text-zinc-900">Denah Kamar</h1>
                    <p className="mt-0.5 text-sm font-medium text-zinc-700">
                      {isTrialMode
                        ? "Ringkasan okupansi & status tagihan · data tersimpan di sesi uji coba ini"
                        : "Ringkasan okupansi & status tagihan · data tersimpan di cloud Supabase"}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {/* Paksa Sinkronkan / Muat Ulang — tarik ulang SELURUH data
                        dari Supabase tanpa reload halaman. Ikon berputar saat
                        berjalan; sukses → indikator sinkron kembali hijau. */}
                    {!isDemoVisitor && (
                      <Button
                        variant="outline"
                        size="icon"
                        onClick={handleForceSync}
                        disabled={forceSyncing}
                        aria-label="Paksa Sinkronkan / Muat Ulang"
                        title="Paksa Sinkronkan / Muat Ulang — tarik ulang seluruh data terbaru dari cloud Supabase"
                        className="h-9 w-9 shrink-0 border-zinc-200 bg-white text-zinc-700 shadow-none hover:bg-zinc-100 disabled:opacity-60"
                      >
                        <RefreshCw
                          className={"size-4" + (forceSyncing ? " animate-spin" : "")}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      </Button>
                    )}
                    {/* Status sinkron cloud — 3 keadaan jujur: hijau (tersinkron
                        + jam), awan berputar (menyinkronkan), merah (gagal).
                        Demo: teks netral — sesi demo memang tidak ke cloud.
                        Trial: teks khusus uji coba (data sesi per perangkat). */}
                    {isDemoVisitor ? (
                      <p className="hidden text-[13px] font-medium text-zinc-700 sm:block">
                        {isTrialMode ? "Mode Uji Coba · data sesi" : "Mode Demo · data simulasi"}
                      </p>
                    ) : (
                      <div className="hidden sm:block">
                        <CloudSyncBadge variant="inline" />
                      </div>
                    )}
                    {canManageRooms && (
                      <Button
                        onClick={() => setAddRoomOpen(true)}
                        variant="outline"
                        className="h-9 border-zinc-200 bg-white px-3 text-[13px] font-semibold text-zinc-800 shadow-none hover:bg-zinc-50"
                      >
                        <Plus className="size-4 text-zinc-700" strokeWidth={2} />
                        Tambah Kamar Baru
                      </Button>
                    )}
                  </div>
                </div>

                {/* [3] Kartu metrik ringkasan — skeleton shimmer saat sinkron awal */}
                {isDataLoading ? (
                  <MetricStripSkeleton />
                ) : (
                  <MetricStrip
                    rooms={effectiveRooms}
                    unit={PROPERTY_TYPE_META[settings.propertyProfile.tipe].unit}
                  />
                )}

                {/* [4] Denah kamar — shell & tab tetap interaktif; kartu data
                    menyusul otomatis saat fetch Supabase selesai (tanpa blocker) */}
                {isDataLoading ? (
                  <RoomMatrixSkeleton />
                ) : (
                  <RoomMatrix
                    rooms={searchedRooms}
                    totalRooms={effectiveRooms.length}
                    activeTab={activeTab}
                    onTabChange={setActiveTab}
                    onSelectRoom={(room) => setSelectedRoomId(room.id)}
                    onManageRoom={(room) => {
                      setManageRoomId(room.id);
                      setManageOpen(true);
                    }}
                    onDeleteRoom={handleRequestDeleteRoom}
                    onCheckinRoom={(room) => openCheckin(room.id)}
                    onRenewRoom={(room) => setRenewCardRoomId(room.id)}
                    onAdRoom={(room) => setAdRoomId(room.id)}
                    canManage={canManageRooms}
                    propertyType={settings.propertyProfile.tipe}
                    onAddRoom={() => setAddRoomOpen(true)}
                  />
                )}
              </>
            )}
          </div>
        </main>

        {/* Bilah navigasi bawah — khusus ponsel (<640px); kontrol atas desktop tidak berubah */}
        <MobileBottomBar
          query={query}
          onQueryChange={setQuery}
          activeStatus={activeTab}
          onStatusChange={(s) => {
            setActiveTab(s);
            if (view !== "denah") setView("denah");
          }}
          onCheckIn={() => openCheckin()}
          canCheckIn={!isPenjaga}
          onOpenMobileNav={() => setMobileOpen(true)}
          propertyType={settings.propertyProfile.tipe}
          theme={settings.theme}
          onThemeChange={handleThemeChange}
          onRefresh={isDemoVisitor ? undefined : () => void handleRefreshCloud()}
          refreshing={refreshingCloud}
          showSuperAdminNav={isSuperAdmin && !isDemoVisitor}
        />

        {/* Banner PWA "Pasang Aplikasi" — bottom sheet ramah jempol, bisa ditutup
            ( disembunyikan di mode demo — tak relevan sebelum membeli & mencegah
            tumpang-tindih dengan DemoConvertBar ) */}
        {!isDemoVisitor && <PwaInstallBanner />}

        {/* Watcher notifikasi pendaftar baru — hanya Super Admin; murni efek
            samping (polling+realtime → toast/suara/badge/PWA), merender null */}
        <LeadsAlertWatcher enabled={isSuperAdmin && !isDemoVisitor} />

        {/* Sticky conversion bar mode demo — tombol memicu modal checkout +
            event custom Meta Pixel ClickCTA_Beli (InitiateCheckout baru saat
            form checkout disubmit — lihat buy-cta.tsx) */}
        {isDemoVisitor && <DemoConvertBar variant={isTrialMode ? "trial" : "demo"} />}
        {isDemoVisitor && <div aria-hidden="true" className="h-16" />}
      </div>

      <RoomDrawer
        room={selectedRoom}
        open={selectedRoomId !== null}
        onOpenChange={(o) => {
          if (!o) setSelectedRoomId(null);
        }}
        onMarkPaid={handleMarkPaid}
        onSendInvoice={handleSendInvoice}
        onCheckIn={(room) => openCheckin(room.id)}
        onCreateAd={(room) => setAdRoomId(room.id)}
        propertyName={property}
        canManage={canManageRooms}
        propertyType={settings.propertyProfile.tipe}
        // Tombol pensil baris Uang Deposit & kartu KTP — paritas dgn Detail
        // Penghuni (menu Penghuni); peran read-only (Penjaga) tak melihatnya.
        onEdit={(room) => setDrawerEditRoomId(room.id)}
        onUploadKtp={handleUploadTenantKtp}
        onDeleteKtp={handleDeleteTenantKtp}
        // Kwitansi terakhir (kartu Kontrak & Deposit) → pratinjau kwitansi
        // yang sama dgn alur perpanjangan — cetak / kirim WA tanpa mencari
        // filter bulan di Tagihan & Invoice (paritas dgn Detail Penghuni).
        invoices={invoices}
        onViewLatestReceipt={(inv) => setRenewReceipt(inv)}
      />

      {/* Edit Data Penghuni — jalur Denah Kamar (dibuka dr tombol deposit) */}
      <TenantEditDialog
        key={`rd-edit-${drawerEditRoomId ?? "none"}`}
        room={drawerEditRoom}
        open={drawerEditRoomId !== null && drawerEditRoom?.tenant != null}
        onOpenChange={(o) => {
          if (!o) setDrawerEditRoomId(null);
        }}
        onSubmit={(room, payload) => handleEditTenant(room, payload)}
      />

      {/* Generator Iklan Kamar Siap Copas ke Sosmed — kamar kosong */}
      <AdGeneratorModal
        room={adRoom}
        open={adRoomId !== null}
        onOpenChange={(o) => {
          if (!o) setAdRoomId(null);
        }}
        propertyName={property}
        ownerWhatsapp={settings.owner.whatsapp}
        facilityCatalog={settings.facilities.unit}
        onAddCustomFacility={handleAddCustomFacility}
        propertyType={settings.propertyProfile.tipe}
      />

      <CheckinModal
        key={`ck-${checkinOpen ? "open" : "closed"}-${checkinPreselect ?? "none"}`}
        open={checkinOpen}
        onOpenChange={setCheckinOpen}
        vacantRooms={vacantRooms}
        preselectRoomId={checkinPreselect}
        onSubmit={handleCheckinSubmit}
        propertyType={settings.propertyProfile.tipe}
      />

      <RoomAddModal
        key={`ra-${addRoomOpen}`}
        open={addRoomOpen}
        onOpenChange={setAddRoomOpen}
        allRooms={rooms}
        onAdd={handleAddRooms}
        facilityCatalog={settings.facilities.unit}
        onAddCustomFacility={handleAddCustomFacility}
        onRemoveCustomFacility={handleRemoveCustomFacility}
      />

      <RoomManageModal
        key={`rm-${manageRoomId ?? "none"}-${manageOpen}`}
        room={manageRoom}
        open={manageOpen}
        onOpenChange={setManageOpen}
        allRooms={rooms}
        onSave={handleUpdateRoom}
        onDelete={handleDeleteRoom}
        facilityCatalog={settings.facilities.unit}
        onAddCustomFacility={handleAddCustomFacility}
        onRemoveCustomFacility={handleRemoveCustomFacility}
      />

      {/* Perpanjang Sewa — aksi cepat menu kebab kartu Denah Kamar. Modal
          otomatis menampilkan nama penyewa, nomor kamar, tarif & tanggal
          berakhir kontrak aktif; opsi durasi +1/+2/+3/+6/+12 bulan + ATUR
          BEBAS (durasi kustom bulan/hari dgn kalkulasi dua arah — input
          durasi → tanggal terisi otomatis, edit datepicker → durasi dihitung
          mundur; ringkasan realtime). Simpan → PATCH /api/tenants (akun
          riil) atau state demo lokal → contract_end_date terbarui & denah
          berubah REALTIME tanpa reload (updateRooms → useEffectiveRooms
          menghitung ulang status kartu, statistik & tab filter). */}
      <RenewDialog
        key={`renew-card-${renewCardRoomId ?? "none"}`}
        room={renewCardRoom}
        open={renewCardRoomId !== null && renewCardRoom?.tenant != null}
        onOpenChange={(o) => {
          if (!o) setRenewCardRoomId(null);
        }}
        onSubmit={(room, end, dur) => handleRenew(room, end, dur)}
      />

      {/* ── Kwitansi Lunas Perpanjangan Sewa ─────────────────────────────────
          Langsung terbuka setelah "Simpan Perpanjangan" sukses (backend WAJIB
          menerbitkan invoice Lunas utk periode baru; demo memirror perilaku
          itu). Pemilik langsung mencetak / menyimpan PDF atau mengirim
          kwitansi via WA — tanpa berpindah ke Tagihan & Invoice. */}
      <ReceiptPreviewModal
        invoice={renewReceipt}
        open={renewReceipt !== null}
        onOpenChange={(o) => {
          if (!o) setRenewReceipt(null);
        }}
        propertyName={property}
        ownerName={settings.owner.nama}
        context={renewReceipt ? waBillingContext(renewReceipt) : null}
        // EDIT KWITANSI dari pratinjau — kwitansi, tabel & Buku Kas ikut segar
        onSaved={(inv, cash) => {
          setRenewReceipt(inv);
          handleKwitansiUpdated(inv, cash);
        }}
      />

      {/* Kebab delete confirmation */}
      <AlertDialog
        open={confirmDeleteRoom !== null}
        onOpenChange={(o) => {
          if (!o) setConfirmDeleteRoom(null);
        }}
      >
        <AlertDialogContent className="sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[15px]">
              Hapus Kamar {confirmDeleteRoom ? roomNomor(confirmDeleteRoom) : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[12.5px] leading-5">
              Kamar {confirmDeleteRoom ? roomNomor(confirmDeleteRoom) : ""} — {confirmDeleteRoom?.type} ({formatIDR(
                confirmDeleteRoom?.price ?? 0
              )}
              /bln) akan dihapus permanen dari denah beserta tagihannya. Riwayat transaksi kas tetap
              tersimpan di UnitKu. Tindakan ini tidak dapat dibatalkan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-9 border-zinc-200 bg-white text-[13px] text-zinc-700 shadow-none hover:bg-zinc-100">
              Batal
            </AlertDialogCancel>
            <AlertDialogAction
              className="h-9 bg-red-600 text-[13px] font-semibold text-white shadow-none hover:bg-red-700"
              onClick={() => {
                if (confirmDeleteRoom) handleDeleteRoom(confirmDeleteRoom);
                setConfirmDeleteRoom(null);
              }}
            >
              Ya, Hapus Kamar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── DECOUPLED BILLING — konfirmasi Perpanjang Masa Kontrak ──────────
          Muncul setelah "Tandai Lunas" bila tagihan berikutnya (hasil maju 1
          siklus) melewati akhir masa kontrak. Opsional: pemilik boleh memilih
          "Nanti" — status tagihan tetap sehat, kontrak tidak berubah diam-
          diam. Kontrak diperpanjang = masa komitmen mengikuti sewa terbayar. */}
      <AlertDialog
        open={billingExtend !== null}
        onOpenChange={(o) => {
          if (!o) setBillingExtend(null);
        }}
      >
        <AlertDialogContent className="sm:max-w-[430px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[15px]">
              Perpanjang Masa Kontrak?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[12.5px] leading-5">
              Pembayaran Kamar {billingExtend?.roomLabel} ({billingExtend?.tenantName}) tercatat —
              tagihan berikutnya jatuh tempo{" "}
              <span className="font-bold text-zinc-800">{billingExtend?.newEndLabel}</span>, melewati
              akhir masa kontrak saat ini (
              <span className="tabular-nums">{billingExtend?.contractEndLabel}</span>).
              Perpanjang masa kontrak hingga {billingExtend?.newEndLabel} agar sejajar dengan
              siklus tagihan yang sudah dibayar?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-9 border-zinc-200 bg-white text-[13px] text-zinc-700 shadow-none hover:bg-zinc-100">
              Nanti
            </AlertDialogCancel>
            <AlertDialogAction
              className="h-9 bg-zinc-900 text-[13px] font-semibold text-white shadow-none hover:bg-zinc-800"
              onClick={confirmBillingExtend}
            >
              Perpanjang Kontrak
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ── Banner fallback offline (database tak terjangkau → data kosong, tanpa dummy)

function OfflineBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5">
      <p className="flex min-w-0 items-start gap-2 text-[12.5px] font-medium leading-4 text-amber-800">
        <CloudOff className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span>
          Mode offline — database tidak terjangkau, data TIDAK dimuat dari server.
          Perangkat ini menampilkan data kosong (bukan data Anda); perubahan apapun
          belum tersimpan ke cloud.
        </span>
      </p>
      <Button
        variant="outline"
        onClick={onRetry}
        className="h-8 shrink-0 gap-1.5 border-amber-300 bg-white px-2.5 text-[12.5px] font-semibold text-amber-800 shadow-none hover:bg-amber-100"
      >
        <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        Coba Sambungkan Ulang
      </Button>
    </div>
  );
}

// ── Banner Mode Demo Interaktif (sesi demo dari CTA landing /demo) ───────────
// Sticky di atas konten main — selalu terlihat pengunjung mencoba demo, dengan
// CTA konversi "Beli Lisensi Rp 399rb" (modal checkout, komponen BuyCta) dan
// tombol kecil "Reset Data Demo" untuk mengembalikan data simulasi ke awal.

function DemoBanner({ onReset }: { onReset: () => void }) {
  const [hidden, setHidden] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  if (hidden) return null;
  return (
    <div
      role="status"
      aria-label="Banner Mode Demo Interaktif"
      className="sticky top-0 z-30 -mx-3.5 -mt-4 border-b border-emerald-200 bg-emerald-50/95 px-3.5 py-2.5 shadow-[0_1px_3px_rgba(5,150,105,0.10)] backdrop-blur lg:-mx-6 lg:px-6"
    >
      <div className="mx-auto flex max-w-[1440px] flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex min-w-0 items-start gap-2 text-[12.5px] leading-snug text-emerald-900">
          <Info
            className="mt-0.5 size-4 shrink-0 text-emerald-600"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>
            <span className="font-bold">Mode Demo Interaktif</span> — Anda sedang mencoba
            fitur UnitKu dengan data simulasi. Bebas klik denah kamar, lihat status sewa,
            dan coba kirim tagihan WhatsApp.
          </span>
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:pl-3">
          <BuyCta
            label="Beli Lisensi Rp 399rb"
            className="h-9 min-h-0 whitespace-nowrap rounded-lg px-3.5 py-0 text-[12.5px] font-bold sm:text-[13px]"
          />
          <Button
            variant="outline"
            onClick={() => setConfirmReset(true)}
            className="h-9 gap-1.5 rounded-lg border-emerald-300 bg-white/70 px-2.5 text-[12px] font-semibold text-emerald-800 shadow-none hover:bg-emerald-100"
          >
            <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Reset Data Demo
          </Button>
          <button
            type="button"
            onClick={() => setHidden(true)}
            aria-label="Tutup banner demo"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-emerald-700 transition-colors hover:bg-emerald-100 hover:text-emerald-900"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent className="max-w-md rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-left text-base font-bold text-zinc-900">
              Reset data demo?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-left text-[13px] leading-relaxed text-zinc-600">
              Seluruh perubahan simulasi (penghuni, tagihan, buku kas, komplain) dihapus
              dan data kembali ke kondisi awal — 12 kamar lengkap dengan penghuni contoh.
              Data asli Anda tidak terpengaruh.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-9 text-[13px]">Batal</AlertDialogCancel>
            <AlertDialogAction
              onClick={onReset}
              className="h-9 bg-orange-600 text-[13px] font-semibold hover:bg-orange-700"
            >
              <RotateCcw className="size-4" strokeWidth={1.75} aria-hidden="true" />
              Ya, Reset Data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
