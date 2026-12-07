import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { AuditLogService } from 'src/app/core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

export interface Minerals {
  id?: string;
  name: string;
  isActive?: boolean;
  createdAt?: any;
  updatedAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class MineralListService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly authService = inject(AuthService);
  private readonly auditLogService = inject(AuditLogService);

  private readonly recordsSubject = new BehaviorSubject<Minerals[]>([]);
  private isLoading = false;

  private get currentUser(): string {
    const user: any = this.authService.user();
    if (!user) return 'system';
    if (typeof user === 'string') return user;
    return user.email || user.uid || 'system';
  }

  private normalize(item: any): Minerals {
    return {
      id: item.id ?? '',
      name: item.name ?? '',
      isActive: item.isActive === 0 ? false : true,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      createdBy: item.createdBy ?? 'system',
    };
  }

  async getAll(): Promise<Minerals[]> {
    await this.reload();
    return this.recordsSubject.value;
  }

  getAllObservable(): Observable<Minerals[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM minerals ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }
  private logAudit(entry: any) { this.auditLogService.log(entry).catch(() => {}); }

  async createMinerals(data: { name: string; isActive?: boolean }): Promise<string> {
    await this.db.waitReady();
    const name = data.name.trim();
    if (!name) throw new Error('Mineral name is required');
    if (name.length < 2) throw new Error('Name too short');

    const exist = await this.db.query(`SELECT * FROM minerals WHERE name = ?`, [name]);
    if (exist.length) throw new Error(`Mineral "${name}" already exists`);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const full: any = { id, name, isActive: data.isActive ?? true, createdAt: now, createdBy: this.currentUser, updatedAt: now };

    await this.db.run(
      `INSERT INTO minerals (id, name, isActive, createdAt, updatedAt, createdBy, sync_status) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [id, name, (data.isActive ?? true) ? 1 : 0, now, now, this.currentUser]
    );

    await this.outbox.add('minerals', id, 'CREATE', full);
    this.logAudit({ action: 'CREATE', collection: 'minerals', recordId: id, description: `Created mineral ${name}` });
    this.refresh();
    this.triggerSync();
    return id;
  }

  async updateMineral(id: string, data: Partial<Minerals>): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM minerals WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Mineral not found');

    const payload: any = { updatedAt: new Date().toISOString() };
    if (data.name !== undefined) {
      const name = data.name.trim();
      if (!name) throw new Error('Name cannot be empty');
      const exists = await this.db.query(`SELECT * FROM minerals WHERE name = ?`, [name]);
      if (exists.some((d: any) => d.id !== id)) throw new Error(`Mineral "${name}" already exists`);
      payload.name = name;
    }
    if (data.isActive !== undefined) payload.isActive = data.isActive ? 1 : 0;

    const keys = Object.keys(payload);
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map(k => payload[k]);
    await this.db.run(`UPDATE minerals SET ${setClause} WHERE id = ?`, [...values, id]);

    await this.outbox.add('minerals', id, 'UPDATE', { id, ...payload, isActive: data.isActive });
    this.logAudit({ action: 'UPDATE', collection: 'minerals', recordId: id, description: `Updated mineral ${id}` });
    this.refresh();
    this.triggerSync();
  }

  async toggleActive(id: string, isActive: boolean): Promise<void> {
    return this.updateMineral(id, { isActive });
  }

  async deleteMineral(id: string): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM minerals WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Mineral not found');
    await this.db.run(`DELETE FROM minerals WHERE id = ?`, [id]);
    await this.outbox.add('minerals', id, 'DELETE', { id });
    this.logAudit({ action: 'DELETE', collection: 'minerals', recordId: id, description: `Deleted mineral ${id}` });
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<Minerals | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM minerals WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
