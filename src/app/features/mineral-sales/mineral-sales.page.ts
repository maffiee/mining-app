import { Component, computed, inject, signal } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, DatePipe, CommonModule } from '@angular/common';
import { MineralSaleService } from './mineral-sale.service';
import { MineralSaleFormComponent } from './mineral-sales-form/mineral-sales-form.component';

@Component({
  selector: 'app-mineral-sale-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe, CommonModule],
  templateUrl: './mineral-sales.page.html',
})
export class MineralSalesPage {
  private readonly service = inject(MineralSaleService);
  private readonly dialog = inject(MatDialog);

  readonly sales = toSignal(this.service.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');

  readonly filteredSales = computed(() => {
    const s = this.searchTerm().trim().toLowerCase();
    if (!s) return this.sales();
    return this.sales().filter((x: any) =>
      x.buyerName?.toLowerCase().includes(s) ||
      x.mineralName?.toLowerCase().includes(s) ||
      x.buyerLocation?.toLowerCase().includes(s)
    );
  });

  readonly totals = computed(() => {
    const list = this.sales();
    let revenue = 0, qty = 0, debt = 0;
    list.forEach((x: any) => { revenue += Number(x.totalAmount || 0); qty += Number(x.quantity || 0); debt += Number(x.debt || 0); });
    return { revenue, qty, debt, count: list.length };
  });

  openAddSale(): void {
    this.dialog.open(MineralSaleFormComponent, { width: '650px', maxWidth: '95vw' });
  }

  editSale(sale: any): void {
    this.dialog.open(MineralSaleFormComponent, { width: '650px', maxWidth: '95vw', data: sale });
  }
}
