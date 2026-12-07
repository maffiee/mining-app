import { Component, computed, inject, signal } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, DatePipe, CommonModule } from '@angular/common';
import { MineralSaleService } from './mineral-sale.service';
import { MineralSaleFormComponent } from './mineral-sales-form/mineral-sales-form.component';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-mineral-sale-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe, CommonModule],
  templateUrl: './mineral-sales.page.html',
})
export class MineralSalesPage {
  private readonly service = inject(MineralSaleService);
  private readonly dialog = inject(MatDialog);
  private readonly sync = inject(SyncService);


  readonly sales = toSignal(this.service.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');
  readonly locationFilter = signal('');
  readonly gradeFilter = signal('');
  readonly page = signal(1);
  readonly pageSize = signal(20);
  readonly isDeleting = signal<string | null>(null);

  // FIX: New tab has empty local DB. Must sync on open, then reload.
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('mineralSales').catch(() => {});
      await this.sync.syncCollection('mineralInventory').catch(() => {});
      await this.sync.syncCollection('buyers').catch(() => {});
      await this.sync.syncCollection('buyerLedger').catch(() => {});
    }
    await this.service.reload();
  }

  // For filter dropdowns - unique values from sales
  readonly locations = computed(() => {
    const set = new Set(this.sales().map((x: any) => x.buyerLocation).filter(Boolean));
    return [...set].sort();
  });

  readonly grades = computed(() => {
    const set = new Set(this.sales().map((x: any) => x.grade).filter(Boolean));
    return [...set].sort();
  });

  readonly filteredSales = computed(() => {
    const s = this.searchTerm().trim().toLowerCase();
    const loc = this.locationFilter();
    const grade = this.gradeFilter();
    return this.sales().filter((x: any) => {
      if (loc && x.buyerLocation !== loc) return false;
      if (grade && x.grade !== grade) return false;
      if (!s) return true;
      return (
        x.buyerName?.toLowerCase().includes(s) ||
        x.mineralName?.toLowerCase().includes(s) ||
        x.buyerLocation?.toLowerCase().includes(s)
      );
    });
  });

  // FIX 2: Revenue = paidAmount, not totalAmount
  readonly totals = computed(() => {
    const list = this.filteredSales();
    let revenue = 0, expected = 0, qty = 0, debt = 0, paid = 0;
    list.forEach((x: any) => {
      revenue += Number(x.paidAmount ?? x.totalAmount ?? 0);
      expected += Number(x.totalAmount || 0);
      paid += Number(x.paidAmount || 0);
      qty += Number(x.quantity || 0);
      debt += Number(x.debt || 0);
    });
    return { revenue, expected, paid, qty, debt, count: list.length };
  });

  // Pagination
  readonly totalPages = computed(() =>
    Math.max(1, Math.ceil(this.filteredSales().length / this.pageSize()))
  );

  readonly pagedSales = computed(() => {
    const start = (this.page() - 1) * this.pageSize();
    return this.filteredSales().slice(start, start + this.pageSize());
  });

  onFilterChange() {
    this.page.set(1); // reset to page 1 when filter changes
  }

  prevPage() {
    if (this.page() > 1) this.page.update(p => p - 1);
  }

  nextPage() {
    if (this.page() < this.totalPages()) this.page.update(p => p + 1);
  }

  openAddSale(): void {
    this.dialog.open(MineralSaleFormComponent, { width: '650px', maxWidth: '95vw' });
  }

  editSale(sale: any): void {
    this.dialog.open(MineralSaleFormComponent, { width: '650px', maxWidth: '95vw', data: sale });
  }

  // FIX 1: Delete with confirm - returns stock via service.delete()
  async deleteSale(sale: any): Promise<void> {
    if (!sale?.id) return;
    const ok = confirm(
      `Delete sale of ${sale.quantity}kg ${sale.mineralName} to ${sale.buyerName} for ₦${Number(sale.totalAmount || 0).toLocaleString()}?\n\nStock will be returned and buyer balance reversed.`
    );
    if (!ok) return;
    this.isDeleting.set(sale.id);
    try {
      await this.service.delete(sale.id);
    } catch (e: any) {
      alert(e?.message || 'Delete failed');
    } finally {
      this.isDeleting.set(null);
    }
  }
}
