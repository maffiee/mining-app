import { Injectable, inject } from "@angular/core";
import { Observable, BehaviorSubject } from "rxjs";
import { Customer } from "./customer.model";
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

@Injectable({ providedIn: 'root' })
export class CustomerService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  private readonly recordsSubject = new BehaviorSubject<Customer[]>([]);
  private isLoading = false;

  private normalize(item: any): Customer {
    return {
      id: item.id ?? '',
      name: item.name ?? '',
      phone: item.phone ?? '',
      whatsapp: item.whatsapp ?? item.phone ?? '',
      email: item.email ?? '',
      companyName: item.companyName ?? '',
      address: item.address ?? '',
      location: item.location ?? '',
      notes: item.notes ?? '',
      tags: item.tags ?? '',
      status: item.status ?? 'active',
      totalBoughtKg: Number(item.totalBoughtKg ?? 0),
      totalBoughtAmount: Number(item.totalBoughtAmount ?? 0),
      totalPaid: Number(item.totalPaid ?? 0),
      balance: Number(item.balance ?? 0),
      lastTransactionAt: item.lastTransactionAt ?? '',
      createdAt: item.createdAt,
    } as Customer;
  }

  getCustomers(): Observable<Customer[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    this.isLoading = true;
    try {
      await this.db.waitReady();
      // Auto-migrate: add CRM columns if old DB doesn't have them
      await this.db.run(`ALTER TABLE customers ADD COLUMN whatsapp TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN email TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN companyName TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN location TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN notes TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN tags TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN status TEXT`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN totalBoughtKg REAL`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN totalBoughtAmount REAL`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN totalPaid REAL`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN balance REAL`).catch(() => {});
      await this.db.run(`ALTER TABLE customers ADD COLUMN lastTransactionAt TEXT`).catch(() => {});
      const rows = await this.db.query(`SELECT * FROM customers ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncCollection('customers').catch(() => {}); }

  async createCustomer(customer: Omit<Customer, 'id' | 'createdAt'>): Promise<string> {
    await this.db.waitReady();
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full: any = {
      ...customer,
      id, createdAt,
      whatsapp: customer.whatsapp || customer.phone || '',
      status: customer.status || 'active',
      totalBoughtKg: 0, totalBoughtAmount: 0, totalPaid: 0, balance: 0,
    };
    await this.db.run(
      `INSERT INTO customers (id, name, phone, whatsapp, email, companyName, address, location, notes, tags, status, totalBoughtKg, totalBoughtAmount, totalPaid, balance, lastTransactionAt, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, full.name ?? '', full.phone ?? '', full.whatsapp ?? '', full.email ?? '', full.companyName ?? '', full.address ?? '', full.location ?? '', full.notes ?? '', full.tags ?? '', full.status, 0, 0, 0, 0, '', createdAt]
    );
    await this.outbox.add('customers', id, 'CREATE', full);
    this.refresh();
    this.triggerSync();
    return id;
  }

  async updateCustomer(id: string, customer: Partial<Omit<Customer, 'id' | 'createdAt'>>): Promise<void> {
    await this.db.waitReady();
    const old = await this.getById(id);
    if (!old) throw new Error('Customer not found');
    const payload: any = { ...customer };
    const keys = Object.keys(payload);
    if (!keys.length) return;
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map(k => payload[k]);
    await this.db.run(`UPDATE customers SET ${setClause} WHERE id = ?`, [...values, id]);
    const updated = { ...old, ...payload } as any;
    await this.outbox.add('customers', id, 'UPDATE', updated);
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<Customer | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM customers WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }

  async recalcCustomerTotals(customerId: string): Promise<void> {
    await this.db.waitReady();
    // Totals from real tables, not +=, so they never drift
    const sRows: any[] = await this.db.query(`SELECT COALESCE(SUM(totalAmount),0) as total, COALESCE(SUM(totalQuantity),0) as kg, MAX(createdAt) as lastAt FROM customer_settlements WHERE customerId = ?`, [customerId]).catch(() => [{ total: 0, kg: 0, lastAt: '' }]);
    const pRows: any[] = await this.db.query(`SELECT COALESCE(SUM(amountPaid),0) as paid, MAX(createdAt) as lastAt FROM customer_payments WHERE customerId = ?`, [customerId]).catch(() => [{ paid: 0, lastAt: '' }]);
    const totalBoughtAmount = Number(sRows[0]?.total || 0);
    const totalBoughtKg = Number(sRows[0]?.kg || 0);
    const totalPaid = Number(pRows[0]?.paid || 0);
    const balance = totalBoughtAmount - totalPaid;
    const last = sRows[0]?.lastAt || pRows[0]?.lastAt || '';
    await this.db.run(
      `UPDATE customers SET totalBoughtKg = ?, totalBoughtAmount = ?, totalPaid = ?, balance = ?, lastTransactionAt = ?, sync_status = 'pending' WHERE id = ?`,
      [totalBoughtKg, totalBoughtAmount, totalPaid, balance, last, customerId]
    );
    const updated = await this.getById(customerId);
    if (updated) {
      await this.outbox.add('customers', customerId, 'UPDATE', updated);
    }
    this.refresh();
  }

  async recalcAllCustomers(): Promise<void> {
    const all = await this.getCachedAll();
    for (const c of all) {
      await this.recalcCustomerTotals(c.id).catch(() => {});
    }
  }

// Helper if you don't have it - returns all from SQLite
  private async getCachedAll(): Promise<any[]> {
    await this.db.waitReady();
    return await this.db.query(`SELECT * FROM customers`) as any[];
  }
}
