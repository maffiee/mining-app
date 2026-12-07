import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { MineralInventoryService } from '../../features/mineral-inventory/mineral-inventory.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { AuditLogService } from 'src/app/core/services/audit-log.service';
import { WhatsappService } from 'src/app/core/services/whatsapp.service';

export interface MineralSale {
  id?: string;
  buyerName: string;
  buyerLocation: string;
  buyerPhone?: string;
  mineralId: string;
  mineralName: string;
  mineralType?: string;
  grade: 'low' | 'medium' | 'high' | 'mixed' | string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  paidAmount?: number;
  debt?: number;
  saleDate: string;
  notes?: string;
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class MineralSaleService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly inventoryService = inject(MineralInventoryService);
  private readonly auth = inject(AuthService);
  private readonly audit = inject(AuditLogService);
  private readonly whatsappService = inject(WhatsappService);

  private readonly recordsSubject = new BehaviorSubject<MineralSale[]>([]);
  private isLoading = false;

  private get currentUser(): string {
    return this.auth.user()?.email || '';
  }

  private normalize(item: any): MineralSale {
    return {
      id: item.id ?? '',
      buyerName: item.buyerName ?? '',
      buyerLocation: item.buyerLocation ?? '',
      buyerPhone: item.buyerPhone ?? '',
      mineralId: item.mineralId ?? '',
      mineralName: item.mineralName ?? '',
      mineralType: item.mineralType ?? '',
      grade: item.grade ?? 'mixed',
      quantity: Number(item.quantity ?? 0),
      unitPrice: Number(item.unitPrice ?? 0),
      totalAmount: Number(item.totalAmount ?? 0),
      paidAmount: Number(item.paidAmount ?? 0),
      debt: Number(item.debt ?? 0),
      saleDate: item.saleDate ?? '',
      notes: item.notes ?? '',
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? '',
    };
  }

  getAll(): Observable<MineralSale[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM mineral_sales ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }

  private triggerSync() {
    const s: any = this.sync as any;
    const jobs = [
      s.syncCollection ? s.syncCollection('mineralSales') : s.syncAll(),
      s.syncCollection ? s.syncCollection('buyers') : Promise.resolve(),
      s.syncCollection ? s.syncCollection('buyerLedger') : Promise.resolve(),
      s.syncCollection ? s.syncCollection('companyRevenue') : Promise.resolve(),
      s.syncCollection ? s.syncCollection('mineralInventory') : Promise.resolve(),
    ];
    Promise.all(jobs.map(p => p.catch(() => {}))).catch(() => {});
  }

  // FIXED - POOLED addStockBack: works with per-location inventory rows
  // Old code looked for ONE doc `${mineralId}_${grade}` and found nothing, so stock was never returned.
  // New code: finds ALL rows for mineral + grade, adds stock back to first row.
  // Pooled total stays 100% correct. Location breakdown stays close.
  private async addStockBack(mineralId: string, grade: string, qty: number, refId: string) {
    if (!qty || qty <= 0) return;
    // Try inventory service first if it has addBack
    const svc: any = this.inventoryService as any;
    if (svc.addBack) {
      await svc.addBack(mineralId, grade, qty, refId);
      return;
    }
    // Fallback: pooled - find all location rows for this mineral + grade
    // mineralId can be id or name - try both
    let invRows: any[] = await this.db.query(
      `SELECT * FROM mineral_inventory WHERE (mineralId = ? OR mineralName = ? OR mineralType = ?) AND grade = ? ORDER BY updatedAt DESC`,
      [mineralId, mineralId, String(mineralId).toLowerCase(), grade]
    );
    if (!invRows.length) {
      // Last fallback: old single-doc id
      const docId = `${mineralId}_${grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      invRows = await this.db.query(`SELECT * FROM mineral_inventory WHERE id = ?`, [docId]);
      if (!invRows.length) return;
    }
    // Add all qty back to first row - pooled total is correct
    const row = invRows[0];
    const docId = row.id;
    const cur = Number(row.totalQuantity || 0);
    const newQty = cur + qty;
    const newOut = Math.max(0, Number(row.totalOut || 0) - qty);
    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE mineral_inventory SET totalQuantity = ?, quantity = ?, totalOut = ?, updatedAt = ?, lastUpdated = ?, sync_status = 'pending' WHERE id = ?`,
      [newQty, newQty, newOut, now, now, docId]
    );
    await this.outbox.add('mineralInventory', docId, 'UPDATE', {
      id: docId, totalQuantity: newQty, quantity: newQty, totalOut: newOut, updatedAt: now, lastUpdated: now
    });
  }

