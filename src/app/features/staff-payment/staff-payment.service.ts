import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

@Injectable({ providedIn: 'root' })
export class StaffPaymentService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  private readonly recordsSubject = new BehaviorSubject<any[]>([]);
  private isLoading = false;

  private normalize(item: any): any {
    return {
      id: item.id ?? '',
      staffId: item.staffId ?? '',
      staffName: item.staffName ?? '',
      role: item.role ?? '',
      paymentType: item.paymentType ?? '',
      paymentMonth: item.paymentMonth ?? '',
      paymentDate: item.paymentDate ?? '',
      amount: Number(item.amount ?? 0),
      createdAt: item.createdAt,
    };
  }

  getAll(): Observable<any[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM staff_payments ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }

  async isPaid(staffId: string, month: string): Promise<boolean> {
    await this.db.waitReady();
    const rows = await this.db.query(
      `SELECT id FROM staff_payments WHERE staffId = ? AND paymentMonth = ?`,
      [staffId, month]
    );
    return rows.length > 0;
  }

  async create(payment: any): Promise<void> {
    await this.db.waitReady();
    // DETERMINISTIC ID prevents double-pay even with bad network
    const paymentId = `${payment.staffId}_${payment.paymentMonth}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const now = new Date().toISOString();

    // 1. Block double-pay - check SQLite, works offline
    const existing = await this.db.query(`SELECT id FROM staff_payments WHERE id = ?`, [paymentId]);
    if (existing.length) {
      throw new Error(`${payment.staffName} already paid for ${payment.paymentMonth}`);
    }

    // 2. Save Payment in SQLite
    const fullPayment: any = { ...payment, id: paymentId, createdAt: now };
    await this.db.run(
      `INSERT INTO staff_payments (id, staffId, staffName, role, paymentType, paymentMonth, paymentDate, amount, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [paymentId, payment.staffId, payment.staffName, payment.role || '', payment.paymentType || '', payment.paymentMonth, payment.paymentDate, payment.amount, now]
    );
    await this.outbox.add('staffPayments', paymentId, 'CREATE', fullPayment);

    // 3. Save Expense in SQLite - same as old transaction, but offline
    const expenseId = crypto.randomUUID();
    const expense: any = {
      id: expenseId,
      category: 'labor',
      amount: payment.amount,
      description: `${payment.paymentType} - ${payment.staffName} (${payment.role}) - ${payment.paymentMonth}`,
      expenseDate: payment.paymentDate,
      relatedStaffPaymentId: paymentId,
      staffId: payment.staffId,
      createdAt: now,
    };
    await this.db.run(
      `INSERT INTO company_expenses (id, category, amount, description, expenseDate, relatedStaffPaymentId, staffId, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [expenseId, 'labor', payment.amount, expense.description, payment.paymentDate, paymentId, payment.staffId, now]
    );
    await this.outbox.add('companyExpenses', expenseId, 'CREATE', expense);

    this.refresh();
    this.triggerSync();
  }
}
