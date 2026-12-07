import { Component, computed, inject, signal } from '@angular/core';
import { IonContent, IonHeader, IonToolbar } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { DecimalPipe, DatePipe } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { CompanyExpenseService } from './company-expense.service';
import { MatDialog } from '@angular/material/dialog';
import { CompanyExpenseFormComponent } from './company-expense-form/company-expense-form.component';
import { AuthService } from '../../core/services/auth.service';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-company-expense-list',
  standalone: true,
  imports: [IonToolbar, IonHeader, IonContent, FormsModule, DecimalPipe, DatePipe],
  templateUrl: './company-expense.page.html',
})
export class CompanyExpensePage {
  readonly service = inject(CompanyExpenseService);
  readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);


  readonly expenses = toSignal(this.service.getAll(), { initialValue: [] });
  readonly total = toSignal(this.service.getTotal(), { initialValue: 0 });
  readonly searchTerm = signal('');

  // FIX: New tab has empty local DB. Must sync on open, then reload.
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('companyExpenses').catch(() => {});
      // Fallback name if your collection is called companyExpense (singular)
      await this.sync.syncCollection('companyExpense').catch(() => {});
    }
    // Reload if service has it, otherwise getAll() already triggers it
    const s: any = this.service as any;
    if (s.reload) await s.reload().catch(() => {});
  }

  readonly filtered = computed(() => {
    const s = this.searchTerm().toLowerCase();
    if (!s) return this.expenses();
    return this.expenses().filter(e => e.description.toLowerCase().includes(s) || e.category.includes(s));
  });

  async fixExpenses() {
    await this.service.recalculateAll();
    alert('Expenses recalculated: Transport + Customer Payments');
  }

  canCreateExpense(): boolean {
    return this.auth.isOwner();
  }

  openAddExpense() {
    const ref = this.dialog.open(CompanyExpenseFormComponent, { width: '480px' });
    ref.afterClosed().subscribe(done => {
      if (done) { /* list auto updates */ }
    });
  }

  // NEW: Edit
  openEditExpense(expense: any) {
    const ref = this.dialog.open(CompanyExpenseFormComponent, {
      width: '480px',
      data: expense // pass existing data to form
    });
  }

  // NEW: Delete
  async deleteExpense(expense: any) {
    if (!confirm(`Delete expense ₦${expense.amount} for ${expense.category}?`)) return;
    await this.service.delete(expense.id);
  }
}
