import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { CommonModule, DatePipe, DecimalPipe } from '@angular/common';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { DailyReportService, DayReport } from '../../core/services/daily-report.service';
import { AuditLogService, AuditLog } from '../../core/services/audit-log.service';
import { BuyerService } from '../../core/services/buyer.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from 'src/app/core/services/auth.service';
import { LocationService } from 'src/app/features/location/location.service';

@Component({
  selector: 'app-daily-report',
  standalone: true,
  imports: [CommonModule, IonContent, DatePipe, DecimalPipe, FormsModule],
  templateUrl: './daily-report.page.html',
})
export class DailyReportPage implements OnInit {
  private readonly reportService = inject(DailyReportService);
  private readonly auditService = inject(AuditLogService);
  private readonly buyerService = inject(BuyerService);
  private readonly auth = inject(AuthService);
  private readonly locationService = inject(LocationService);
  private auditSub: any = null;
  users = this.auth.users;

  report = signal<any>(null);
  history = signal<DayReport[]>([]);
  monthReport = signal<any>(null);
  auditLogs = signal<AuditLog[]>([]);
  loading = signal(true);
  filter = signal<'week'|'month'|'30days'|'all'>('week');
  selectedDay = signal<DayReport | null>(null);
  // NEW: Location filter for Jos / Bauchi
  selectedCategory = signal<string>('All'); // All | Sales | Expenses | Operations | People
  selectedAction = signal<string>('All'); // All | CREATE | UPDATE | DELETE | PAYMENT | DEDUCT | LOGIN
  selectedDate = signal<string>('All'); // All | Today | Week | Month
  auditSearch = signal<string>('');

  //pagination
  auditPage = signal (1);
  auditPageSize = 15;

  selectedLocation = signal<string>('All');
  locations = signal<string[]>(['All']);

  totalDebt = signal(0);
  buyers = toSignal(this.buyerService.getAll(), { initialValue: [] as any[] });
  isSuperAdmin = this.auth.isOwner;
  debtBuyers = computed(() => this.buyers().filter((b: any) => Number(b.balance || 0) > 0));
  historyTitle = computed(() => {
    switch(this.filter()) {
      case 'week': return 'Audit History - Weekly (Last 7 Days)';
      case 'month': return 'Audit History - Monthly (This Month)';
      case '30days': return 'Audit History - Last 30 Days';
      case 'all': return 'Audit History - All Time';
      default: return 'Audit History';
    }
  });
  filteredHistory = computed(() => {
    const all = this.history();
    if (this.filter() === 'week') return all.slice(0, 7);
    if (this.filter() === 'month') {
      const monthStr = new Date().toISOString().substring(0,7);
      return all.filter(r => r.date.startsWith(monthStr));
    }
    if (this.filter() === '30days') return all.slice(0, 30);
    return all;
  });
  totalDebtComputed = computed(() => this.debtBuyers().reduce((s: number, b: any) => s + Number(b.balance || 0), 0));

  async ngOnInit() {
    await this.loadLocations();
    this.load();
    this.subscribeAudit();
  }

  // async loadLocations() {
  //   try {
  //     const locs = await this.locationService.getAll();
  //     const names = (locs as any[]).map((l: any) => l.name).filter(Boolean);
  //     // All + real locations from DB, no hard-coded Jos/Bauchi
  //     this.locations.set(['All', ...names]);
  //     // If current selected location was deleted, reset to All
  //     if (this.selectedLocation() !== 'All' && !names.includes(this.selectedLocation())) {
  //       this.selectedLocation.set('All');
  //     }
  //   } catch {
  //     this.locations.set(['All']);
  //   }
  // }
  async loadLocations() {
    const locs = await this.locationService.getAll();
    const names = locs.map(l => l.name).filter(Boolean);
    this.locations.set(['All', ...names]);
  }
  // FIX: Subscribe, don't take(1) - keeps listening, never empty
  subscribeAudit() {
    this.auditSub?.unsubscribe?.();
    this.auditSub = this.auditService.getByLocation(this.selectedLocation()).subscribe((audit: any[]) => {
      const cleanLogs = (audit as any[]).filter(a => {
        if (!a.description) return false;
        const desc = a.description.trim();
        return desc !== '' && desc !== '-' && desc.length > 2;
        // return desc !== '' && desc !== '-' && desc !== '--' && desc.length > 2;
      });
      this.auditLogs.set(cleanLogs.slice(0, 100));

    });
  }
  filteredAuditLogs = computed(() => {
    let logs = this.auditLogs();
    // Category
    const cat = this.selectedCategory();
    if (cat !== 'All') {
      const map: any = {
        Sales: ['mineralSales', 'buyerLedger', 'companyRevenue', 'buyers'],
        Expenses: ['companyExpenses'],
        Operations: ['materialIntakes', 'mineralProcessing', 'customerSettlements', 'customerPayments', 'mineralInventory', 'inventoryTransactions'],
        People: ['users', 'staff', 'staffPayments'],
      };
      logs = logs.filter(l => map[cat]?.includes(l.collection));
    }
    // Action
    if (this.selectedAction() !== 'All') {
      logs = logs.filter(l => l.action === this.selectedAction());
    }
    // Date
    const d = this.selectedDate();
    if (d !== 'All') {
      const now = new Date();
      logs = logs.filter(l => {
        const dt = new Date(l.createdAt);
        if (d === 'Today') return dt.toDateString() === now.toDateString();
        if (d === 'Week') return (now.getTime() - dt.getTime()) < 7 * 24 * 60 * 60 * 1000;
        if (d === 'Month') return dt.getMonth() === now.getMonth() && dt.getFullYear() === now.getFullYear();
        return true;
      });
    }
    // Search - staff REAL name + description + action + details
    const s = this.auditSearch().trim().toLowerCase();
    if (s) {
      logs = logs.filter(l => {
        const realName = this.getStaffName(l.userEmail).toLowerCase(); // e.g. Comfort Simi
        const emailPrefix = l.userEmail?.split('@')[0].toLowerCase() || '';
        return (
          l.description?.toLowerCase().includes(s) ||
          realName.includes(s) ||
          emailPrefix.includes(s) ||
          l.userEmail?.toLowerCase().includes(s) ||
          l.staffName?.toLowerCase().includes(s) ||
          l.collection?.toLowerCase().includes(s) ||
          l.action?.toLowerCase().includes(s)
        );
      });
    }
    return logs;
  });

