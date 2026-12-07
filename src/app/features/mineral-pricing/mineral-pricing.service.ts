import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

export interface PriceTier { kg: number; lowPrice: number; mediumPrice: number; highPrice: number; }
export interface MineralPricing {
  id?: string; mineralId: string; mineralName: string;
  locationId: string; locationName: string;
  lowPrice: number; mediumPrice: number; highPrice: number;
  tiers?: PriceTier[]; createdAt?: any; updatedAt?: any;
}

@Injectable({ providedIn: 'root' })
export class MineralPricingService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly recordsSubject = new BehaviorSubject<MineralPricing[]>([]);
  private isLoading = false;

  private normalize(item: any): MineralPricing {
    return {
      id: item.id ?? '', mineralId: item.mineralId ?? '', mineralName: item.mineralName ?? '',
      locationId: item.locationId ?? '', locationName: item.locationName ?? '',
      lowPrice: Number(item.lowPrice ?? 0), mediumPrice: Number(item.mediumPrice ?? 0), highPrice: Number(item.highPrice ?? 0),
      tiers: typeof item.tiers === 'string' ? this.safeParse(item.tiers) : (item.tiers ?? []),
      createdAt: item.createdAt, updatedAt: item.updatedAt,
    };
  }
  private safeParse(v: string): any { try { return JSON.parse(v); } catch { return []; } }
  getAll(): Observable<MineralPricing[]> { this.reload(); return this.recordsSubject.asObservable(); }
  async reload(): Promise<void> {
    if (this.isLoading) return; this.isLoading = true;
    try { await this.db.waitReady(); const rows = await this.db.query(`SELECT * FROM mineral_pricing ORDER BY mineralName ASC`); this.recordsSubject.next(rows.map((r: any) => this.normalize(r))); }
    finally { this.isLoading = false; }
  }
  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }

  async create(data: Omit<MineralPricing,'id'|'createdAt'|'updatedAt'>): Promise<string> {
    await this.db.waitReady();
    const exist = await this.db.query(`SELECT * FROM mineral_pricing WHERE mineralId = ? AND locationId = ?`, [data.mineralId, data.locationId]);
    if (exist.length) throw new Error(`${data.mineralName} already has price for ${data.locationName}`);
    const id = crypto.randomUUID(); const now = new Date().toISOString();
    await this.db.run(`INSERT INTO mineral_pricing (id, mineralId, mineralName, locationId, locationName, lowPrice, mediumPrice, highPrice, tiers, createdAt, updatedAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, data.mineralId, data.mineralName, data.locationId, data.locationName, data.lowPrice, data.mediumPrice, data.highPrice, JSON.stringify(data.tiers ?? []), now, now]);
    await this.outbox.add('mineral_pricing', id, 'CREATE', { id, ...data, tiers: data.tiers ?? [], createdAt: now, updatedAt: now });
    this.refresh(); this.triggerSync(); return id;
  }
  async update(id: string, data: Partial<MineralPricing>): Promise<void> {
    await this.db.waitReady(); const now = new Date().toISOString();
    const payload: any = { ...data, updatedAt: now };
    if (payload.tiers && typeof payload.tiers !== 'string') payload.tiers = JSON.stringify(payload.tiers);
    const keys = Object.keys(payload);
    await this.db.run(`UPDATE mineral_pricing SET ${keys.map(k => `${k} = ?`).join(', ')}, sync_status = 'pending' WHERE id = ?`, [...keys.map(k => payload[k]), id]);
    await this.outbox.add('mineral_pricing', id, 'UPDATE', { id, ...payload });
    this.refresh(); this.triggerSync();
  }
  async delete(id: string) { await this.db.waitReady(); await this.db.run(`DELETE FROM mineral_pricing WHERE id = ?`, [id]); await this.outbox.add('mineral_pricing', id, 'DELETE', { id }); this.refresh(); this.triggerSync(); }

  // FINAL: Total = whole x base + decimal tier
  async getTotal(mineralId: string, locationId: string, grade: 'low'|'medium'|'high', quantity: number): Promise<{ pricePerKg: number, total: number, isTier: boolean }> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM mineral_pricing WHERE mineralId = ? AND locationId = ?`, [mineralId, locationId]);
    if (!rows.length) throw new Error('No price configured for this mineral + location');
    const pricing = this.normalize(rows[0]);
    const base = grade === 'low' ? pricing.lowPrice : grade === 'high' ? pricing.highPrice : pricing.mediumPrice;
    const whole = Math.floor(quantity);
    const frac = Math.round((quantity - whole) * 10) / 10;
    if (frac === 0) return { pricePerKg: base, total: whole * base, isTier: false };
    const tier = (pricing.tiers ?? []).find(t => Math.round(t.kg * 10) / 10 === frac);
    let decimalPrice = frac * base; let isTier = false;
    if (tier) { decimalPrice = grade === 'low' ? tier.lowPrice : grade === 'high' ? tier.highPrice : tier.mediumPrice; isTier = true; }
    const total = whole * base + decimalPrice;
    return { pricePerKg: quantity ? total / quantity : total, total, isTier };
  }
  async getPrice(mineralId: string, locationId: string, grade: 'low'|'medium'|'high', quantity: number = 1): Promise<number> {
    return (await this.getTotal(mineralId, locationId, grade, quantity)).total;
  }
}
