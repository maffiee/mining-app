import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { UserService } from './user.service';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { UserFormComponent } from './user-form/user-form.component';
import { LocationService } from '../location/location.service';
import { ToastService } from 'src/app/core/services/toast';
import { SyncService } from 'src/app/core/services/sync.service';
import { DatabaseService } from 'src/app/core/services/database.service';

@Component({
  selector: 'app-users',
  standalone: true,
  imports: [IonContent],
  templateUrl: './users.page.html',
})
export class UsersPage implements OnInit {
  private readonly userService = inject(UserService);
  private readonly dialog = inject(MatDialog);
  private readonly toast = inject(ToastService);
  private readonly sync = inject(SyncService);
  private readonly locationService = inject(LocationService);
  private readonly db = inject(DatabaseService);

  readonly searchTerm = signal('');
  readonly locations = signal<any[]>([]);
  readonly isRefreshing = signal(false);

  readonly users = toSignal(this.userService.getUsers(), { initialValue: [] as any[] });

  readonly filteredUsers = computed(() => {
    const s = this.searchTerm().trim().toLowerCase();
    if (!s) return this.users();
    return this.users().filter((u: any) =>
      u.fullName?.toLowerCase().includes(s) ||
      u.email?.toLowerCase().includes(s) ||
      u.location?.toLowerCase().includes(s)
    );
  });

  async ngOnInit() {
    try {
      const locs = await this.locationService.getAll();
      this.locations.set(locs as any[]);
    } catch { this.locations.set([]); }
    // Cache-first: getUsers() already shows cached instantly.
    // Background: only users, only if stale - NOT forcePull (all collections)
    if (navigator.onLine) {
      this.sync.syncCollection('users').catch(() => {});
      // Refresh list after background pull
      setTimeout(() => this.userService.load(true).catch(() => {}), 800);
    }
  }

  async refresh() {
    if (!navigator.onLine) { await this.toast.warning('Offline - showing local data'); return; }
    this.isRefreshing.set(true);
    try {
      await this.sync.forcePullCollection('users');
      await this.userService.load(true);
      await this.toast.success('Synced');
    } finally { this.isRefreshing.set(false); }
  }

  async clearGhosts() {
    // DON'T delete outbox - it holds DELETEs. Just force push + pull.
    await this.sync.forcePullCollection('users');
    await this.userService.load(true);
    await this.toast.success('Ghosts cleared');
  }

  openAddUser() {
    this.dialog.open(UserFormComponent, {
      width: '500px', maxWidth: '95vw', panelClass: 'user-dialog',
      data: { mode: 'create', locations: this.locations() }
    });
  }

  openEditUser(user: any) {
    this.dialog.open(UserFormComponent, {
      width: '500px', maxWidth: '95vw', panelClass: 'user-dialog',
      data: { mode: 'edit', user, locations: this.locations() }
    });
  }

  async deleteUser(user: any) {
    if (!confirm(`Delete ${user.fullName}?`)) return;
    await this.userService.deleteUser(user.id);
    await this.toast.success('User deleted');
  }
}
