import { Component, inject } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { DecimalPipe, CommonModule } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { CompanyProfitService } from './company-profit.service';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-company-profit',
  standalone: true,
  imports: [IonContent, DecimalPipe, CommonModule],
  templateUrl: './company-profit.page.html',
})
export class CompanyProfitPage {
  private readonly service = inject(CompanyProfitService);
  private readonly sync = inject(SyncService);


  readonly summary = toSignal(this.service.getProfitSummary(), {
    initialValue: {
      totalRevenue: 0,
      totalExpenses: 0,
      netProfit: 0,
      margin: 0,
      monthly: [] as any[],
      revenueCount: 0,
      expenseCount: 0
    }
  });


  // FIX: Profit has no collection of its own. Must sync Revenue + Expenses first, then recalculate.
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('companyRevenue').catch(() => {});
      await this.sync.syncCollection('companyExpenses').catch(() => {});
      await this.sync.syncCollection('companyExpense').catch(() => {});
    }
    // Force recalculation after sync
    const s: any = this.service as any;
    if (s.reload) await s.reload().catch(() => {});
    if (s.recalculate) await s.recalculate().catch(() => {});
    if (s.refresh) await s.refresh().catch(() => {});
  }
}
