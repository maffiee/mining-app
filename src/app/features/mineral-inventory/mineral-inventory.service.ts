import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

export interface MineralInventory {
  id: string;
  mineralId: string;
  mineralName: string;
  mineralType?: string;
  grade: 'low' | 'medium' | 'high' | 'raw' | 'mixed' | string;
  totalQuantity: number;
  quantity?: number;
  unit: string;
  totalIn: number;
  totalOut: number;
  wastageTracked: number;
  locationName?: string;
  updatedAt?: any;
  lastUpdated?: any;
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class MineralInventoryService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  private readonly recordsSubject = new BehaviorSubject<MineralInventory[]>([]);
  private isLoading = false;

  private normalize(item: any): MineralInventory {
    return {
      id: item.id ?? '',
      mineralId: item.mineralId ?? '',
      mineralName: item.mineralName ?? '',
      mineralType: item.mineralType ?? '',
      grade: item.grade ?? 'mixed',
      totalQuantity: Number(item.totalQuantity ?? 0),
      quantity: Number(item.quantity ?? item.totalQuantity ?? 0),
      unit: item.unit ?? 'kg',
      totalIn: Number(item.totalIn ?? 0),
      totalOut: Number(item.totalOut ?? 0),
      wastageTracked: Number(item.wastageTracked ?? 0),
      locationName: item.locationName ?? '',
      updatedAt: item.updatedAt,
      lastUpdated: item.lastUpdated,
      createdAt: item.createdAt,
    };
  }

