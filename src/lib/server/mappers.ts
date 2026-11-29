// ─────────────────────────────────────────────────────────────────────────────
// UnitKu — Mapper Prisma → bentuk data klien (src/lib/kost-*.ts)
//
// Route handlers menyimpan data dalam bentuk relasional (DateTime, InvoiceLine,
// tenant terpisah) lalu memetakannya kembali ke bentuk yang sama persis dengan
// tipe UI (label tanggal Indonesia, tenant/invoice/contract menempel di Room,
// dst.) — sehingga komponen frontend tidak perlu berubah.
// ─────────────────────────────────────────────────────────────────────────────

import { dateToLabel, MONTH_NAMES, type Room as ClientRoom, type Tenant as ClientTenant } from "@/lib/kost-data";
import { dateSortFromLabel } from "@/lib/kost-cashflow";
import { cyclePeriodLabel, multiMonthOfLabel } from "@/lib/kost-invoices";
import type { Invoice as ClientInvoice, InvoiceStatus, InvoiceLine as ClientInvoiceLine } from "@/lib/kost-invoices";
import type { CashEntry as ClientCashEntry } from "@/lib/kost-cashflow";
import type { Ticket as ClientTicket, TicketContact } from "@/lib/ticket-data";
import type { StaffAccessMember, StaffAccessRole } from "@/lib/staff-access";
import type { Announcement as ClientAnnouncement, AnnouncementKategori } from "@/lib/announcement-data";
import type { Announcement, CashEntry, Invoice, InvoiceLine, Property, Room, StaffMember, Tenant, Ticket } from "@prisma/client";

// ── Invoice ──────────────────────────────────────────────────────────────────

export function toClientInvoiceLine(line: InvoiceLine): ClientInvoiceLine {
  return { label: line.label, amount: line.amount };
}

/**
 * Siklus penghuni kamar utk label periode sadar-siklus kwitansi — hari siklus
 * diambil dari ANCHOR TAGIHAN (nextBillingDate — hari tempo siklus berulang)
 * lalu fallback tanggal masuk penyewa/ kontrak. Memakai nextBillingDate
 * menjamin ujung periode kwitansi = "Tagihan Berikutnya − 1 hari" 100%
 * sinkron dgn kartu kontrak, termasuk kamar yang hari siklusnya disetel
 * berbeda dari tanggal masuknya. null = tanpa anchor valid (tanggal 1 atau
 * data lama) → label kalender tersimpan dipakai.
 */
export function invoiceCycleOfRoom(room: {
  nextBillingDate: Date | null;
  contractDuration: string | null;
  tenant?: { moveInAt: Date | null } | null;
}): { day: number; duration: string | null } | null {
  const day =
    room.nextBillingDate?.getDate() ??
    room.tenant?.moveInAt?.getDate() ??
    0;
  if (!day || day <= 1) return null;
  return { day, duration: room.contractDuration };
}

export function toClientInvoice(
  invoice: Invoice & { lines?: InvoiceLine[] },
  // Nomor kamar murni (tanpa suffix) — di-resolve route dari kolom rooms.nomor
  // agar UI menampilkan "Kamar A-1", bukan kunci internal rooms.id
  roomNomor?: string | null,
  // ── Siklus penghuni (tanggal masuk) — SINKRON LABEL PERIODE DGN KONTRAK ──
  // Bila dikirim, periodLabel dihitung ulang SAAT BACA mengikuti tanggal
  // siklus masuk penghuni (mis. masuk 25 Okt + siklus Des 2026 → "25 Des
  // 2026 – 24 Jan 2027"; ujungnya sinkron dgn "Tagihan Berikutnya: 25 Jan
  // 2027"). Tanpa itu → label kalender tersimpan dipakai apa adanya.
  cycle?: { day: number; duration: string | null } | null,
): ClientInvoice {
  const dailyStay =
    invoice.nights != null && invoice.checkIn != null && invoice.checkOut != null;
  // Kwitansi MULTI-BULAN ("Sewa Kamar (3 Bulan)") menyimpan label rentang
  // siklus lengkap ("28 Nov 2026 – 27 Feb 2027") saat dibuat — jangan dihitung
  // ulang dgn formula SATU siklus (yang akan menyusutkannya jadi 1 bulan).
  const multiMonth = (invoice.lines ?? []).some((l) => multiMonthOfLabel(l.label) > 0);
  const periodLabel =
    !dailyStay && !multiMonth && cycle && cycle.day > 1
      ? cyclePeriodLabel(invoice.periodKey, cycle.day, cycle.duration)
      : invoice.periodLabel;
  return {
    id: invoice.id,
    roomId: invoice.roomId,
    // Fallback id menjaga kompatibilitas data lama (id = nomornya sendiri)
    roomNomor: (roomNomor ?? "").trim() || undefined,
    tenantName: invoice.tenantName,
    tenantPhone: invoice.tenantPhone,
    roomType: invoice.roomType ?? "",
    periodLabel,
    periodKey: invoice.periodKey,
    dueDate: invoice.dueDate ? dateToLabel(invoice.dueDate) : "",
    lines: (invoice.lines ?? []).map(toClientInvoiceLine),
    total: invoice.total,
    status: invoice.status as InvoiceStatus,
    dayOffset: invoice.dayOffset ?? undefined,
    paidAt: invoice.paidAt ? dateToLabel(invoice.paidAt) : undefined,
    // Sortable "Kwitansi Terakhir" — prioritas tanggal pembayaran RIIL (paidAt
    // DESC, yyyyMMdd) lalu tanggal terbit (createdAt DESC): pemilihan kwitansi
    // tidak lagi bergantung urutan periode bulan yang bisa dipengaruhi data
    // backfill salah (#INV-…-SYNC melewati kontrak).
    paidAtSort: invoice.paidAt ? dateSortFromLabel(dateToLabel(invoice.paidAt)) : undefined,
    createdAtISO: invoice.createdAt.toISOString(),
    // Sewa harian (Villa/Homestay) — rentang menginap & durasi utk kwitansi WA
    checkIn: invoice.checkIn ? dateToLabel(invoice.checkIn) : undefined,
    checkOut: invoice.checkOut ? dateToLabel(invoice.checkOut) : undefined,
    nights: invoice.nights ?? undefined,
  };
}

