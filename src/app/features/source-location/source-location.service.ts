import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

@Injectable({ providedIn: 'root' })
export class SourceLocationService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  async getAll(): Promise<string[]> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT name FROM source_locations ORDER BY name ASC`);
    return rows.map((r:any)=>r.name);
  }

  async getByName(name: string): Promise<string | null> {
    await this.db.waitReady();
    const clean = name.trim();
    if (!clean) return null;
    const rows = await this.db.query(`SELECT name FROM source_locations WHERE LOWER(name) = LOWER(?)`, [clean]);
    return rows.length ? rows[0].name : null;
  }

  // Called from Intake - if not exists, create it, then return it
  async getOrCreate(name: string): Promise<string> {
    const clean = name.trim();
    if (!clean) return '';
    const existing = await this.getByName(clean);
    if (existing) return existing;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.db.run(`INSERT INTO source_locations (id, name, createdAt, sync_status) VALUES (?, ?, ?, 'pending')`, [id, clean, now]);
    await this.outbox.add('sourceLocations', id, 'CREATE', { id, name: clean, createdAt: now }).catch(()=>{});
    this.sync.syncCollection('sourceLocations').catch(()=>{});
    return clean;
  }
}
