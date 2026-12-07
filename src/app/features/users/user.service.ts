import { Injectable, inject, EnvironmentInjector, runInInjectionContext } from "@angular/core";
import { Observable, BehaviorSubject } from "rxjs";
import { DatabaseService } from '../../core/services/database.service';
import { OutboxService } from '../../core/services/outbox.service';
import { SyncService } from '../../core/services/sync.service';
import { Auth, createUserWithEmailAndPassword, getAuth } from '@angular/fire/auth';
import { initializeApp, deleteApp, getApp } from '@angular/fire/app';

export interface AppUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
  location: string;
  phone: string;
  pinHash?: string;
  createdAt: string;
  sync_status?: string;
}

@Injectable({ providedIn: 'root' })
export class UserService {
  private readonly db = inject(DatabaseService);
  private readonly outbox = inject(OutboxService);
  private readonly sync = inject(SyncService);
  private readonly auth = inject(Auth);
  private readonly injector = inject(EnvironmentInjector);

  private lastLoad = 0;
  private CACHE_TTL = 60 * 1000;

  private readonly recordsSubject = new BehaviorSubject<AppUser[]>([]);

  getUsers(): Observable<AppUser[]> {
    this.load();
    return this.recordsSubject.asObservable();
  }

  // Alias - so both getUsers() and getAll() work
  getAll(): Observable<AppUser[]> { return this.getUsers(); }

  async load(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.recordsSubject.value.length > 0 && (now - this.lastLoad) < this.CACHE_TTL) {
      return;
    }
    await this.reload();
    this.lastLoad = Date.now();
  }

  async reload(): Promise<void> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM users ORDER BY createdAt DESC`);
    this.recordsSubject.next(rows as any[]);
    this.lastLoad = Date.now();
  }

  async getById(id: string): Promise<AppUser | null> {
    await this.db.waitReady();
    const rows = await this.db.query(`SELECT * FROM users WHERE id = ?`, [id]);
    if (!rows.length) return null;
    return rows[0] as any;
  }

  async createUser(data: { fullName: string; email: string; phone: string; role: string; location: string; password: string }): Promise<string> {
    await this.db.waitReady();
    const email = data.email.trim().toLowerCase();
    if (!data.password || data.password.length < 6) {
      throw new Error('Password must be at least 6 characters');
    }
    let uid: string = crypto.randomUUID();
    if (navigator.onLine) {
      try {
        const mainApp = getApp();
        const secondaryApp = initializeApp(mainApp.options, 'secondary-create-user');
        const secondaryAuth = getAuth(secondaryApp);
        const cred = await runInInjectionContext(this.injector, () => createUserWithEmailAndPassword(secondaryAuth, email, data.password));
        uid = cred.user.uid;
        await deleteApp(secondaryApp);
      } catch (e: any) {
        if (e?.code === 'auth/email-already-in-use') {
          throw new Error('This email is already used. Use another email.');
        }
        throw e;
      }
    }
    const createdAt = new Date().toISOString();
    const full: any = {
      id: uid,
      email,
      fullName: data.fullName.trim(),
      phone: data.phone.trim(),
      role: data.role,
      location: data.location || 'Unassigned',
      createdAt,
      sync_status: 'pending'
    };
    await this.db.run(
      `INSERT INTO users (id, email, fullName, role, location, phone, createdAt, sync_status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [full.id, full.email, full.fullName, full.role, full.location, full.phone, full.createdAt]
    );
    await this.outbox.add('users', uid, 'CREATE', full);
    // Instant UI + only users sync
    this.recordsSubject.next([full as AppUser, ...this.recordsSubject.value]);
    this.lastLoad = 0;
    this.sync.syncCollection('users').catch(() => {});
    return uid;
  }

  async updateUser(id: string, data: { role?: string; location?: string; fullName?: string; phone?: string }): Promise<void> {
    await this.db.waitReady();
    const keys = Object.keys(data);
    if (!keys.length) return;
    const setClause = keys.map(k => `${k} = ?`).join(', ') + `, sync_status = 'pending'`;
    const values = keys.map((k: any) => (data as any)[k]);
    await this.db.run(`UPDATE users SET ${setClause} WHERE id = ?`, [...values, id]);
    const current = await this.getById(id);
    if (current) {
      await this.outbox.add('users', id, 'UPDATE', current);
    }
    // Instant UI
    this.recordsSubject.next(this.recordsSubject.value.map(u => u.id === id ? { ...u, ...data } as AppUser : u));
    this.lastLoad = 0;
    this.sync.syncCollection('users').catch(() => {});
  }

  async deleteUser(id: string): Promise<void> {
    await this.db.waitReady();
    await this.db.run(`DELETE FROM users WHERE id = ?`, [id]);
    await this.outbox.add('users', id, 'DELETE', { id });
    // Instant UI - disappears immediately
    this.recordsSubject.next(this.recordsSubject.value.filter(u => u.id !== id));
    this.lastLoad = 0;
    this.sync.syncCollection('users').catch(() => {});
  }
}