// ── Room (+ tenant & invoice ringkas menempel, bentuk UI) ────────────────────

/** "Sewa Sep 2026" — label ringkas kamar dari periodKey "2026-09" */
function sewaLabelFromPeriodKey(periodKey: string): string {
  const [y, m] = periodKey.split("-");
  const idx = Number(m) - 1;
  return `Sewa ${MONTH_NAMES[idx] ?? ""} ${y}`;
}

function tenantToClient(tenant: Tenant): ClientTenant {
  return {
    // id Prisma — dipakai filter target pengumuman "Khusus Penyewa" di portal
    // (mock dataset tanpa id tetap aman: field opsional di tipe klien).
    id: tenant.id,
    name: tenant.name,
    phone: tenant.phone,
    moveInDate: tenant.moveInAt ? dateToLabel(tenant.moveInAt) : "—",
    emergencyContact: {
      name: tenant.emergencyName ?? "—",
      phone: tenant.emergencyPhone ?? "—",
    },
    portalToken: tenant.portalToken,
    // Profil lengkap (modal "Edit Data Penghuni") — opsional, aman utk data lama
    ...(tenant.occupation ? { occupation: tenant.occupation } : {}),
    ...(tenant.maritalStatus ? { maritalStatus: tenant.maritalStatus } : {}),
    ...(tenant.guardianName ? { guardianName: tenant.guardianName } : {}),
    ...(tenant.addressKtp ? { addressKtp: tenant.addressKtp } : {}),
    ...(tenant.ktpImage ? { ktpImage: tenant.ktpImage } : {}),
    ...(tenant.notes ? { notes: tenant.notes } : {}),
    ...(() => {
      // Kolom kustom JSONB [{ label, value }] — sanitasi defensif bentuk apa pun
      if (!Array.isArray(tenant.customFields)) return {};
      const fields = (tenant.customFields as unknown[])
        .map((f) => {
          if (typeof f !== "object" || f === null) return null;
          const rec = f as Record<string, unknown>;
          const label = typeof rec.label === "string" ? rec.label : "";
          const value = typeof rec.value === "string" ? rec.value : "";
          return label ? { label, value } : null;
        })
        .filter((f): f is { label: string; value: string } => f !== null);
      return fields.length > 0 ? { customFields: fields } : {};
    })(),
  };
}

export function toClientRoom(
  room: Room & {
    tenant?: Tenant | null;
    invoices?: Invoice[];
  },
): ClientRoom {
  // Invoice terbaru (periodKey terbesar) menempel di kamar — pill status & tempo
  const latest =
    (room.invoices ?? [])
      .slice()
      .sort((a, b) => b.periodKey.localeCompare(a.periodKey))[0] ?? null;

  return {
    id: room.id,
    // Nomor tampilan murni (tanpa suffix "(n)") — id hanyalah kunci internal
    nomor: room.nomor?.trim() || room.id,
    floor: room.floor,
    type: room.type,
    price: room.price,
    status: room.status as ClientRoom["status"],
    facilities: (room.facilities as string[] | null) ?? undefined,
    operational: (room.operational ?? "siap") as ClientRoom["operational"],
    tenant: room.tenant ? tenantToClient(room.tenant) : undefined,
    // Tanggal jatuh tempo tagihan berikutnya (siklus pembayaran) — terpisah
    // dari kontrak; null = data lama (klien fallback ke contract.endDate)
    nextBillingDate: room.nextBillingDate ? dateToLabel(room.nextBillingDate) : undefined,
    invoice: latest
      ? {
          amount: latest.total,
          periodLabel: sewaLabelFromPeriodKey(latest.periodKey),
          dueLabel: latest.dueDate
            ? `Tempo: ${dateToLabel(latest.dueDate).replace(/\s\d{4}$/, "")}`
            : "Tempo: —",
          dayOffset: latest.dayOffset ?? undefined,
        }
      : undefined,
    contract:
      room.contractStart || room.contractDuration
        ? {
            duration: (room.contractDuration ?? "Bulanan") as NonNullable<
              ClientRoom["contract"]
            >["duration"],
            startDate: room.contractStart ? dateToLabel(room.contractStart) : "",
            endDate: room.contractEnd ? dateToLabel(room.contractEnd) : undefined,
            deposit: room.deposit,
            depositHeld: room.depositHeld,
            // Status eksplisit (Ditahan/Dikembalikan/Dipotong) — null = data
            // lama, UI derive dari depositHeld (depositStatusOf).
            depositStatus: (room.depositStatus ?? undefined) as
              NonNullable<ClientRoom["contract"]>["depositStatus"],
          }
        : undefined,
  };
}

