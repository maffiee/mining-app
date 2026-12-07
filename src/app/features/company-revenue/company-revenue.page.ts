import { Component, computed, inject, signal } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { DecimalPipe, DatePipe } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { CompanyRevenueService } from './company-revenue.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-company-revenue-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe],
  templateUrl: './company-revenue.page.html',
})
export class CompanyRevenuePage {
  private readonly service = inject(CompanyRevenueService);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);

  readonly revenues = toSignal(this.service.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');
  readonly isOwner = this.auth.isOwner;

  // FIX: New tab has empty local DB. Must sync on open, then reload.
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('companyRevenue').catch(() => {});
      await this.sync.syncCollection('mineralSales').catch(() => {});
    }
    await this.service.reload();
  }

  // Auto total — realtime, no separate Observable
  readonly totalRevenue = computed(() =>
    this.revenues().reduce((sum: number, r: any) => sum + Number(r.totalAmount || 0), 0)
  );

  readonly filtered = computed(() => {
    const s = this.searchTerm().toLowerCase().trim();
    if (!s) return this.revenues();
    return this.revenues().filter((r: any) =>
      r.buyerName?.toLowerCase().includes(s) ||
      r.mineralType?.toLowerCase().includes(s) ||
      r.mineralName?.toLowerCase().includes(s)
    );
  });

  // Keep as admin repair only
  async fixRevenue() {
    if (!confirm('Recalculate all revenue from sales? This will delete and rebuild revenue records.')) return;
    await this.service.recalculateAll();
  }
}