  totalAuditPages = computed(() => Math.max(1, Math.ceil(
    this.filteredAuditLogs().length / this.auditPageSize)));
  paginatedAuditLogs = computed(() => {
    const start = (this.auditPage() - 1) * this.auditPageSize;
    return this.filteredAuditLogs().slice(start, start + this.auditPageSize);
  });

  //Reset to page 1 whenever any filter changes
  onAuditFilterChange() { this.auditPage.set(1);}
  nextAuditPage() {
    if (this.auditPage() < this.totalAuditPages()) this.auditPage.update(p => p + 1);
  }
  prevAuditPage() {
    if (this.auditPage() > 1) this.auditPage.update(p => p - 1);
  }

  onLocationChange(loc: string) {
    this.selectedLocation.set(loc);
    this.auditPage.set(1);
    this.subscribeAudit();
    this.load();
  }

  // FIX: Works with both SQLite string AND Firebase Timestamp
  formatAuditDate(createdAt: any): string {
    if (!createdAt) return '';
    if (typeof createdAt === 'string') return new Date(createdAt).toLocaleString();
    if (createdAt?.toDate) return createdAt.toDate().toLocaleString();
    if (createdAt?.seconds) return new Date(createdAt.seconds * 1000).toLocaleString();
    return new Date(createdAt).toLocaleString();
  }

  async load() {
    this.loading.set(true);
    try {
      const historyData = await this.reportService.getHistory(90);
      const todayStr = new Date().toISOString().split('T')[0];
      const monthStr = new Date().toISOString().substring(0,7);
      this.report.set(historyData.find(r => r.date === todayStr) || historyData[0] || null);
      this.history.set(historyData);
      this.monthReport.set({
        date: monthStr,
        intakeKg: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.intakeKg,0),
        processedKg: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.processedKg,0),
        salesKg: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.salesKg,0),
        salesNaira: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.salesNaira,0),
        expenseNaira: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.expenseNaira,0),
        profit: historyData.filter(r => r.date.startsWith(monthStr)).reduce((s,r) => s+r.profit,0),
        lossFlag: false,
        salesDetails: []
      });
      const debt = await this.buyerService.getTotalDebt().catch(() => 0);
      this.totalDebt.set(debt);
    } finally { this.loading.set(false); }
  }

  viewDay(day: DayReport) { this.selectedDay.set(day); }
  closeDay() { this.selectedDay.set(null); }
  deleting = signal(false);
  async deleteAllAudit() {
    if (!this.isSuperAdmin()) return;
    if (!confirm('Delete ALL audit logs? This cannot be undone.')) return;
    if (!confirm('Final confirmation: Really delete everything?')) return;
    this.deleting.set(true);
    try { await this.auditService.deleteAll(); } finally { this.deleting.set(false); }
  }
  async clearOldAudit() {
    if (!this.isSuperAdmin()) return;
    if (!confirm('Clear audit logs older than 30 days?')) return;
    this.deleting.set(true);
    try { await this.auditService.deleteOlderThan(30); } finally { this.deleting.set(false); }
  }
  getStaffInfo(email?: string): { name: string, email: string } {
    if (!email) return { name: '-', email: '' };
    let realEmail = email;
    const lower = email.toLowerCase().trim();
    if (lower === 'system' || lower === 'unknown') {
      realEmail = this.auth.user()?.email || '';
      if (!realEmail) {
        const all = (this.users() as any[]) || [];
        const owner = all.find((x: any) => x.role === 'owner');
        if (owner) realEmail = owner.email;
      }
    }
    if (!realEmail) return { name: 'Staff', email: '' };
    const allUsers = (this.users() as any[]) || [];
    const u = allUsers.find((x: any) => x.email === realEmail);
    const name = u?.fullName || u?.displayName || u?.name || realEmail.split('@')[0].replace(/[._]/g, ' ').split(' ').map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ').substring(0, 20);
    return { name, email: realEmail };
  }
  getStaffName(email?: string): string { return this.getStaffInfo(email).name; }
}