// ── Buku Kas ─────────────────────────────────────────────────────────────────

export function toClientCashEntry(entry: CashEntry): ClientCashEntry {
  return {
    id: entry.id,
    dateLabel: entry.dateLabel,
    dateSort: entry.dateSort,
    type: entry.type as ClientCashEntry["type"],
    category: entry.category,
    description: entry.description,
    amount: entry.amount,
    source: entry.source || undefined,
    attachment: entry.attachment ?? undefined,
  };
}

// ── Tiket Komplain & Pemeliharaan ───────────────────────────────────────

export function toClientTicket(
  t: Ticket,
  // Nomor kamar murni (tanpa suffix) utk label "Kamar …" di panel komplain
  roomNomor?: string | null,
): ClientTicket {
  const teknisi: TicketContact | undefined =
    t.teknisiName && t.teknisiPhone
      ? { name: t.teknisiName, phone: t.teknisiPhone }
      : t.teknisiName
        ? { name: t.teknisiName, phone: "" }
        : undefined;

  return {
    id: t.id,
    ...(t.roomId ? { roomId: t.roomId } : {}),
    roomNomor: (roomNomor ?? "").trim() || undefined,
    ...(t.lokasi ? { lokasi: t.lokasi } : {}),
    sumber: t.sumber as ClientTicket["sumber"],
    judul: t.judul,
    urgensi: t.urgensi as ClientTicket["urgensi"],
    reporterName: t.reporterName,
    reporterPhone: t.reporterPhone,
    kategori: t.kategori as ClientTicket["kategori"],
    deskripsi: t.deskripsi,
    photos: Array.isArray(t.photos) ? (t.photos as string[]) : [],
    status: t.status as ClientTicket["status"],
    reportedLabel: t.reportedLabel,
    reportedSort: Number(t.reportedSort),
    ...(teknisi ? { teknisi } : {}),
    ...(t.selesaiLabel ? { selesaiLabel: t.selesaiLabel } : {}),
  };
}

// ── Pengumuman (Pengumuman & Broadcast — Portal Penyewa) ────────────────────

export function toClientAnnouncement(a: Announcement): ClientAnnouncement {
  return {
    id: a.id,
    judul: a.judul,
    kategori: a.kategori as AnnouncementKategori,
    targetFloor: a.targetFloor,
    // Target penyewa spesifik ("Khusus Penyewa") — null = ALL
    targetTenantId: a.targetTenantId,
    isi: a.isi,
    tanggalMulai: a.tanggalMulai,
    tanggalBerakhir: a.tanggalBerakhir,
    aktif: a.aktif,
    createdAtLabel: a.createdAtLabel,
    createdAtSort: Number(a.createdAtSort),
  };
}

// ── Staf ─────────────────────────────────────────────────────────────────────

export function toClientStaff(member: StaffMember): StaffAccessMember {
  return {
    id: member.id,
    propertyId: member.propertyId ?? "",
    name: member.name,
    phone: member.phone,
    role: member.role as StaffAccessRole,
    accessToken: member.accessToken,
    accessPin: member.accessPin,
    isActive: member.isActive,
    createdAt: member.createdAt.toISOString(),
  };
}

/** Staf tanpa PIN — aman dikirim saat verifikasi token (sebelum PIN cocok) */
export function toClientStaffSafe(member: StaffMember): Omit<StaffAccessMember, "accessPin"> {
  const { accessPin: _pin, ...rest } = toClientStaff(member);
  return rest;
}

// ── Properti ─────────────────────────────────────────────────────────────────

export interface ClientProperty {
  id: string;
  name: string;
  tipe: string;
  alamat: string | null;
  fotoUrl: string | null;
  bankName: string | null;
  bankAccountNo: string | null;
  bankAccountName: string | null;
  qrisImageUrl: string | null;
  qrisNmid: string | null;
}

export function toClientProperty(property: Property): ClientProperty {
  return {
    id: property.id,
    name: property.name,
    tipe: property.tipe,
    alamat: property.alamat,
    fotoUrl: property.fotoUrl,
    bankName: property.bankName,
    bankAccountNo: property.bankAccountNo,
    bankAccountName: property.bankAccountName,
    qrisImageUrl: property.qrisImageUrl,
    qrisNmid: property.qrisNmid,
  };
}

/**
 * Properti aktif kini di-resolve per-owner (isolasi multi-tenant):
 * lihat getActiveOwnedProperty / requireActiveProperty di src/lib/auth/ownership.ts
 */
