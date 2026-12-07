import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { AuditLogService } from '../../core/services/audit-log.service';

export type ExpenseCategory = 'transport' | 'customer_payment' | 'diesel' | 'labor' | 'other';

export interface CompanyExpense {
  id?: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  customerName?: string;
  settlementId?: string;
  mineralName?: string;
  quantity?: number;
  expenseDate: string;
  relatedSaleId?: string;
  relatedPaymentId?: string;
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class CompanyExpenseService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);

  private readonly recordsSubject = new BehaviorSubject<CompanyExpense[]>([]);
  private isLoading = false;

  private normalizeAmount(value: unknown): number {
    if (value === null || value === undefined || value === '') return 0;
    const parsed = typeof value === 'string' ? Number(String(value).replace(/[^0-9.-]/g, '')) : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private normalize(item: any): CompanyExpense {
    return {
      id: item.id ?? '',
      category: item.category ?? 'other',
      amount: this.normalizeAmount(item.amount),
      description: item.description ?? '',
      customerName: item.customerName ?? '',
      settlementId: item.settlementId ?? '',
      mineralName: item.mineralName ?? '',
      quantity: Number(item.quantity ?? 0),
      expenseDate: item.expenseDate ?? '',
      relatedSaleId: item.relatedSaleId ?? '',
      relatedPaymentId: item.relatedPaymentId ?? '',
      createdAt: item.createdAt,
    };
  }

  getAll(): Observable<CompanyExpense[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM company_expenses ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }
  getTotal(): Observable<number> {
    return this.getAll().pipe(map(list => list.reduce((s, r) => s + this.normalizeAmount(r.amount), 0)));
  }

  async addFromCustomerPayment(payment: { id?: string; customerName: string; settlementId: string; amountPaid: number; paymentDate?: string }): Promise<void> {
    await this.db.waitReady();
    const amount = this.normalizeAmount(payment.amountPaid);
    if (amount <= 0) return;

    let settlement: any = null;
    try {
      const rows = await this.db.query(`SELECT * FROM customer_settlements WHERE id = ?`, [payment.settlementId]);
      if (rows.length) {
        settlement = rows[0];
        if (typeof settlement.items === 'string') {
          try { settlement.items = JSON.parse(settlement.items); } catch { settlement.items = []; }
        }
      }
    } catch {}

    let mineralSummary = '';
    if (settlement?.items?.length) {
      if (settlement.items.length === 1) {
        mineralSummary = `${settlement.items[0].quantity}kg ${settlement.items[0].mineralName}`;
      } else {
        mineralSummary = `${settlement.totalQuantity}kg (${settlement.items.map((i: any) => `${i.mineralName} ${i.quantity}kg`).join(', ')})`;
      }
    } else {
      mineralSummary = `${settlement?.totalQuantity || ''}kg`;
    }

    const description = `Payment to ${payment.customerName} - ${mineralSummary} - ₦${Number(amount).toLocaleString()} of ₦${Number(settlement?.totalAmount || amount).toLocaleString()}`;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const full: any = {
      id, category: 'customer_payment' as ExpenseCategory, amount, description,
      customerName: payment.customerName, settlementId: payment.settlementId,
      mineralName: settlement?.items?.[0]?.mineralName || '',
      quantity: settlement?.totalQuantity || 0,
      expenseDate: payment.paymentDate || new Date().toISOString().split('T')[0],
      relatedPaymentId: payment.id || '', createdAt: now,
    };
    await this.db.run(
      `INSERT INTO company_expenses (id, category, amount, description, customerName, settlementId, mineralName, quantity, expenseDate, relatedPaymentId, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, 'customer_payment', amount, description, payment.customerName, payment.settlementId, full.mineralName, full.quantity, full.expenseDate, full.relatedPaymentId, now]
    );
    await this.outbox.add('companyExpenses', id, 'CREATE', full);
    this.refresh();
    this.triggerSync();
  }

  async recalculateAll(): Promise<void> {
    await this.db.waitReady();
    const salesRows = await this.db.query(`SELECT * FROM mineral_sales`);
    const payRows = await this.db.query(`SELECT * FROM customer_payments`);
    const expenseRows = await this.db.query(`SELECT * FROM company_expenses`);
    const now = new Date().toISOString();

    for (const d of expenseRows) {
      if (d.category === 'transport' || d.category === 'customer_payment') {
        await this.db.run(`DELETE FROM company_expenses WHERE id = ?`, [d.id]);
        await this.outbox.add('companyExpenses', d.id, 'DELETE', { id: d.id });
      }
    }

    for (const sale of salesRows) {
      const transportCost = this.normalizeAmount((sale as any).transportationCost);
      if (transportCost > 0) {
        const id = crypto.randomUUID();
        const full: any = {
          id, category: 'transport', amount: transportCost,
          description: `Transport to ${sale.buyerLocation} for ${sale.buyerName} - ${sale.quantity}kg ${sale.mineralType}`,
          expenseDate: sale.saleDate, relatedSaleId: sale.id, createdAt: now,
        };
        await this.db.run(
          `INSERT INTO company_expenses (id, category, amount, description, expenseDate, relatedSaleId, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [id, 'transport', transportCost, full.description, full.expenseDate, full.relatedSaleId, now]
        );
        await this.outbox.add('companyExpenses', id, 'CREATE', full);
      }
    }

    for (const pay of payRows) {
      const amount = this.normalizeAmount((pay as any).amountPaid ?? (pay as any).amount ?? 0);
      if (amount <= 0) continue;
      let settlement: any = null;
      try {
        if ((pay as any).settlementId) {
          const sRows = await this.db.query(`SELECT * FROM customer_settlements WHERE id = ?`, [(pay as any).settlementId]);
          if (sRows.length) {
            settlement = sRows[0];
            if (typeof settlement.items === 'string') {
              try { settlement.items = JSON.parse(settlement.items); } catch { settlement.items = []; }
            }
          }
        }
      } catch {}

      let mineralSummary = '';
      if (settlement?.items?.length) {
        if (settlement.items.length === 1) {
          mineralSummary = `${settlement.items[0].quantity}kg ${settlement.items[0].mineralName}`;
        } else {
          mineralSummary = `${settlement.totalQuantity}kg (${settlement.items.map((i: any) => `${i.mineralName} ${i.quantity}kg`).join(', ')})`;
        }
      } else {
        mineralSummary = `${settlement?.totalQuantity || ''}kg`;
      }

      const id = crypto.randomUUID();
      const full: any = {
        id, category: 'customer_payment', amount,
        description: `Payment to ${(pay as any).customerName || settlement?.customerName} - ${mineralSummary} - ₦${Number(amount).toLocaleString()} of ₦${Number(settlement?.totalAmount || amount).toLocaleString()}`,
        customerName: (pay as any).customerName || settlement?.customerName || '',
        settlementId: (pay as any).settlementId || '',
        mineralName: settlement?.items?.[0]?.mineralName || '',
        quantity: settlement?.totalQuantity || 0,
        expenseDate: (pay as any).paymentDate || new Date().toISOString().split('T')[0],
        relatedPaymentId: pay.id, createdAt: now,
      };
      await this.db.run(
        `INSERT INTO company_expenses (id, category, amount, description, customerName, settlementId, mineralName, quantity, expenseDate, relatedPaymentId, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [id, 'customer_payment', amount, full.description, full.customerName, full.settlementId, full.mineralName, full.quantity, full.expenseDate, full.relatedPaymentId, now]
      );
      await this.outbox.add('companyExpenses', id, 'CREATE', full);
    }
    this.refresh();
    this.triggerSync();
  }

  async create(expense: Omit<CompanyExpense, 'id'>): Promise<void> {
    await this.db.waitReady();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const full: any = {
      ...expense, id,
      amount: this.normalizeAmount(expense.amount),
      expenseDate: expense.expenseDate || new Date().toISOString().split('T')[0],
      createdAt: now,
    };
    await this.db.run(
      `INSERT INTO company_expenses (id, category, amount, description, customerName, settlementId, mineralName, quantity, expenseDate, relatedSaleId, relatedPaymentId, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, full.category, full.amount, full.description, full.customerName || '', full.settlementId || '', full.mineralName || '', full.quantity || 0, full.expenseDate, full.relatedSaleId || '', full.relatedPaymentId || '', now]
    );
    await this.outbox.add('companyExpenses', id, 'CREATE', full);
    this.audit.log({ action: 'CREATE', collection: 'companyExpenses', recordId: id, description: `Expense ₦${expense.amount} - ${expense.description}` }).catch(() => {});
    this.refresh();
    this.triggerSync();
  }

  async update(id: string, data: Partial<CompanyExpense>): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM company_expenses WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Expense not found');
    const old = rows[0];
    const payload: any = { ...data };
    if (data.amount !== undefined) payload.amount = this.normalizeAmount(data.amount);
    const keys = Object.keys(payload);
    if (!keys.length) return;
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map(k => payload[k]);
    await this.db.run(`UPDATE company_expenses SET ${setClause} WHERE id = ?`, [...values, id]);
    await this.outbox.add('companyExpenses', id, 'UPDATE', { id, ...payload });
    this.audit.log({ action: 'UPDATE', collection: 'companyExpenses', recordId: id, description: `Updated expense ${id}`, before: old, after: data }).catch(() => {});
    this.refresh();
    this.triggerSync();
  }

  async delete(id: string): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM company_expenses WHERE id = ?`, [id]);
    if (!rows.length) return;
    const old = rows[0];
    await this.db.run(`DELETE FROM company_expenses WHERE id = ?`, [id]);
    await this.outbox.add('companyExpenses', id, 'DELETE', { id });
    this.audit.log({ action: 'DELETE', collection: 'companyExpenses', recordId: id, description: `Deleted expense ${old?.description}`, before: old }).catch(() => {});
    this.refresh();
    this.triggerSync();
  }
}