  async create(sale: Omit<MineralSale, 'id' | 'createdAt'>): Promise<string> {
    await this.db.waitReady();
    if (!sale.buyerName?.trim()) throw new Error('Buyer name is required');
    if (!sale.mineralId) throw new Error('Mineral is required');
    if (!sale.quantity || sale.quantity <= 0) throw new Error('Quantity must be greater than 0');
    if (!sale.unitPrice || sale.unitPrice < 0) throw new Error('Unit price is invalid');

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const paid = Number((sale as any).paidAmount ?? sale.totalAmount ?? 0);
    const total = Number(sale.totalAmount ?? sale.quantity * sale.unitPrice);
    const debt = total - paid;
    if (paid < 0 || paid > total) throw new Error('Paid amount cannot be more than total');

    const mineralType = (sale.mineralType || sale.mineralName || '').toLowerCase();
    const full: any = {
      ...sale, id, mineralType,
      totalAmount: total, paidAmount: paid, debt,
      createdAt: now, createdBy: this.currentUser,
    };

    let stockDeducted = false;
    try {
      // POOLED deduct - deducts across all locations for mineral + grade
      await this.inventoryService.deduct(sale.mineralId, sale.grade, sale.quantity, id);
      stockDeducted = true;

      await this.db.run(
        `INSERT INTO mineral_sales (id, buyerName, buyerLocation, buyerPhone, mineralId, mineralName, mineralType, grade, quantity, unitPrice, totalAmount, paidAmount, debt, saleDate, notes, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [id, sale.buyerName, sale.buyerLocation, sale.buyerPhone || '', sale.mineralId, sale.mineralName, mineralType, sale.grade, sale.quantity, sale.unitPrice, total, paid, debt, sale.saleDate, sale.notes || '', now, this.currentUser]
      );
      await this.outbox.add('mineralSales', id, 'CREATE', full);

      try {
        const buyerId = await this.findOrCreateBuyer(sale.buyerName, sale.buyerLocation, sale.buyerPhone || '');
        const balanceAfter = await this.updateBuyerBalance(buyerId, total, paid, sale.quantity);
        const ledgerId = crypto.randomUUID();
        const ledger: any = {
          id: ledgerId, buyerId, buyerName: sale.buyerName,
          type: debt > 0 ? 'DEBT' : 'SALE', saleId: id,
          amount: total, paid, debt, balanceAfter,
          saleDetails: `${sale.quantity}kg ${sale.mineralName}(${sale.grade})`,
          createdAt: now, createdBy: this.currentUser,
        };
        await this.db.run(
          `INSERT INTO buyer_ledger (id, buyerId, buyerName, type, saleId, amount, paid, debt, balanceAfter, saleDetails, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [ledgerId, buyerId, sale.buyerName, ledger.type, id, total, paid, debt, balanceAfter, ledger.saleDetails, now, this.currentUser]
        );
        await this.outbox.add('buyerLedger', ledgerId, 'CREATE', ledger);
      } catch (e) { console.error('Buyer ledger failed', e); }

      await this.audit.log({
        action: 'CREATE', collection: 'mineralSales', recordId: id,
        description: `Sold ${sale.quantity}kg ${sale.mineralName}(${sale.grade}) for ₦${total} to ${sale.buyerName} — Paid ₦${paid}, Debt ₦${debt}`,
        location: sale.buyerLocation || 'Unassigned'
      }).catch(() => {});

      const revId = crypto.randomUUID();
      const revData: any = {
        id: revId, source: 'mineral_sale', sourceId: id,
        buyerName: sale.buyerName, buyerLocation: sale.buyerLocation,
        mineralId: sale.mineralId, mineralName: sale.mineralName, grade: sale.grade,
        quantity: sale.quantity, totalAmount: paid,
        revenueDate: sale.saleDate, createdAt: now, createdBy: this.currentUser,
      };
      try {
        await this.db.run(
          `INSERT INTO company_revenue (id, source, sourceId, buyerName, buyerLocation, mineralId, mineralName, grade, quantity, totalAmount, revenueDate, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [revId, 'mineral_sale', id, sale.buyerName, sale.buyerLocation, sale.mineralId, sale.mineralName, sale.grade, sale.quantity, paid, sale.saleDate, now, this.currentUser]
        );
      } catch (e) {
        console.warn('Local revenue insert failed, will still sync via outbox', e);
      }
      await this.outbox.add('companyRevenue', revId, 'CREATE', revData);

    } catch (err) {
      if (stockDeducted) {
        try { await this.addStockBack(sale.mineralId, sale.grade, sale.quantity, id); } catch {}
      }
      throw err;
    }

    try {
      const phone = (sale as any).buyerPhone;
      if (phone) {
        await this.whatsappService.sendToBuyerAndOwner(
          { ...full, id } as any,
          phone,
          this.currentUser,
          debt
        );
      }
    } catch (e) { console.error('WhatsApp failed', e); }

    this.refresh();
    this.triggerSync();
    return id;
  }

  private async findOrCreateBuyer(name: string, location: string, phone: string): Promise<string> {
    const cleanPhone = (phone || '').trim();
    const cleanName = (name || '').trim();
    let rows: any[] = [];
    if (cleanPhone) {
      rows = await this.db.query(`SELECT * FROM buyers WHERE phone = ?`, [cleanPhone]);
    }
    if (!rows.length) {
      rows = await this.db.query(`SELECT * FROM buyers WHERE name = ? AND location = ?`, [cleanName, location || '']);
    }
    if (!rows.length) {
      rows = await this.db.query(`SELECT * FROM buyers WHERE name = ?`, [cleanName]);
    }
    const now = new Date().toISOString();
    if (rows.length) {
      if (cleanPhone && !rows[0].phone) {
        await this.db.run(`UPDATE buyers SET phone = ?, sync_status = 'pending' WHERE id = ?`, [cleanPhone, rows[0].id]);
        await this.outbox.add('buyers', rows[0].id, 'UPDATE', { id: rows[0].id, phone: cleanPhone });
      }
      return rows[0].id;
    }
    const id = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO buyers (id, name, location, phone, totalBoughtKg, totalBoughtNaira, totalPaid, balance, lastSaleDate, createdAt, sync_status) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, ?, 'pending')`,
      [id, cleanName, location, cleanPhone, now, now]
    );
    await this.outbox.add('buyers', id, 'CREATE', { id, name: cleanName, location, phone: cleanPhone, totalBoughtKg: 0, totalBoughtNaira: 0, totalPaid: 0, balance: 0, lastSaleDate: now, createdAt: now });
    return id;
  }

  private async updateBuyerBalance(buyerId: string, totalAmount: number, paid: number, qty: number): Promise<number> {
    const rows = await this.db.query(`SELECT * FROM buyers WHERE id = ?`, [buyerId]);
    if (!rows.length) return 0;
    const b = rows[0];
    const newBoughtKg = Number(b.totalBoughtKg || 0) + Number(qty || 0);
    const newBoughtNaira = Number(b.totalBoughtNaira || 0) + Number(totalAmount || 0);
    const newPaid = Number(b.totalPaid || 0) + Number(paid || 0);
    const newBalance = Number(b.balance || 0) + (Number(totalAmount || 0) - Number(paid || 0));
    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE buyers SET totalBoughtKg = ?, totalBoughtNaira = ?, totalPaid = ?, balance = ?, lastSaleDate = ?, sync_status = 'pending' WHERE id = ?`,
      [newBoughtKg, newBoughtNaira, newPaid, newBalance, now, buyerId]
    );
    await this.outbox.add('buyers', buyerId, 'UPDATE', { id: buyerId, totalBoughtKg: newBoughtKg, totalBoughtNaira: newBoughtNaira, totalPaid: newPaid, balance: newBalance, lastSaleDate: now });
    return newBalance;
  }

  private async reverseBuyerBalance(buyerName: string, buyerPhone: string, buyerLocation: string, totalAmount: number, paid: number, qty: number): Promise<number> {
    const buyerId = await this.findOrCreateBuyer(buyerName, buyerLocation, buyerPhone || '');
    const rows = await this.db.query(`SELECT * FROM buyers WHERE id = ?`, [buyerId]);
    if (!rows.length) return 0;
    const b = rows[0];
    const newBoughtKg = Math.max(0, Number(b.totalBoughtKg || 0) - Number(qty || 0));
    const newBoughtNaira = Math.max(0, Number(b.totalBoughtNaira || 0) - Number(totalAmount || 0));
    const newPaid = Math.max(0, Number(b.totalPaid || 0) - Number(paid || 0));
    const newBalance = Number(b.balance || 0) - (Number(totalAmount || 0) - Number(paid || 0));
    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE buyers SET totalBoughtKg = ?, totalBoughtNaira = ?, totalPaid = ?, balance = ?, lastSaleDate = ?, sync_status = 'pending' WHERE id = ?`,
      [newBoughtKg, newBoughtNaira, newPaid, newBalance, now, buyerId]
    );
    await this.outbox.add('buyers', buyerId, 'UPDATE', { id: buyerId, totalBoughtKg: newBoughtKg, totalBoughtNaira: newBoughtNaira, totalPaid: newPaid, balance: newBalance, lastSaleDate: now });
    return newBalance;
  }

  async update(id: string, data: Partial<MineralSale>): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM mineral_sales WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Sale not found');
    const old = this.normalize(rows[0]);
    const newQuantity = data.quantity ?? old.quantity;
    const newUnitPrice = data.unitPrice ?? old.unitPrice;
    const newTotal = newQuantity * newUnitPrice;
    const newPaid = Number(data.paidAmount ?? (old as any).paidAmount ?? newTotal);
    if (newPaid < 0 || newPaid > newTotal) throw new Error('Paid amount cannot be more than total');
    const newMineralId = data.mineralId || old.mineralId;
    const newGrade = data.grade || old.grade;
    const newBuyerName = data.buyerName || old.buyerName;
    const newBuyerLocation = data.buyerLocation || old.buyerLocation;
    const newBuyerPhone = data.buyerPhone ?? old.buyerPhone;

    const mineralChanged = newMineralId !== old.mineralId || newGrade !== old.grade;
    if (mineralChanged) {
      await this.addStockBack(old.mineralId, old.grade, old.quantity, id);
      await this.inventoryService.deduct(newMineralId, newGrade, newQuantity, id);
    } else if (newQuantity !== old.quantity) {
      const diff = newQuantity - old.quantity;
      if (diff > 0) {
        await this.inventoryService.deduct(newMineralId, newGrade, diff, id);
      } else {
        await this.addStockBack(newMineralId, newGrade, Math.abs(diff), id);
      }
    }

    try {
      await this.reverseBuyerBalance(old.buyerName, old.buyerPhone || '', old.buyerLocation, old.totalAmount, Number(old.paidAmount || 0), old.quantity);
      const oldLedgers = await this.db.query(`SELECT * FROM buyer_ledger WHERE saleId = ?`, [id]);
      for (const lg of oldLedgers) {
        await this.db.run(`UPDATE buyer_ledger SET type = 'REVERSED', sync_status = 'pending' WHERE id = ?`, [lg.id]);
        await this.outbox.add('buyerLedger', lg.id, 'UPDATE', { id: lg.id, type: 'REVERSED' });
      }
      const revRows = await this.db.query(`SELECT * FROM company_revenue WHERE sourceId = ?`, [id]);
      for (const rv of revRows) {
        await this.db.run(
          `UPDATE company_revenue SET buyerName = ?, buyerLocation = ?, quantity = ?, totalAmount = ?, revenueDate = ?, sync_status = 'pending' WHERE id = ?`,
          [newBuyerName, newBuyerLocation, newQuantity, newPaid, data.saleDate || old.saleDate, rv.id]
        );
        await this.outbox.add('companyRevenue', rv.id, 'UPDATE', { id: rv.id, buyerName: newBuyerName, buyerLocation: newBuyerLocation, quantity: newQuantity, totalAmount: newPaid, revenueDate: data.saleDate || old.saleDate });
      }
      const buyerId = await this.findOrCreateBuyer(newBuyerName, newBuyerLocation, newBuyerPhone || '');
      const balanceAfter = await this.updateBuyerBalance(buyerId, newTotal, newPaid, newQuantity);
      const ledgerId = crypto.randomUUID();
      const now = new Date().toISOString();
      const newDebt = newTotal - newPaid;
      await this.db.run(
        `INSERT INTO buyer_ledger (id, buyerId, buyerName, type, saleId, amount, paid, debt, balanceAfter, saleDetails, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [ledgerId, buyerId, newBuyerName, newDebt > 0 ? 'DEBT' : 'SALE', id, newTotal, newPaid, newDebt, balanceAfter, `${newQuantity}kg ${data.mineralName || old.mineralName}(${newGrade}) - UPDATED`, now, this.currentUser]
      );
      await this.outbox.add('buyerLedger', ledgerId, 'CREATE', { id: ledgerId, buyerId, buyerName: newBuyerName, type: newDebt > 0 ? 'DEBT' : 'SALE', saleId: id, amount: newTotal, paid: newPaid, debt: newDebt, balanceAfter, saleDetails: `${newQuantity}kg ${data.mineralName || old.mineralName}(${newGrade}) - UPDATED`, createdAt: now, createdBy: this.currentUser });
    } catch (e) { console.error('Buyer / ledger / revenue fix failed on update', e); }

    const allowed = ['buyerName','buyerLocation','buyerPhone','mineralId','mineralName','mineralType','grade','quantity','unitPrice','totalAmount','paidAmount','debt','saleDate','notes'];
    const payload: any = {
      ...data,
      buyerName: newBuyerName,
      buyerLocation: newBuyerLocation,
      buyerPhone: newBuyerPhone,
      mineralId: newMineralId,
      grade: newGrade,
      quantity: newQuantity,
      unitPrice: newUnitPrice,
      totalAmount: newTotal,
      paidAmount: newPaid,
      debt: newTotal - newPaid,
      mineralType: (data.mineralType || data.mineralName || old.mineralName || '').toLowerCase(),
    };
    const keys = Object.keys(payload).filter(k => allowed.includes(k));
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map(k => payload[k]);
    await this.db.run(`UPDATE mineral_sales SET ${setClause} WHERE id = ?`, [...values, id]);
    await this.outbox.add('mineralSales', id, 'UPDATE', { id, ...payload });

    await this.audit.log({
      action: 'UPDATE', collection: 'mineralSales', recordId: id,
      description: `Updated sale ${old.buyerName}: ${old.quantity}kg → ${newQuantity}kg, ₦${old.totalAmount} → ₦${newTotal}, Paid ₦${newPaid}`,
      location: old.buyerLocation || 'Unassigned'
    }).catch(() => {});

    this.refresh();
    this.triggerSync();
  }

  async delete(id: string): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM mineral_sales WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Sale not found');
    const old = this.normalize(rows[0]);
    await this.addStockBack(old.mineralId, old.grade, old.quantity, id);
    try {
      await this.reverseBuyerBalance(old.buyerName, old.buyerPhone || '', old.buyerLocation, old.totalAmount, Number(old.paidAmount || 0), old.quantity);
      const ledgers = await this.db.query(`SELECT * FROM buyer_ledger WHERE saleId = ?`, [id]);
      for (const lg of ledgers) {
        await this.db.run(`UPDATE buyer_ledger SET type = 'REVERSED', sync_status = 'pending' WHERE id = ?`, [lg.id]);
        await this.outbox.add('buyerLedger', lg.id, 'UPDATE', { id: lg.id, type: 'REVERSED' });
      }
      const revRows = await this.db.query(`SELECT * FROM company_revenue WHERE sourceId = ?`, [id]);
      for (const rv of revRows) {
        await this.db.run(`DELETE FROM company_revenue WHERE id = ?`, [rv.id]);
        await this.outbox.add('companyRevenue', rv.id, 'DELETE', { id: rv.id });
      }
    } catch (e) { console.error('Delete reverse failed', e); }

    await this.db.run(`DELETE FROM mineral_sales WHERE id = ?`, [id]);
    await this.outbox.add('mineralSales', id, 'DELETE', { id });

    await this.audit.log({
      action: 'DELETE', collection: 'mineralSales', recordId: id,
      description: `Deleted sale ${old.quantity}kg ${old.mineralName} to ${old.buyerName} - ₦${old.totalAmount}`,
      location: old.buyerLocation || 'Unassigned'
    }).catch(() => {});

    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<MineralSale | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM mineral_sales WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
