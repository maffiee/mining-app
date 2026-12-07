import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';

export type StaffRole = 'manager' | 'processor' | 'security' | 'driver' | 'accountant' | 'other';
export type SalaryType = 'monthly';

export interface Staff {
  id?: string;
  fullName: string;
  phone?: string;
  role: StaffRole;
  salaryType: SalaryType;
  salaryAmount: number;
  employmentDate: string;
  status: 'active' | 'inactive';
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class StaffService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);

  private readonly recordsSubject = new BehaviorSubject<Staff[]>([]);
  private isLoading = false;

  private normalize(item: any): Staff {
    return {
      id: item.id ?? '',
      fullName: item.fullName ?? '',
      phone: item.phone ?? '',
      role: item.role ?? 'other',
      salaryType: item.salaryType ?? 'monthly',
      salaryAmount: Number(item.salaryAmount ?? 0),
      employmentDate: item.employmentDate ?? '',
      status: item.status ?? 'active',
      createdAt: item.createdAt,
    };
  }

  getAll(): Observable<Staff[]> {
    this.reload();
    return this.recordsSubject.asObservable();
  }

  async reload(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      await this.db.waitReady();
      const rows = await this.db.query(`SELECT * FROM staff ORDER BY createdAt DESC`);
      this.recordsSubject.next(rows.map((r: any) => this.normalize(r)));
    } finally { this.isLoading = false; }
  }

  private refresh() { this.reload(); }
  private triggerSync() { this.sync.syncAll().catch(() => {}); }

  async create(staff: Omit<Staff, 'id'>): Promise<void> {
    await this.db.waitReady();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const full: any = { ...staff, id, createdAt: now };
    await this.db.run(
      `INSERT INTO staff (id, fullName, phone, role, salaryType, salaryAmount, employmentDate, status, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [id, staff.fullName, staff.phone || '', staff.role, staff.salaryType, staff.salaryAmount, staff.employmentDate, staff.status, now]
    );
    await this.outbox.add('staff', id, 'CREATE', full);
    this.refresh();
    this.triggerSync();
  }

  async update(id: string, data: Partial<Staff>): Promise<void> {
    await this.db.waitReady();
    const keys = Object.keys(data);
    if (!keys.length) return;
    const setClause = keys.map(k => `${k} = ?`).join(', ');
    const values = keys.map(k => (data as any)[k] ?? '');
    await this.db.run(`UPDATE staff SET ${setClause}, sync_status = 'pending' WHERE id = ?`, [...values, id]);
    await this.outbox.add('staff', id, 'UPDATE', { id, ...data });
    this.refresh();
    this.triggerSync();
  }

  async delete(id: string): Promise<void> {
    await this.db.waitReady();
    await this.db.run(`DELETE FROM staff WHERE id = ?`, [id]);
    await this.outbox.add('staff', id, 'DELETE', { id });
    this.refresh();
    this.triggerSync();
  }
}
