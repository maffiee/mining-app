import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { AuditLogService } from '../../core/services/audit-log.service';
import type { MaterialIntake } from './material-intake.model';

@Injectable({ providedIn: 'root' })
export class MaterialIntakeService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);

  private readonly intakesSubject = new BehaviorSubject<MaterialIntake[]>([]);
  private isLoading = false;

  private normalize(item: any): MaterialIntake {
    return {
      id: item.id ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? item.supplierName ?? '',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? item.location ?? '',
      sourceLocation: item.sourceLocation ?? item.sourceLocationName ?? '',
      sourceLocationName: item.sourceLocationName ?? item.sourceLocation ?? '',
      quantity: Number(item.quantity ?? item.tonnage ?? 0),
      unit: item.unit ?? 'kg',
      date: item.date ?? item.intakeDate ?? new Date().toISOString().split('T')[0],
      notes: item.notes ?? '',
      status: item.status ?? 'pending',
      createdAt: item.createdAt,
    } as MaterialIntake;
  }

  getAll(): Observable<MaterialIntake[]> {
    this.reload();
    return this.intakesSubject.asObservable();
  }

  getMaterialIntakes(): Observable<MaterialIntake[]> {
    return this.getAll();
  }


  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM material_intakes ORDER BY createdAt DESC`);
      for (const r of rows as any[]) {
        if (!r.customerName && r.customerId) {
          const c = await this.db.query(`SELECT name FROM customers WHERE id = ?`, [r.customerId]);
          if (c.length && c[0].name) {
            r.customerName = c[0].name;
            await this.db.run(`UPDATE material_intakes SET customerName = ? WHERE id = ?`, [r.customerName, r.id]);
          }
        }
        if (!r.locationName && r.locationId) {
          const l = await this.db.query(`SELECT name FROM locations WHERE id = ?`, [r.locationId]);
          if (l.length && l[0].name) {
            r.locationName = l[0].name;
            await this.db.run(`UPDATE material_intakes SET locationName = ? WHERE id = ?`, [r.locationName, r.id]);
          }
        }
      }
      this.intakesSubject.next(rows.map((r: any) => this.normalize(r)));
    } catch (e: any) {
      console.error('[Intake] Reload failed:', e);
    } finally {
      this.isLoading = false;
    }
  }

  private refresh() { this.reload(); }
  private logAudit(entry: any) { this.audit.log(entry).catch(() => {}); }
  private triggerSync() { this.sync.syncCollection('materialIntakes').catch(() => {}); }

  async createMaterialIntake(data: Omit<MaterialIntake, 'id' | 'createdAt'>): Promise<string> {
    await this.db.waitReady();
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const full = { ...data, id, createdAt } as MaterialIntake;
    await this.db.run(
      `INSERT INTO material_intakes (id, customerId, customerName, locationId, locationName, sourceLocation, sourceLocationName, quantity, unit, date, notes, status, createdAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, data.customerId ?? '', data.customerName ?? '', data.locationId ?? '', data.locationName ?? '', (data as any).sourceLocation ?? '', (data as any).sourceLocationName ?? (data as any).sourceLocation ?? '', data.quantity ?? 0, data.unit ?? 'kg', data.date ?? new Date().toISOString().split('T')[0], data.notes ?? '', data.status ?? 'pending', createdAt, (data as any).createdBy ?? '']
    );
    await this.outbox.add('materialIntakes', id, 'CREATE', full);
    this.logAudit({
      action: 'CREATE',
      collection: 'materialIntakes',
      recordId: id,
      description: `RAW Intake ${data.quantity}kg from source ${(data as any).sourceLocation} (shed ${data.locationName}) - Customer: ${data.customerName}`,    });
    this.refresh();
    this.triggerSync();
    return id;
  }

  async update(id: string, data: Partial<MaterialIntake>) {
    await this.db.waitReady();
    const old = await this.getById(id);
    await this.db.run(
      `UPDATE material_intakes SET customerId = COALESCE(?, customerId), customerName = COALESCE(?, customerName), locationId = COALESCE(?, locationId), locationName = COALESCE(?, locationName), sourceLocation = COALESCE(?, sourceLocation), sourceLocationName = COALESCE(?, sourceLocationName), quantity = COALESCE(?, quantity), unit = COALESCE(?, unit), date = COALESCE(?, date), notes = COALESCE(?, notes), status = COALESCE(?, status), sync_status = 'pending' WHERE id = ?`,
      [data.customerId ?? null, data.customerName ?? null, data.locationId ?? null, data.locationName ?? null, (data as any).sourceLocation ?? null, (data as any).sourceLocationName ?? (data as any).sourceLocation ?? null, data.quantity ?? null, data.unit ?? null, data.date ?? null, data.notes ?? null, data.status ?? null, id]
    );
    await this.outbox.add('materialIntakes', id, 'UPDATE', { ...old, ...data, id });
    this.logAudit({
      action: 'UPDATE',
      collection: 'materialIntakes',
      recordId: id,
      description: `Updated RAW intake ${old?.quantity}kg -> ${data.quantity ?? old?.quantity}kg | ${old?.locationName} -> ${data.locationName ?? old?.locationName}`,
      before: old,
      after: data,
    });
    this.refresh();
    this.triggerSync();
  }

  async updateMaterialIntake(id: string, data: Partial<MaterialIntake>) {
    return this.update(id, data);
  }

  async markAsCompleted(id: string) {
    await this.db.waitReady();
    const intake = await this.getById(id);
    if (!intake) throw new Error('Intake not found');
    await this.db.run(`UPDATE material_intakes SET status = 'completed', sync_status = 'pending' WHERE id = ?`, [id]);
    await this.outbox.add('materialIntakes', id, 'UPDATE', { ...intake, status: 'completed' });
    this.logAudit({
      action: 'UPDATE',
      collection: 'materialIntakes',
      recordId: id,
      description: `Marked intake for ${intake.customerName} from ${intake.locationName} (${intake.quantity || 0}kg) as completed - moved to processing`,
    });
    this.refresh();
    this.triggerSync();
  }

  async delete(id: string) {
    await this.db.waitReady();
    const old = await this.getById(id);
    await this.db.run(`DELETE FROM material_intakes WHERE id = ?`, [id]);
    await this.outbox.add('materialIntakes', id, 'DELETE', { id });
    this.logAudit({
      action: 'DELETE',
      collection: 'materialIntakes',
      recordId: id,
      description: `Deleted RAW intake ${old?.quantity}kg from ${old?.locationName} - Customer ${old?.customerName}`,
      before: old,
    });
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<MaterialIntake | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM material_intakes WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
