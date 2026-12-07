import { Component, OnInit, computed, signal, inject } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { Router, ActivatedRoute } from '@angular/router';
import { Customer } from './customer.model';
import { CustomerService } from './customer.service';
import { DatabaseService } from '../../core/services/database.service';
import { SyncService } from '../../core/services/sync.service';
import { MatDialog } from '@angular/material/dialog';
import { CustomerFormComponent } from './customer-form/customer-form.component';

type Grade = 'low' | 'medium' | 'high';
type Ranking = 'quantity' | 'avgGrade' | 'value' | 'paid' | 'balance' | 'deliveries';

interface EnhancedCustomer extends Customer {
  deliveries: number;
  totalQty: number;
  avgGradeScore: number;
  avgGradeLabel: Grade;
  gradeConsistency: number;
  lastDeliveryAt: string;
  frequencyDays: number;
  trend: 'increasing' | 'decreasing' | 'inactive' | 'stable';
  minerals: string[];
  valueByMineral: Record<string, number>;
  sources: string[];
  sourceKg: number;
  sourceValue: number;
}

@Component({
  selector: 'app-customers',
  standalone: true,
  imports: [CommonModule, FormsModule, IonicModule, DecimalPipe],
  templateUrl: './customers.page.html',
})
export class CustomersPage implements OnInit {
  private readonly customerService = inject(CustomerService);
  private readonly db = inject(DatabaseService);
  private readonly sync = inject(SyncService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly dialog = inject(MatDialog);

  customers = signal<Customer[]>([]);
  settlements = signal<any[]>([]);
  payments = signal<any[]>([]);

  searchTerm = signal('');
  mineralFilter = signal<string>('all');
  gradeFilter = signal<string>('all');
  sourceFilter = signal<string>('all');
  dateFrom = signal<string>('');
  dateTo = signal<string>('');
  rankingBy = signal<Ranking>('quantity');
  showAnalytics = signal(false);
  isRefreshing = signal(false);

  // ===== PAGINATION =====
  currentPage = signal(1);
  pageSize = 10;

  allMinerals = signal<string[]>([]);
  allSources = signal<string[]>([]);
  allGrades: Grade[] = ['low', 'medium', 'high'];

  activeCard = signal(0);
  readonly cardIndexes = [0, 1, 2, 3, 4];

  private cardStep(el: HTMLElement): number {
    const first = el.children[0] as HTMLElement;
    return first.offsetWidth + 10;
  }

  onCardScroll(el: HTMLElement) {
    this.activeCard.set(Math.round(el.scrollLeft / this.cardStep(el)));
  }

  scrollCards(el: HTMLElement, dir: 1 | -1) {
    el.scrollBy({ left: dir * this.cardStep(el), behavior: 'smooth' });
  }

  goToCard(el: HTMLElement, i: number) {
    el.scrollTo({ left: i * this.cardStep(el), behavior: 'smooth' });
  }

  clearSourceFilter() { this.sourceFilter.set('all'); this.resetPage(); }

  enhancedCustomers = computed<EnhancedCustomer[]>(() => {
    const custs = this.customers();
    const setts = this.settlements();
    const term = this.searchTerm().toLowerCase();
    const mFilter = this.mineralFilter();
    const gFilter = this.gradeFilter();
    const sFilter = this.sourceFilter();
    const from = this.dateFrom() ? new Date(this.dateFrom()) : null;
    const to = this.dateTo() ? new Date(this.dateTo()) : null;

    const map = new Map<string, EnhancedCustomer>();
    for (const c of custs) {
      map.set(c.id, {
        ...c,
        deliveries: 0,
        totalQty: c.totalBoughtKg || 0,
        avgGradeScore: 0,
        avgGradeLabel: 'medium' as Grade,
        gradeConsistency: 100,
        lastDeliveryAt: c.lastTransactionAt || '',
        frequencyDays: 0,
        trend: 'inactive' as const,
        minerals: [],
        valueByMineral: {},
        sources: [],
        sourceKg: 0,
        sourceValue: 0,
      });
    }

    const perCustGrades: Record<string, number[]> = {};
    const perCustDates: Record<string, Date[]> = {};
    const perCustMinerals: Record<string, Set<string>> = {};
    const perCustSources: Record<string, Set<string>> = {};

    for (const s of setts) {
      const custId = s.customerId;
      if (!map.has(custId)) continue;
      const sDate = s.date ? new Date(s.date) : s.createdAt ? new Date(s.createdAt) : null;
      if (from && sDate && sDate < from) continue;
      if (to && sDate && sDate > to) continue;

      // SOURCE FILTER - this is the new part
      const sSource = (s.sourceLocation || s.sourceLocationName || '').trim();
      if (sFilter !== 'all' && sSource !== sFilter) continue;

      const ec = map.get(custId)!;
      let items: any[] = [];
      try { items = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items || []); } catch { items = []; }

      let filteredItems = items;
      if (mFilter !== 'all') filteredItems = filteredItems.filter(i => (i.mineralName || i.mineralId) === mFilter);
      if (gFilter !== 'all') filteredItems = filteredItems.filter(i => i.grade === gFilter);
      if (filteredItems.length === 0 && (mFilter !== 'all' || gFilter !== 'all')) continue;

      ec.deliveries += 1;
      if (sSource) {
        if (!perCustSources[custId]) perCustSources[custId] = new Set();
        perCustSources[custId].add(sSource);
        ec.sourceKg += Number(s.totalQuantity || 0);
        ec.sourceValue += Number(s.totalAmount || 0);
      }
      for (const it of filteredItems) {
        const qty = Number(it.quantity || 0);
        const amt = Number(it.amount || 0);
        const grade = it.grade as Grade;
        const score = grade === 'high' ? 3 : grade === 'medium' ? 2 : 1;
        if (!perCustGrades[custId]) perCustGrades[custId] = [];
        perCustGrades[custId].push(score);
        if (!perCustDates[custId]) perCustDates[custId] = [];
        if (sDate) perCustDates[custId].push(sDate);
        if (!perCustMinerals[custId]) perCustMinerals[custId] = new Set();
        const mName = it.mineralName || it.mineralId;
        perCustMinerals[custId].add(mName);
        if (!ec.valueByMineral[mName]) ec.valueByMineral[mName] = 0;
        ec.valueByMineral[mName] += amt;
        if (sDate && (!ec.lastDeliveryAt || new Date(ec.lastDeliveryAt) < sDate)) {
          ec.lastDeliveryAt = sDate.toISOString();
        }
      }
    }

    let list = Array.from(map.values()).map(ec => {
      const grades = perCustGrades[ec.id] || [];
      if (grades.length) {
        const avg = grades.reduce((a,b)=>a+b,0)/grades.length;
        ec.avgGradeScore = avg;
        ec.avgGradeLabel = avg >= 2.5 ? 'high' : avg >= 1.5 ? 'medium' : 'low';
        const mean = avg;
        const variance = grades.reduce((a,b)=>a+Math.pow(b-mean,2),0)/grades.length;
        ec.gradeConsistency = Math.max(0, 100 - variance*50);
      }
      const dates = perCustDates[ec.id] || [];
      if (dates.length >= 2) {
        dates.sort((a,b)=>a.getTime()-b.getTime());
        const diff = (dates[dates.length-1].getTime() - dates[0].getTime()) / (1000*3600*24);
        ec.frequencyDays = dates.length > 1 ? diff / (dates.length -1) : 0;
        const now = new Date();
        const last30 = dates.filter(d => (now.getTime()-d.getTime())/(1000*3600*24) <= 30).length;
        const prev30 = dates.filter(d => {
          const diffDays = (now.getTime()-d.getTime())/(1000*3600*24);
          return diffDays > 30 && diffDays <= 60;
        }).length;
        if (last30 === 0 && dates.length > 0) ec.trend = 'inactive';
        else if (last30 > prev30) ec.trend = 'increasing';
        else if (last30 < prev30) ec.trend = 'decreasing';
        else ec.trend = 'stable';
      } else if (dates.length === 1) {
        const daysSince = (Date.now() - dates[0].getTime())/(1000*3600*24);
        ec.trend = daysSince > 30 ? 'inactive' : 'stable';
      }
      ec.minerals = Array.from(perCustMinerals[ec.id] || []);
      ec.sources = Array.from(perCustSources[ec.id] || []);
      if (sFilter !== 'all') {
        ec.totalQty = ec.sourceKg;
        ec.totalBoughtAmount = ec.sourceValue;
      }
      return ec;
    }).filter(ec => {
      // When Source filter is on, hide customers with 0 deliveries from that source
      if (sFilter !== 'all' && ec.deliveries === 0) return false;
      if (term) {
        const hay = `${ec.name} ${ec.phone} ${ec.location || ''} ${ec.minerals.join(' ')} ${ec.sources.join(' ')}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });

    const rank = this.rankingBy();
    list.sort((a,b) => {
      if (rank === 'quantity') return (b.totalQty||0) - (a.totalQty||0);
      if (rank === 'avgGrade') return b.avgGradeScore - a.avgGradeScore;
      if (rank === 'value') return (b.totalBoughtAmount||0) - (a.totalBoughtAmount||0);
      if (rank === 'paid') return (b.totalPaid||0) - (a.totalPaid||0);
      if (rank === 'balance') return (b.balance||0) - (a.balance||0);
      if (rank === 'deliveries') return b.deliveries - a.deliveries;
      return 0;
    });

    return list;
  });

  // ===== PAGINATION - on top of enhancedCustomers =====
  totalPages = computed(() => Math.max(1, Math.ceil(this.enhancedCustomers().length / this.pageSize)));

  paginatedCustomers = computed(() => {
    const all = this.enhancedCustomers();
    const total = Math.max(1, Math.ceil(all.length / this.pageSize));
    let page = this.currentPage();
    if (page > total) page = total;
    const start = (page - 1) * this.pageSize;
    return all.slice(start, start + this.pageSize);
  });

  pageNumbers = computed(() => Array.from({ length: this.totalPages() }, (_, i) => i + 1));

  goToPage(p: number) {
    if (p < 1 || p > this.totalPages()) return;
    this.currentPage.set(p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  nextPage() { this.goToPage(this.currentPage() + 1); }
  prevPage() { this.goToPage(this.currentPage() - 1); }
  resetPage() { this.currentPage.set(1); }

  // Use these for filters so page resets to 1 on every filter change
  setSearch(v: string) { this.searchTerm.set(v); this.resetPage(); }
  setMineral(v: string) { this.mineralFilter.set(v); this.resetPage(); }
  setGrade(v: string) { this.gradeFilter.set(v); this.resetPage(); }
  setSource(v: string) { this.sourceFilter.set(v); this.resetPage(); }
  setDateFrom(v: string) { this.dateFrom.set(v); this.resetPage(); }
  setDateTo(v: string) { this.dateTo.set(v); this.resetPage(); }
  setRanking(v: Ranking) { this.rankingBy.set(v); this.resetPage(); }

  totalCustomers = computed(() => this.enhancedCustomers().length);
  totalMaterialKg = computed(() => this.enhancedCustomers().reduce((s,c)=>s+(c.totalQty||0),0));
  totalAmountPaid = computed(() => this.enhancedCustomers().reduce((s,c)=>s+(c.totalPaid||0),0));
  totalBalance = computed(() => this.enhancedCustomers().reduce((s,c)=>s+(c.balance||0),0));
  totalBought = computed(() => this.enhancedCustomers().reduce((s,c)=>s+(c.totalBoughtAmount||0),0));

  topByQty = computed(() => [...this.enhancedCustomers()].sort((a,b)=>(b.totalQty||0)-(a.totalQty||0)).slice(0,5));
  bestQuality = computed(() => [...this.enhancedCustomers()].sort((a,b)=>b.avgGradeScore-a.avgGradeScore).slice(0,5));
  highestValue = computed(() => [...this.enhancedCustomers()].sort((a,b)=>(b.totalBoughtAmount||0)-(a.totalBoughtAmount||0)).slice(0,5));
  mostConsistent = computed(() => [...this.enhancedCustomers()].sort((a,b)=>b.gradeConsistency-a.gradeConsistency).slice(0,5));
  mostActive = computed(() => [...this.enhancedCustomers()].sort((a,b)=>b.deliveries-a.deliveries).slice(0,5));

  avgQtyPerDelivery = computed(() => {
    const totalQty = this.totalMaterialKg();
    const totalDel = this.enhancedCustomers().reduce((s,c)=>s+c.deliveries,0);
    return totalDel ? totalQty/totalDel : 0;
  });
  increasing = computed(() => this.enhancedCustomers().filter(c=>c.trend==='increasing'));
  decreasing = computed(() => this.enhancedCustomers().filter(c=>c.trend==='decreasing'));
  inactive = computed(() => this.enhancedCustomers().filter(c=>c.trend==='inactive'));
  valueByMineral = computed(() => {
    const agg: Record<string, number> = {};
    for (const c of this.enhancedCustomers()) {
      for (const [m,v] of Object.entries(c.valueByMineral)) {
        agg[m] = (agg[m]||0)+v;
      }
    }
    return Object.entries(agg).sort((a,b)=>b[1]-a[1]);
  });

  async ngOnInit() {
    // Read ?source=Lagos from Source Locations page
    const qSource = this.route.snapshot.queryParamMap.get('source');
    if (qSource) this.sourceFilter.set(qSource);
    await this.load();
    if (navigator.onLine) this.sync.syncCollection('customers').catch(()=>{});
  }

  async load() {
    this.isRefreshing.set(true);
    try {
      await this.db.waitReady();
      const custs = await this.db.query(`SELECT * FROM customers ORDER BY createdAt DESC`);
      this.customers.set(custs as Customer[]);
      const setts = await this.db.query(`SELECT * FROM customer_settlements ORDER BY date DESC`);
      this.settlements.set(setts as any[]);
      const pays = await this.db.query(`SELECT * FROM customer_payments ORDER BY paymentDate DESC`);
      this.payments.set(pays as any[]);
      const minerals = new Set<string>();
      const sources = new Set<string>();
      for (const s of setts as any[]) {
        const src = (s.sourceLocation || s.sourceLocationName || '').trim();
        if (src) sources.add(src);
        let items: any[] = [];
        try { items = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items||[]); } catch {}
        for (const it of items) if (it.mineralName) minerals.add(it.mineralName);
      }
      this.allMinerals.set(Array.from(minerals));
      this.allSources.set(Array.from(sources).sort());
    } finally { this.isRefreshing.set(false); }
  }

  async refresh() { await this.load(); }

  openCustomerForm() {
    this.dialog.open(CustomerFormComponent, { width: '500px', maxWidth: '95vw', panelClass: 'customer-dialog' })
      .afterClosed().subscribe(() => this.load());
  }

  editCustomerForm(customer: any) {
    this.dialog.open(CustomerFormComponent, { width: '500px', maxWidth: '95vw', panelClass: 'customer-dialog', data: customer })
      .afterClosed().subscribe(() => this.load());
  }

  openCustomerDetail(customer: any) {
    this.router.navigateByUrl(`/app/customers/${customer.id}`);
  }
  async debugSync() {
    const rows = await this.db.query(`SELECT id,name,totalBoughtAmount,totalPaid,balance FROM customers`);
    console.log('CUSTOMERS DB', rows);
  }
}
