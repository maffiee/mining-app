import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { MineralProcessing } from './mineral-processing.model';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { MineralInventoryService } from '../mineral-inventory/mineral-inventory.service';

@Injectable({ providedIn: 'root' })
export class MineralProcessingService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);
  private readonly auth = inject(AuthService);
  private readonly inventoryService = inject(MineralInventoryService);

  private readonly recordsSubject = new BehaviorSubject<MineralProcessing[]>([]);
  private isLoading = false;

  private normalize(item: any): MineralProcessing {
    let outputs: any[] = [];
    try {
      outputs = typeof item.outputs === 'string' ? JSON.parse(item.outputs) : (item.outputs ?? []);
    } catch { outputs = []; }
    return {
      id: item.id ?? '',
      intakeId: item.intakeId ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? '',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? '',
      sourceLocation: item.sourceLocation ?? item.sourceLocationName ?? '',
      sourceLocationName: item.sourceLocationName ?? item.sourceLocation ?? '',
      inputQuantity: Number(item.inputQuantity ?? 0),
      inputUnit: item.inputUnit ?? 'kg',
      outputs,
      totalOutputQuantity: Number(item.totalOutputQuantity ?? 0),
      wastage: Number(item.wastage ?? 0),
      recoveryRate: Number(item.recoveryRate ?? 0),
      date: item.date ?? new Date().toISOString().split('T')[0],
      notes: item.notes ?? '',
      status: item.status ?? 'processing',
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? '',
    };
  }

  getAll(): Observable<MineralProcessing[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM mineral_processing ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private logAudit(entry: any) { this.audit.log(entry).catch(() => {}); }
  private triggerSync() {
    this.sync.syncCollection('mineralProcessing').catch(() => {});
    this.sync.syncCollection('materialIntakes').catch(() => {});
  }

  async create(processing: Omit<MineralProcessing, 'id' | 'createdAt' | 'totalOutputQuantity' | 'wastage' | 'recoveryRate' | 'status' | 'createdBy'>): Promise<string> {
    await this.db.waitReady();
    const totalOutput = processing.outputs.reduce((sum, o) => sum + Number(o.quantity || 0), 0);
    if (totalOutput > Number(processing.inputQuantity)) throw new Error(`Total ${totalOutput}kg exceeds RAW ${processing.inputQuantity}kg`);
    const wastage = Number(processing.inputQuantity || 0) - totalOutput;
    const recoveryRate = processing.inputQuantity > 0 ? (totalOutput / processing.inputQuantity) * 100 : 0;

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    // FIXED: use processing.intakeId, NOT full.intakeId
    let sourceLoc = (processing as any).sourceLocation || (processing as any).sourceLocationName || '';
    if (!sourceLoc && processing.intakeId) {
      const intakeRows = await this.db.query(`SELECT sourceLocation, sourceLocationName FROM material_intakes WHERE id = ?`, [processing.intakeId]);
      if (intakeRows.length) sourceLoc = intakeRows[0].sourceLocation || intakeRows[0].sourceLocationName || '';
    }

    const full: MineralProcessing = {
      ...processing,
      id,
      sourceLocation: sourceLoc,
      sourceLocationName: sourceLoc,
      totalOutputQuantity: totalOutput,
      wastage,
      recoveryRate,
      status: 'completed',
      createdAt,
      createdBy: this.auth.user()?.email || '',
    } as MineralProcessing;

    await this.db.run(
      `INSERT INTO mineral_processing (id, intakeId, customerId, customerName, locationId, locationName, sourceLocation, sourceLocationName, inputQuantity, inputUnit, outputs, totalOutputQuantity, wastage, recoveryRate, date, notes, status, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      // FIXED: added sourceLoc, sourceLoc after locationName - 19 values + 'pending' = 20 columns
      [id, full.intakeId, full.customerId, full.customerName, full.locationId, full.locationName, sourceLoc, sourceLoc, full.inputQuantity, full.inputUnit, JSON.stringify(full.outputs), totalOutput, wastage, recoveryRate, full.date, full.notes ?? '', 'completed', createdAt, full.createdBy]
    );

    const intakeRows = await this.db.query(`SELECT * FROM material_intakes WHERE id = ?`, [full.intakeId]);
    const intake = intakeRows[0];
    if (intake) {
      await this.db.run(
        `UPDATE material_intakes SET status = 'processed', sync_status = 'pending' WHERE id = ?`,
        [full.intakeId]
      );
      await this.outbox.add('materialIntakes', full.intakeId, 'UPDATE', { ...intake, status: 'processed' });
    }

    await this.outbox.add('mineralProcessing', id, 'CREATE', full);

    this.inventoryService.addFromProcessing({
      id, outputs: processing.outputs, locationName: processing.locationName, wastage,
    } as any).catch((e: any) => console.error('Inventory add failed:', e));

    this.logAudit({
      action: 'CREATE',
      collection: 'mineralProcessing',
      recordId: id,
      description: `Processed ${processing.inputQuantity}kg RAW from source ${sourceLoc} (shed ${processing.locationName}) for ${processing.customerName} ...`,
    });

    this.refresh();
    this.triggerSync();
    return id;
  }
  async update(id: string, data: Partial<MineralProcessing>): Promise<void> {
    if (!this.auth.isOwner()) throw new Error('Only owner can edit processing');
    await this.db.waitReady();
    const old = await this.getById(id);
    if (!old) throw new Error('Processing record not found');

    const settlements = await this.db.query(`SELECT * FROM customer_settlements WHERE processingId = ?`, [id]);
    if (settlements.length) {
      const s: any = settlements[0];
      if (s.status !== 'pending') {
        throw new Error(`Cannot edit — settlement is already ${s.status} (Paid ₦${s.amountPaid}, Balance ₦${s.balance}). Void this record and create a new one.`);
      }
    }

    const payload: any = {};
    if (data.customerName !== undefined) {
      const v = data.customerName.trim();
      if (!v) throw new Error('Customer name cannot be empty');
      payload.customerName = v;
    }
    if (data.locationName !== undefined) {
      const v = data.locationName.trim();
      if (!v) throw new Error('Location cannot be empty');
      payload.locationName = v;
    }
    if (data.notes !== undefined) payload.notes = data.notes;
    if (data.customerId !== undefined) payload.customerId = data.customerId;
    if (data.locationId !== undefined) payload.locationId = data.locationId;
    if (data.date !== undefined) payload.date = data.date;

    const inputChanged = data.inputQuantity !== undefined;
    const outputsChanged = data.outputs !== undefined;

    if (inputChanged || outputsChanged) {
      const finalInput = data.inputQuantity ?? old.inputQuantity;
      const finalOutputs = data.outputs ?? old.outputs;
      if (finalInput <= 0) throw new Error('Input quantity must be > 0');
      if (!finalOutputs?.length) throw new Error('At least one output required');
      const totalOutput = finalOutputs.reduce((sum, o) => sum + Number(o.quantity || 0), 0);
      if (totalOutput <= 0) throw new Error('Total output must be > 0');
      const wastage = Number(finalInput) - totalOutput;
      const recoveryRate = (totalOutput / finalInput) * 100;
      if (wastage < 0) throw new Error(`Output (${totalOutput}kg) cannot be greater than input (${finalInput}kg)`);
      payload.inputQuantity = finalInput;
      payload.outputs = JSON.stringify(finalOutputs);
      payload.totalOutputQuantity = totalOutput;
      payload.wastage = wastage;
      payload.recoveryRate = recoveryRate;
      this.inventoryService.removeByProcessingId(id).catch(() => {});
      this.inventoryService.addFromProcessing({
        id, outputs: finalOutputs, locationName: payload.locationName ?? old.locationName, wastage,
      } as any).catch((e: any) => { throw new Error(`Inventory update failed: ${e.message}`); });
    }

    if (Object.keys(payload).length === 0) return;
    payload.updatedAt = new Date().toISOString();
    payload.updatedBy = this.auth.user()?.email || '';

    const keys = Object.keys(payload).filter(k => k !== 'updatedAt' && k !== 'updatedBy');
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map(k => payload[k]);
    await this.db.run(`UPDATE mineral_processing SET ${setClause} WHERE id = ?`, [...values, id]);

    const updated = { ...old, ...data, ...payload, outputs: data.outputs ?? old.outputs } as any;
    delete updated.updatedAt; delete updated.updatedBy;
    await this.outbox.add('mineralProcessing', id, 'UPDATE', updated);

    this.logAudit({
      action: 'UPDATE',
      collection: 'mineralProcessing',
      recordId: id,
      description: `Updated processing ${id} → ${payload.totalOutputQuantity ?? old.totalOutputQuantity}kg output`,
    });
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<MineralProcessing | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM mineral_processing WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
