import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { CompanyExpenseService } from '../company-expense/company-expense.service';
import { CustomerService } from '../customers/customer.service';

export interface CustomerPayment {
  id: string;
  settlementId: string;
  customerId: string;
  customerName: string;
  locationId?: string;
  locationName?: string;
  settlementAmount: number;
  amountPaid: number;
  balanceAfter: number;
  previousBalance: number;
  balance: number;
  paymentMethod: 'cash' | 'transfer' | 'pos';
  paymentDate: string;
  reference?: string;
  notes?: string;
  status: 'partially-paid' | 'paid' | 'pending';
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class CustomerPaymentService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);
  private readonly auth = inject(AuthService);
  private readonly expenseService = inject(CompanyExpenseService);
  private readonly customerService = inject(CustomerService);
  private readonly recordsSubject = new BehaviorSubject<CustomerPayment[]>([]);
  private isLoading = false;

  private normalize(item: any): CustomerPayment {
    return {
      id: item.id ?? '',
      settlementId: item.settlementId ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? '',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? '',
      settlementAmount: Number(item.settlementAmount ?? item.totalAmount ?? 0),
      amountPaid: Number(item.amountPaid ?? 0),
      balanceAfter: Number(item.balanceAfter ?? item.balance ?? 0),
      previousBalance: Number(item.previousBalance ?? 0),
      balance: Number(item.balance ?? item.balanceAfter ?? 0),
      paymentMethod: item.paymentMethod ?? 'cash',
      paymentDate: item.paymentDate ?? new Date().toISOString().split('T')[0],
      reference: item.reference ?? '',
      notes: item.notes ?? '',
      status: item.status ?? 'pending',
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? '',
    };
  }

  getAll(): Observable<CustomerPayment[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM customer_payments ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private logAudit(entry: any) { this.audit.log(entry).catch(() => {}); }
  private triggerSync() {
    // FIXED: only what this file touches
    this.sync.syncCollection('customerPayments').catch(() => {});
    this.sync.syncCollection('customerSettlements').catch(() => {});
  }

  async create(payment: Omit<CustomerPayment, 'id' | 'createdAt' | 'balanceAfter' | 'previousBalance' | 'balance' | 'status'> & { amountPaid: number }): Promise<string> {
    await this.db.waitReady();

    const settRows = await this.db.query(`SELECT * FROM customer_settlements WHERE id = ?`, [payment.settlementId]);
    if (!settRows.length) throw new Error('Settlement not found');
    const sett: any = settRows[0];
    let settItems: any[] = [];
    try { settItems = typeof sett.items === 'string' ? JSON.parse(sett.items) : (sett.items ?? []); } catch { settItems = []; }

    const currentBalance = Number(sett.balance || 0);
    const currentPaid = Number(sett.amountPaid || 0);
    const amount = Number(payment.amountPaid);

    if (amount <= 0) throw new Error('Invalid amount');
    // FIXED: clear guard - already paid
    if (currentBalance <= 0) throw new Error('This settlement is already fully paid');
    if (amount > currentBalance) throw new Error(`OVERPAY BLOCKED: Trying to pay ₦${amount.toLocaleString()} but balance is ₦${currentBalance.toLocaleString()}`);

    const newBalance = currentBalance - amount;
    const newPaid = currentPaid + amount;
    const newStatus = newBalance === 0 ? 'paid' : 'partially-paid';

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full: any = {
      ...payment,
      id,
      previousBalance: currentBalance,
      balanceAfter: newBalance,
      balance: newBalance,
      status: newStatus,
      createdAt,
      createdBy: this.auth.user()?.email || '',
    };

    await this.db.run(
      `INSERT INTO customer_payments (id, settlementId, customerId, customerName, locationId, locationName, settlementAmount, amountPaid, balanceAfter, previousBalance, balance, paymentMethod, paymentDate, reference, notes, status, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, full.settlementId, full.customerId, full.customerName, full.locationId ?? '', full.locationName ?? '', Number(full.settlementAmount ?? sett.totalAmount ?? 0), amount, newBalance, currentBalance, newBalance, full.paymentMethod ?? 'cash', full.paymentDate, full.reference ?? '', full.notes ?? '', newStatus, createdAt, full.createdBy]
    );
    await this.outbox.add('customerPayments', id, 'CREATE', full);

    await this.db.run(`UPDATE customer_settlements SET amountPaid = ?, balance = ?, status = ?, sync_status = 'pending' WHERE id = ?`, [newPaid, newBalance, newStatus, payment.settlementId]);
    const updatedSett = { ...sett, amountPaid: newPaid, balance: newBalance, status: newStatus, items: settItems };
    await this.outbox.add('customerSettlements', payment.settlementId, 'UPDATE', updatedSett);
    await this.customerService.recalcCustomerTotals(payment.customerId).catch(() => {});

    this.logAudit({
      action: 'CREATE',
      collection: 'customerPayments',
      recordId: id,
      description: `Payment to ${payment.customerName} - ₦${amount.toLocaleString()} - Balance ₦${newBalance.toLocaleString()}`,
    });

    let mineralSummary = 'Settlement';
    if (settItems?.length) {
      mineralSummary = settItems.length === 1
        ? `${settItems[0].quantity}kg ${settItems[0].mineralName}`
        : `${sett.totalQuantity}kg (${settItems.map((i: any) => `${i.mineralName}`).join(', ')})`;
    }
    this.expenseService.addFromCustomerPayment({
      id,
      customerName: payment.customerName,
      settlementId: payment.settlementId,
      amountPaid: amount,
      paymentDate: payment.paymentDate,
      description: `Payment to ${payment.customerName} - ${mineralSummary} - ₦${amount.toLocaleString()}`,
      mineralName: settItems?.[0]?.mineralName || '',
      quantity: sett.totalQuantity || 0,
    } as any).catch(() => {});

    this.refresh();
    this.triggerSync();
    return id;
  }

  async getById(id: string): Promise<CustomerPayment | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM customer_payments WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
