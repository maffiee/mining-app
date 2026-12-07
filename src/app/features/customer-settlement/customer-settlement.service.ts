import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { CustomerSettlement, SettlementItem } from './customer-settlement.model';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { CompanyExpenseService } from '../company-expense/company-expense.service';
import { CustomerService } from '../customers/customer.service';

@Injectable({ providedIn: 'root' })
export class CustomerSettlementService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);
  private readonly auth = inject(AuthService);
  private readonly expenseService = inject(CompanyExpenseService);
  private readonly customerService = inject(CustomerService);

  private readonly recordsSubject = new BehaviorSubject<CustomerSettlement[]>([]);
  private isLoading = false;

  private normalize(item: any): CustomerSettlement {
    let items: any[] = [];
    try {
      items = typeof item.items === 'string' ? JSON.parse(item.items) : (item.items ?? []);
    } catch { items = []; }
    return {
      id: item.id ?? '',
      processingId: item.processingId ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? '',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? '',
      sourceLocation: item.sourceLocation ?? item.sourceLocationName ?? '',
      sourceLocationName: item.sourceLocationName ?? item.sourceLocation ?? '',
      items,
      totalQuantity: Number(item.totalQuantity ?? 0),
      totalAmount: Number(item.totalAmount ?? 0),
      amountPaid: Number(item.amountPaid ?? 0),
      balance: Number(item.balance ?? 0),
      status: item.status ?? 'pending',
      date: item.date ?? new Date().toISOString().split('T')[0],
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? '',
    } as CustomerSettlement;
  }

  getAll(): Observable<CustomerSettlement[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM customer_settlements ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private logAudit(entry: any) { this.audit.log(entry).catch(() => {}); }
  private triggerSync() {
    this.sync.syncCollection('customerSettlements').catch(() => {});
    this.sync.syncCollection('customerPayments').catch(() => {});
  }

  private parseTiers(row: any): any[] {
    try {
      if (!row?.tiers) return [];
      return typeof row.tiers === 'string' ? JSON.parse(row.tiers) : row.tiers;
    } catch { return []; }
  }

  private basePrice(row: any, grade: string): number {
    if (grade === 'low') return Number(row.lowPrice || 0);
    if (grade === 'high') return Number(row.highPrice || 0);
    return Number(row.mediumPrice || 0);
  }

  private async getPricingRow(mineralId: string, locationId: string): Promise<any> {
    await this.db.waitReady();
    let rows = await this.db.query(`SELECT * FROM mineral_pricing WHERE mineralId = ? AND locationId = ?`, [mineralId, locationId]);
    if (rows.length) return rows[0];
    await this.sync.syncCollection('mineralPricing').catch(() => {});
    rows = await this.db.query(`SELECT * FROM mineral_pricing WHERE mineralId = ? AND locationId = ?`, [mineralId, locationId]);
    if (rows.length) return rows[0];
    throw new Error(`No price set for ${mineralId} in ${locationId} — set price in Mineral Pricing`);
  }

  async getPrice(mineralId: string, locationId: string, grade: 'low'|'medium'|'high', quantity: number = 1): Promise<number> {
    return (await this.getTotal(mineralId, locationId, grade, quantity)).total;
  }

  async getTotal(mineralId: string, locationId: string, grade: 'low'|'medium'|'high', quantity: number): Promise<{ pricePerKg: number, total: number, isTier: boolean }> {
    const row = await this.getPricingRow(mineralId, locationId);
    const tiers = this.parseTiers(row);
    const base = this.basePrice(row, grade);
    const whole = Math.floor(quantity);
    const frac = Math.round((quantity - whole) * 10) / 10;
    if (frac === 0) return { pricePerKg: base, total: whole * base, isTier: false };
    const tier = tiers.find((t: any) => Math.round(Number(t.kg) * 10) / 10 === frac);
    let decimalPrice = frac * base; let isTier = false;
    if (tier) {
      decimalPrice = grade === 'low' ? Number(tier.lowPrice || 0) : grade === 'high' ? Number(tier.highPrice || 0) : Number(tier.mediumPrice || 0);
      isTier = true;
    }
    const total = whole * base + decimalPrice;
    return { pricePerKg: quantity ? total / quantity : total, total, isTier };
  }

  async removeByProcessingId(processingId: string): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM customer_settlements WHERE processingId = ?`, [processingId]);
    for (const r of rows) {
      await this.db.run(`DELETE FROM customer_settlements WHERE id = ?`, [r.id]);
      await this.outbox.add('customerSettlements', r.id, 'DELETE', { id: r.id });
    }
    this.refresh();
    this.triggerSync();
  }

  async addFromProcessing(params: {
    processingId: string;
    customerId: string;
    customerName: string;
    locationId: string;
    locationName: string;
    sourceLocation?: string;
    sourceLocationName?: string;
    outputs: { mineralId: string; mineralName: string; grade: 'low'|'medium'|'high'; quantity: number }[];
    date: string;
  }): Promise<string> {
    await this.db.waitReady();
    let sourceLoc = params.sourceLocation || params.sourceLocationName || '';
    if (!sourceLoc) {
      const procRows = await this.db.query(`SELECT sourceLocation, sourceLocationName, intakeId FROM mineral_processing WHERE id = ?`, [params.processingId]);
      if (procRows.length) {
        sourceLoc = procRows[0].sourceLocation || procRows[0].sourceLocationName || '';
        if (!sourceLoc && procRows[0].intakeId) {
          const intakeRows = await this.db.query(`SELECT sourceLocation, sourceLocationName FROM material_intakes WHERE id = ?`, [procRows[0].intakeId]);
          if (intakeRows.length) sourceLoc = intakeRows[0].sourceLocation || intakeRows[0].sourceLocationName || '';
        }
      }
    }
    const items: SettlementItem[] = [];
    let totalAmount = 0;
    let totalQuantity = 0;
    for (const out of params.outputs) {
      const qty = Number(out.quantity);
      const result = await this.getTotal(out.mineralId, params.locationId, out.grade, qty);
      const unitPrice = result.pricePerKg;
      const amount = result.total;
      items.push({ mineralId: out.mineralId, mineralName: out.mineralName, grade: out.grade, quantity: qty, unitPrice, amount });
      totalAmount += amount;
      totalQuantity += qty;
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full: any = {
      id,
      processingId: params.processingId,
      customerId: params.customerId,
      customerName: params.customerName,
      locationId: params.locationId,
      locationName: params.locationName,
      sourceLocation: sourceLoc,
      sourceLocationName: sourceLoc,
      items,
      totalQuantity,
      totalAmount,
      amountPaid: 0,
      balance: totalAmount,
      status: 'pending',
      date: params.date || new Date().toISOString().split('T')[0],
      createdAt,
      createdBy: this.auth.user()?.email || '',
    };
    await this.db.run(
      `INSERT INTO customer_settlements (id, processingId, customerId, customerName, locationId, locationName, sourceLocation, sourceLocationName, items, totalQuantity, totalAmount, amountPaid, balance, status, date, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, full.processingId, full.customerId, full.customerName, full.locationId, full.locationName, sourceLoc, sourceLoc, JSON.stringify(items), totalQuantity, totalAmount, 0, totalAmount, 'pending', full.date, createdAt, full.createdBy]
    );
    await this.outbox.add('customerSettlements', id, 'CREATE', full);
    await this.customerService.recalcCustomerTotals(params.customerId).catch(() => {});
    const itemsDesc = items.map(i => `${i.quantity}kg ${i.mineralName}(${i.grade}) @ ₦${i.unitPrice} = ₦${i.amount}`).join(', ');
    this.logAudit({
      action: 'CREATE',
      collection: 'customerSettlements',
      recordId: id,
      description: `Settlement from source ${sourceLoc} (shed ${params.locationName}) for ${params.customerName} → ${itemsDesc} | Total ₦${totalAmount}`,
    });
    this.refresh();
    this.triggerSync();
    return id;
  }

  async create(settlement: Omit<CustomerSettlement, 'id' | 'createdAt' | 'createdBy'>): Promise<string> {
    if (!settlement.items?.length) throw new Error('Settlement needs items');
    await this.db.waitReady();

    // FIXED: If page didn't pass source, fetch it from Processing -> Intake
    let sourceLoc = (settlement as any).sourceLocation || (settlement as any).sourceLocationName || '';
    if (!sourceLoc && (settlement as any).processingId) {
      const procRows = await this.db.query(`SELECT sourceLocation, sourceLocationName, intakeId FROM mineral_processing WHERE id = ?`, [(settlement as any).processingId]);
      if (procRows.length) {
        sourceLoc = procRows[0].sourceLocation || procRows[0].sourceLocationName || '';
        if (!sourceLoc && procRows[0].intakeId) {
          const intakeRows = await this.db.query(`SELECT sourceLocation, sourceLocationName FROM material_intakes WHERE id = ?`, [procRows[0].intakeId]);
          if (intakeRows.length) sourceLoc = intakeRows[0].sourceLocation || intakeRows[0].sourceLocationName || '';
        }
      }
    }

    const totalAmount = settlement.items.reduce((s, i) => s + Number(i.amount || 0), 0);
    const totalQuantity = settlement.items.reduce((s, i) => s + Number(i.quantity || 0), 0);
    const amountPaid = Number((settlement as any).amountPaid || 0);
    const balance = totalAmount - amountPaid;
    const status = balance <= 0 ? 'paid' : amountPaid > 0 ? 'partially-paid' : 'pending';
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full: any = {
      ...settlement,
      id,
      sourceLocation: sourceLoc,
      sourceLocationName: sourceLoc,
      totalAmount,
      totalQuantity,
      balance,
      status,
      date: settlement.date || new Date().toISOString().split('T')[0],
      createdAt,
      createdBy: this.auth.user()?.email || '',
    };
    await this.db.run(
      `INSERT INTO customer_settlements (id, processingId, customerId, customerName, locationId, locationName, sourceLocation, sourceLocationName, items, totalQuantity, totalAmount, amountPaid, balance, status, date, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, full.processingId ?? '', full.customerId, full.customerName, full.locationId, full.locationName, full.sourceLocation || '', full.sourceLocationName || '', JSON.stringify(full.items), totalQuantity, totalAmount, amountPaid, balance, status, full.date, createdAt, full.createdBy]
    );
    await this.outbox.add('customerSettlements', id, 'CREATE', full);
    await this.customerService.recalcCustomerTotals(settlement.customerId).catch(() => {});
    const itemsDesc = settlement.items.map(i => `${i.quantity}kg ${i.mineralName}(${i.grade}) @ ₦${i.unitPrice} = ₦${i.amount}`).join(', ');
    this.logAudit({
      action: 'CREATE',
      collection: 'customerSettlements',
      recordId: id,
      description: `Settlement for ${settlement.customerName} from source ${full.sourceLocation} (shed ${settlement.locationName}) → ${itemsDesc} | Total ₦${totalAmount} | Balance ₦${balance}`,
    });
    this.refresh();
    this.triggerSync();
    return id;
  }

  async updatePayment(id: string, amountPaid: number, balance: number, status: 'pending' | 'partially-paid' | 'paid'): Promise<void> {
    await this.db.waitReady();
    const old = await this.getById(id);
    if (!old) throw new Error('Settlement not found');
    await this.db.run(`UPDATE customer_settlements SET amountPaid = ?, balance = ?, status = ?, sync_status = 'pending' WHERE id = ?`, [amountPaid, balance, status, id]);
    const updated = { ...old, amountPaid, balance, status } as any;
    await this.outbox.add('customerSettlements', id, 'UPDATE', updated);
    if (amountPaid > 0) {
      const paymentId = crypto.randomUUID();
      const paymentDate = new Date().toISOString().split('T')[0];
      const payment: any = {
        id: paymentId,
        settlementId: id,
        customerId: old.customerId || '',
        customerName: old.customerName || '',
        amountPaid,
        balance,
        status,
        paymentDate,
        createdAt: new Date().toISOString(),
        createdBy: this.auth.user()?.email || '',
      };
      await this.db.run(
        `INSERT INTO customer_payments (id, settlementId, customerId, customerName, amountPaid, balance, status, paymentDate, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [paymentId, id, payment.customerId, payment.customerName, amountPaid, balance, status, paymentDate, payment.createdAt, payment.createdBy]
      );
      await this.outbox.add('customerPayments', paymentId, 'CREATE', payment);
      this.expenseService.addFromCustomerPayment({
        id: paymentId,
        customerName: old.customerName || '',
        settlementId: id,
        amountPaid,
        paymentDate,
      }).catch(() => {});
    }
    await this.customerService.recalcCustomerTotals(old.customerId).catch(() => {});
    this.logAudit({
      action: 'UPDATE',
      collection: 'customerSettlements',
      recordId: id,
      description: `Payment — Paid ₦${amountPaid}, Balance ₦${balance}, Status ${status}`,
    });
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<CustomerSettlement | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM customer_settlements WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
