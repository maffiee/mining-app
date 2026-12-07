import { Injectable, inject } from '@angular/core';
import { Observable, BehaviorSubject } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

export interface LocationModel {
  id?: string;
  name: string;
  isActive?: boolean;
  createdAt?: any;
  updatedAt?: any;
}

@Injectable({ providedIn: 'root' })
export class LocationService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  private readonly recordsSubject = new BehaviorSubject<LocationModel[]>([]);
  private isLoading = false;

  private normalize(item: any): LocationModel {
    return {
      id: item.id ?? '',
      name: item.name ?? '',
      isActive: item.isActive === 0 ? false : true,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  // For pages that use Observable
  getAllObservable(): Observable<LocationModel[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async getAll(): Promise<LocationModel[]> {
    await this.db.waitReady();
    // FIXED: Read DB directly, never blocked by isLoading
    // Only active locations - deleted / deactivated don't show in dropdown
    const rows = await this.db.query(`SELECT * FROM locations WHERE isActive != 0 ORDER BY name ASC`);
    const list = rows.map((r: any) => this.normalize(r));
    this.recordsSubject.next(list);
    return list;
  }

  async reload(): Promise<void> {
    await this.getAll();
  }

  // async reload(): Promise<void> {
  //   if (this.isLoading) return;
  //   this.isLoading = true;
  //   try {
  //     await this.db.waitReady();
  //     const rows = await this.db.query(`SELECT * FROM locations ORDER BY createdAt DESC`);
  //     this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
  //   } finally { this.isLoading = false; }
  // }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }

  async create(name: string): Promise<string> {
    await this.db.waitReady();
    const clean = name.trim();
    if (!clean) throw new Error('Location name required');
    const exist = await this.db.query(`SELECT * FROM locations WHERE name = ?`, [clean]);
    if (exist.length) throw new Error(`Location "${clean}" already exists`);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const full: any = { id, name: clean, isActive: true, createdAt: now, updatedAt: now };

    await this.db.run(
      `INSERT INTO locations (id, name, isActive, createdAt, updatedAt, sync_status) VALUES (?, ?, ?, ?, ?, 'pending')`,
      [id, clean, 1, now, now]
    );

    await this.outbox.add('locations', id, 'CREATE', full);
    this.refresh();
    this.triggerSync();
    return id;
  }

  async update(id: string, data: { name: string; isActive?: boolean }): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM locations WHERE id = ?`, [id]);
    if (!rows.length) throw new Error('Location not found');
    const clean = data.name.trim();
    const exist = await this.db.query(`SELECT * FROM locations WHERE name = ?`, [clean]);
    if (exist.some((d: any) => d.id !== id)) throw new Error(`Location "${clean}" already exists`);

    const updatedAt = new Date().toISOString();
    const isActive = data.isActive ?? true;
    await this.db.run(`UPDATE locations SET name = ?, isActive = ?, updatedAt = ?, sync_status = 'pending' WHERE id = ?`, [clean, isActive ? 1 : 0, updatedAt, id]);

    const updated: any = { id, name: clean, isActive, updatedAt };
    await this.outbox.add('locations', id, 'UPDATE', updated);
    this.refresh();
    this.triggerSync();
  }

  async toggleActive(id: string, isActive: boolean) {
    await this.db.waitReady();
    const updatedAt = new Date().toISOString();
    await this.db.run(`UPDATE locations SET isActive = ?, updatedAt = ?, sync_status = 'pending' WHERE id = ?`, [isActive ? 1 : 0, updatedAt, id]);
    await this.outbox.add('locations', id, 'UPDATE', { id, isActive, updatedAt });
    this.refresh();
    this.triggerSync();
  }

  async delete(id: string) {
    await this.db.waitReady();
    await this.db.run(`DELETE FROM locations WHERE id = ?`, [id]);
    await this.outbox.add('locations', id, 'DELETE', { id });
    this.refresh();
    this.triggerSync();
  }

  async getById(id: string): Promise<LocationModel | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM locations WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return this.normalize(rows[0]);
  }
}
