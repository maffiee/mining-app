import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable, map } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { AuditLogService } from 'src/app/core/services/audit-log.service';

export interface CompanyRevenue {
  id?: string;
  source: 'mineral_sale' | 'mineral_sale_payment' | 'other';
  sourceId?: string;
  buyerName: string;
  buyerLocation?: string;
  mineralType?: string;
  mineralName?: string;
  mineralId?: string;
  grade?: string;
  quantity?: number;
  totalAmount: number;
  revenueDate: string;
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class CompanyRevenueService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly audit = inject(AuditLogService);

  private readonly recordsSubject = new BehaviorSubject<CompanyRevenue[]>([]);
  private isLoading = false;

  private normalize(item: any): CompanyRevenue {
    return {
      id: item.id ?? '',
      source: item.source ?? 'other',
      sourceId: item.sourceId ?? '',
      buyerName: item.buyerName ?? '',
      buyerLocation: item.buyerLocation ?? '',
      mineralType: item.mineralType ?? '',
      mineralName: item.mineralName ?? '',
      mineralId: item.mineralId ?? '',
      grade: item.grade ?? '',
      quantity: Number(item.quantity ?? 0),
      totalAmount: Number(item.totalAmount ?? 0),
      revenueDate: item.revenueDate ?? '',
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? 'system',
    };
  }

  getAll(): Observable<CompanyRevenue[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM company_revenue ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }

  getTotal(): Observable<number> {
    return this.getAll().pipe(
      map(revenues => revenues.reduce((sum, r) => sum + Number(r.totalAmount || 0), 0))
    );
  }

  async recalculateAll(): Promise<void> {
    await this.db.waitReady();
    const salesRows = await this.db.query(`SELECT * FROM mineral_sales`);
    const revenueRows = await this.db.query(`SELECT * FROM company_revenue`);
    const now = new Date().toISOString();

    for (const d of revenueRows) {
      await this.db.run(`DELETE FROM company_revenue WHERE id = ?`, [d.id]);
      await this.outbox.add('companyRevenue', d.id, 'DELETE', { id: d.id });
    }

    for (const sale of salesRows) {
      const id = crypto.randomUUID();
      const full: any = {
        id, source: 'mineral_sale', sourceId: sale.id,
        buyerName: sale.buyerName, buyerLocation: sale.buyerLocation,
        mineralType: sale.mineralType || sale.mineralName,
        mineralName: sale.mineralName, mineralId: sale.mineralId,
        grade: sale.grade, quantity: sale.quantity,
        totalAmount: Number(sale.paidAmount ?? sale.totalAmount ?? 0),
        revenueDate: sale.saleDate, createdAt: now,
      };
      await this.db.run(
        `INSERT INTO company_revenue (id, source, sourceId, buyerName, buyerLocation, mineralId, mineralName, grade, quantity, totalAmount, revenueDate, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [id, 'mineral_sale', sale.id, sale.buyerName, sale.buyerLocation, sale.mineralId, sale.mineralName, sale.grade, sale.quantity, full.totalAmount, sale.saleDate, now]
      );
      await this.outbox.add('companyRevenue', id, 'CREATE', full);
    }
    this.refresh();
    this.triggerSync();
  }
}