  getAll(): Observable<MineralInventory[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM mineral_inventory ORDER BY mineralName ASC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() {
    this.sync.syncCollection('mineralInventory').catch(() => {});
    this.sync.syncCollection('inventoryTransactions').catch(() => {});
  }

  // POOLED: Key is mineral + grade ONLY. Location does NOT split stock.
  // Gold Medium from Jos + Rayfield + Bauchi = ONE row: gold_medium
  private docIdFor(mineralId: string, grade: string, _locationName?: string): string {
    return `${mineralId}_${grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  }

  private typeFor(out: any): string {
    return (out.mineralType || out.mineralName || '').toLowerCase();
  }

  async addFromProcessing(processing: any): Promise<void> {
    const outputs = processing.outputs || [];
    const locationName = processing.locationName || '';
    const wastage = Number(processing.wastage || 0);
    const processingId = processing.id || '';
    if (!outputs.length) return;
    for (const out of outputs) {
      await this.addSingle(out, processingId, locationName, wastage / outputs.length);
    }
    this.refresh();
    this.triggerSync();
  }

  private async addSingle(out: any, processingId: string, locationName: string, wastagePart: number) {
    await this.db.waitReady();
    const mineralId = out.mineralId;
    const grade = out.grade || 'mixed';
    const qty = Number(out.quantity || 0);
    if (!qty || qty <= 0) return;

    // POOLED: same docId no matter the location
    const docId = this.docIdFor(mineralId, grade);
    const now = new Date().toISOString();
    const rows = await this.db.query(`SELECT * FROM mineral_inventory WHERE id = ?`, [docId]);
    const prev = rows.length ? Number(rows[0].totalQuantity || 0) : 0;
    const newQty = prev + qty;
    const prevIn = rows.length ? Number(rows[0].totalIn || 0) : 0;
    const prevWastage = rows.length ? Number(rows[0].wastageTracked || 0) : 0;
    const mineralType = this.typeFor(out);

    if (rows.length) {
      await this.db.run(
        `UPDATE mineral_inventory SET totalQuantity = ?, quantity = ?, totalIn = ?, wastageTracked = ?, lastUpdated = ?, updatedAt = ?, mineralName = ?, mineralType = ?, locationName = ?, sync_status = 'pending' WHERE id = ?`,
        [newQty, newQty, prevIn + qty, prevWastage + wastagePart, now, now, out.mineralName, mineralType, 'All Locations', docId]
      );
      await this.outbox.add('mineralInventory', docId, 'UPDATE', {
        id: docId, totalQuantity: newQty, quantity: newQty, totalIn: prevIn + qty,
        wastageTracked: prevWastage + wastagePart, lastUpdated: now, updatedAt: now,
        mineralName: out.mineralName, mineralType, locationName: 'All Locations',
      });
    } else {
      const full: any = {
        id: docId, mineralId, mineralName: out.mineralName, mineralType,
        grade, totalQuantity: qty, quantity: qty, unit: 'kg', totalIn: qty, totalOut: 0,
        wastageTracked: wastagePart, locationName: 'All Locations', createdAt: now, lastUpdated: now, updatedAt: now,
      };
      await this.db.run(
        `INSERT INTO mineral_inventory (id, mineralId, mineralName, mineralType, grade, totalQuantity, quantity, unit, totalIn, totalOut, wastageTracked, locationName, createdAt, lastUpdated, updatedAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [docId, mineralId, out.mineralName, mineralType, grade, qty, qty, 'kg', qty, 0, wastagePart, 'All Locations', now, now, now]
      );
      await this.outbox.add('mineralInventory', docId, 'CREATE', full);
    }

    const txId = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO inventory_transactions (id, mineralId, mineralName, grade, type, quantity, previousQty, newQty, referenceId, referenceType, createdAt, sync_status) VALUES (?, ?, ?, ?, 'IN', ?, ?, ?, ?, 'processing', ?, 'pending')`,
      [txId, mineralId, out.mineralName, grade, qty, prev, newQty, processingId, now]
    );
    await this.outbox.add('inventoryTransactions', txId, 'CREATE', {
      id: txId, mineralId, mineralName: out.mineralName, grade, type: 'IN', quantity: qty,
      previousQty: prev, newQty, referenceId: processingId, referenceType: 'processing', createdAt: now,
    });
  }

  async removeByProcessingId(processingId: string): Promise<void> {
    await this.db.waitReady();
    let outputs: any[] = [];
    try {
      const procRows = await this.db.query(`SELECT * FROM mineral_processing WHERE id = ?`, [processingId]);
      if (procRows.length) {
        const raw = procRows[0].outputs;
        outputs = typeof raw === 'string' ? JSON.parse(raw) : (raw || []);
      }
    } catch {}

    if (outputs.length === 0) {
      const txRows = await this.db.query(
        `SELECT * FROM inventory_transactions WHERE referenceId = ? AND type = 'IN'`,
        [processingId]
      );
      outputs = txRows.map((d: any) => ({ mineralId: d.mineralId, mineralName: d.mineralName, grade: d.grade, quantity: d.quantity }));
    }
    if (outputs.length === 0) return;

    for (const out of outputs) {
      const docId = this.docIdFor(out.mineralId, out.grade);
      const rows = await this.db.query(`SELECT * FROM mineral_inventory WHERE id = ?`, [docId]);
      if (!rows.length) continue;
      const current = Number(rows[0].totalQuantity || 0);
      const qty = Number(out.quantity || 0);
      const newQty = Math.max(0, current - qty);
      const now = new Date().toISOString();
      const prevIn = Number(rows[0].totalIn || 0);

      await this.db.run(
        `UPDATE mineral_inventory SET totalQuantity = ?, quantity = ?, totalIn = ?, updatedAt = ?, lastUpdated = ?, sync_status = 'pending' WHERE id = ?`,
        [newQty, newQty, Math.max(0, prevIn - qty), now, now, docId]
      );
      await this.outbox.add('mineralInventory', docId, 'UPDATE', {
        id: docId, totalQuantity: newQty, quantity: newQty, totalIn: Math.max(0, prevIn - qty), updatedAt: now, lastUpdated: now,
      });

      const txId = crypto.randomUUID();
      await this.db.run(
        `INSERT INTO inventory_transactions (id, mineralId, mineralName, grade, type, subType, quantity, previousQty, newQty, referenceId, referenceType, createdAt, sync_status) VALUES (?, ?, ?, ?, 'OUT', 'reversal', ?, ?, ?, ?, 'processing-reversal', ?, 'pending')`,
        [txId, out.mineralId, out.mineralName, out.grade, qty, current, newQty, processingId, now]
      );
      await this.outbox.add('inventoryTransactions', txId, 'CREATE', {
        id: txId, mineralId: out.mineralId, mineralName: out.mineralName, grade: out.grade,
        type: 'OUT', subType: 'reversal', quantity: qty, previousQty: current, newQty,
        referenceId: processingId, referenceType: 'processing-reversal', createdAt: now,
      });
    }
    this.refresh();
    this.triggerSync();
  }

  // POOLED deduct for SALES - ONE row, simple subtract
  async deduct(mineralId: string, grade: string, qty: number, saleId?: string, _locationName?: string): Promise<void> {
    await this.db.waitReady();
    if (!qty || qty <= 0) throw new Error('Quantity must be greater than 0');

    const docId = this.docIdFor(mineralId, grade);
    const rows = await this.db.query(`SELECT * FROM mineral_inventory WHERE id = ?`, [docId]);
    if (!rows.length) throw new Error(`No stock for ${mineralId} ${grade}`);

    const row = rows[0];
    const current = Number(row.totalQuantity || 0);
    if (current < qty) throw new Error(`Insufficient stock: ${current}kg available, ${qty}kg requested`);

    const newQty = current - qty;
    const prevOut = Number(row.totalOut || 0);
    const now = new Date().toISOString();

    await this.db.run(
      `UPDATE mineral_inventory SET totalQuantity = ?, quantity = ?, totalOut = ?, updatedAt = ?, lastUpdated = ?, sync_status = 'pending' WHERE id = ?`,
      [newQty, newQty, prevOut + qty, now, now, docId]
    );
    await this.outbox.add('mineralInventory', docId, 'UPDATE', {
      id: docId, totalQuantity: newQty, quantity: newQty, totalOut: prevOut + qty, updatedAt: now, lastUpdated: now,
    });

    const txId = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO inventory_transactions (id, mineralId, grade, type, quantity, previousQty, newQty, referenceId, referenceType, createdAt, sync_status) VALUES (?, ?, ?, 'OUT', ?, ?, ?, ?, 'sale', ?, 'pending')`,
      [txId, mineralId, grade, qty, current, newQty, saleId || '', now]
    );
    await this.outbox.add('inventoryTransactions', txId, 'CREATE', {
      id: txId, mineralId, grade, type: 'OUT', quantity: qty, previousQty: current, newQty,
      referenceId: saleId || '', referenceType: 'sale', createdAt: now,
    });
    this.refresh();
    this.triggerSync();
  }

  // POOLED addBack - ONE row, simple add
  async addBack(mineralId: string, grade: string, qty: number, saleId?: string, _locationName?: string): Promise<void> {
    await this.db.waitReady();
    if (!qty || qty <= 0) return;
    const docId = this.docIdFor(mineralId, grade);
    const rows = await this.db.query(`SELECT * FROM mineral_inventory WHERE id = ?`, [docId]);
    if (!rows.length) return;
    const row = rows[0];
    const current = Number(row.totalQuantity || 0);
    const newQty = current + qty;
    const newOut = Math.max(0, Number(row.totalOut || 0) - qty);
    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE mineral_inventory SET totalQuantity = ?, quantity = ?, totalOut = ?, updatedAt = ?, lastUpdated = ?, sync_status = 'pending' WHERE id = ?`,
      [newQty, newQty, newOut, now, now, docId]
    );
    await this.outbox.add('mineralInventory', docId, 'UPDATE', {
      id: docId, totalQuantity: newQty, quantity: newQty, totalOut: newOut, updatedAt: now, lastUpdated: now,
    });

    const txId = crypto.randomUUID();
    await this.db.run(
      `INSERT INTO inventory_transactions (id, mineralId, mineralName, grade, type, subType, quantity, previousQty, newQty, referenceId, referenceType, createdAt, sync_status) VALUES (?, ?, ?, ?, 'IN', 'sale-reversal', ?, ?, ?, ?, 'sale-reversal', ?, 'pending')`,
      [txId, mineralId, row.mineralName || '', grade, qty, current, newQty, saleId || '', now]
    );
    await this.outbox.add('inventoryTransactions', txId, 'CREATE', {
      id: txId, mineralId, mineralName: row.mineralName || '', grade, type: 'IN', subType: 'sale-reversal',
      quantity: qty, previousQty: current, newQty, referenceId: saleId || '', referenceType: 'sale-reversal', createdAt: now,
    });
    this.refresh();
    this.triggerSync();
  }

  // ONE-TIME MIGRATION: Merge old split rows (tin_mixed_jos + tin_mixed_bauchi) into ONE pooled row (tin_mixed)
  // Call this ONCE after updating the file, then your old data is fixed.
  async recalculateAll(): Promise<void> {
    await this.db.waitReady();
    const allRows = await this.db.query(`SELECT * FROM mineral_inventory`);
    const procRows = await this.db.query(`SELECT * FROM mineral_processing`);
    const salesRows = await this.db.query(`SELECT * FROM mineral_sales`).catch(() => []);

    // 1. Merge all existing inventory rows by mineral + grade
    const merged = new Map<string, any>();
    for (const r of allRows) {
      const key = `${r.mineralId}_${r.grade}`.toLowerCase();
      const docId = this.docIdFor(r.mineralId, r.grade);
      const existing = merged.get(key) || {
        id: docId, mineralId: r.mineralId, mineralName: r.mineralName,
        mineralType: r.mineralType || r.mineralName?.toLowerCase(),
        grade: r.grade, totalQuantity: 0, quantity: 0, totalIn: 0, totalOut: 0,
        wastageTracked: 0, locationName: 'All Locations',
      };
      existing.totalQuantity += Number(r.totalQuantity || 0);
      existing.quantity = existing.totalQuantity;
      existing.totalIn += Number(r.totalIn || 0);
      existing.totalOut += Number(r.totalOut || 0);
      existing.wastageTracked += Number(r.wastageTracked || 0);
      merged.set(key, existing);
    }

    const now = new Date().toISOString();
    // 2. Delete ALL old rows (including split ones like tin_mixed_jos)
    for (const r of allRows) {
      await this.db.run(`DELETE FROM mineral_inventory WHERE id = ?`, [r.id]);
      await this.outbox.add('mineralInventory', r.id, 'DELETE', { id: r.id }).catch(() => {});
    }

    // 3. Insert ONE pooled row per mineral + grade
    for (const val of merged.values()) {
      const qty = Math.max(0, val.totalQuantity);
      await this.db.run(
        `INSERT INTO mineral_inventory (id, mineralId, mineralName, mineralType, grade, totalQuantity, quantity, unit, totalIn, totalOut, wastageTracked, locationName, updatedAt, lastUpdated, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, 'kg', ?, ?, ?, ?, ?, ?, 'pending')`,
        [val.id, val.mineralId, val.mineralName, val.mineralType, val.grade, qty, qty, val.totalIn, val.totalOut, val.wastageTracked, 'All Locations', now, now]
      );
      await this.outbox.add('mineralInventory', val.id, 'CREATE', {
        id: val.id, mineralId: val.mineralId, mineralName: val.mineralName,
        mineralType: val.mineralType, grade: val.grade, locationName: 'All Locations',
        totalQuantity: qty, quantity: qty, unit: 'kg', totalIn: val.totalIn, totalOut: val.totalOut,
        wastageTracked: val.wastageTracked, updatedAt: now, lastUpdated: now,
      });
    }
    this.refresh();
    this.triggerSync();
  }
}
