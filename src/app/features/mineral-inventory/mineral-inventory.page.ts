import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { DecimalPipe, DatePipe } from '@angular/common';
import { MineralInventoryService } from './mineral-inventory.service';
import { SyncService } from '../../core/services/sync.service';

@Component({
  selector: 'app-mineral-inventory-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe],
  templateUrl: './mineral-inventory.page.html',
})
export class MineralInventoryPage implements OnInit {
  private readonly service = inject(MineralInventoryService);
  private readonly sync = inject(SyncService);
  readonly inventory = toSignal(this.service.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');
  readonly locationFilter = signal('');
  readonly gradeFilter = signal('');
  readonly currentPage = signal(1);
  readonly pageSize = 10;

  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('mineralInventory').catch(() => {});
      await this.sync.syncCollection('inventoryTransactions').catch(() => {});
    }
    await this.service.reload();
  }

  readonly locations = computed(() => {
    const set = new Set<string>();
    this.inventory().forEach((i: any) => { if (i.locationName) set.add(i.locationName); });
    return [...set].sort();
  });

  readonly grades = computed(() => {
    const set = new Set<string>();
    this.inventory().forEach((i: any) => { if (i.grade) set.add(i.grade); });
    return [...set].sort();
  });

  readonly filteredInventory = computed(() => {
    const s = this.searchTerm().trim().toLowerCase();
    const loc = this.locationFilter();
    const grade = this.gradeFilter();
    return this.inventory().filter((i: any) => {
      if (loc && i.locationName !== loc) return false;
      if (grade && i.grade !== grade) return false;
      if (!s) return true;
      return i.mineralName?.toLowerCase().includes(s) ||
        i.mineralType?.toLowerCase().includes(s) ||
        i.grade?.toLowerCase().includes(s) ||
        i.locationName?.toLowerCase().includes(s);
    });
  });

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.filteredInventory().length / this.pageSize)));
  readonly pagedInventory = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize;
    return this.filteredInventory().slice(start, start + this.pageSize);
  });

  onFilterChange() { this.currentPage.set(1); }
  prevPage() { if (this.currentPage() > 1) this.currentPage.update(p => p - 1); }
  nextPage() { if (this.currentPage() < this.totalPages()) this.currentPage.update(p => p + 1); }

  // Top cards - overall
  readonly totals = computed(() => {
    const list = this.inventory();
    let total = 0;
    const mineralNames = new Set<string>();
    const locs = new Set<string>();
    list.forEach((x: any) => {
      total += Number(x.totalQuantity || 0);
      if (x.mineralName) mineralNames.add(x.mineralName.toLowerCase());
      if (x.locationName) locs.add(x.locationName);
    });
    return { total, count: list.length, minerals: mineralNames.size, locations: locs.size };
  });

  // 1. Total per mineral - Gold = 200kg
  readonly byMineral = computed(() => {
    const map = new Map<string, number>();
    this.filteredInventory().forEach((x: any) => {
      const key = x.mineralName || '';
      map.set(key, (map.get(key) || 0) + Number(x.totalQuantity || 0));
    });
    return [...map.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
  });

  // 2. Total per mineral by grade - Gold Medium = 120kg
  readonly byMineralGrade = computed(() => {
    const map = new Map<string, { mineral: string; grade: string; total: number }>();
    this.filteredInventory().forEach((x: any) => {
      const key = `${x.mineralName}__${x.grade}`;
      const e = map.get(key) || { mineral: x.mineralName, grade: x.grade, total: 0 };
      e.total += Number(x.totalQuantity || 0);
      map.set(key, e);
    });
    return [...map.values()].sort((a, b) => b.total - a.total);
  });

  // 3. Total per mineral by location - Gold Jos = 150kg
  readonly byMineralLocation = computed(() => {
    const map = new Map<string, { mineral: string; location: string; total: number }>();
    this.filteredInventory().forEach((x: any) => {
      const key = `${x.mineralName}__${x.locationName || ''}`;
      const e = map.get(key) || { mineral: x.mineralName, location: x.locationName || '', total: 0 };
      e.total += Number(x.totalQuantity || 0);
      map.set(key, e);
    });
    return [...map.values()].sort((a, b) => b.total - a.total);
  });

  // 4. Total per mineral by location + grade - Gold Jos Medium = 90kg
  readonly byMineralLocationGrade = computed(() => {
    const map = new Map<string, { mineral: string; location: string; grade: string; total: number }>();
    this.filteredInventory().forEach((x: any) => {
      const key = `${x.mineralName}__${x.locationName || ''}__${x.grade}`;
      const e = map.get(key) || { mineral: x.mineralName, location: x.locationName || '', grade: x.grade, total: 0 };
      e.total += Number(x.totalQuantity || 0);
      map.set(key, e);
    });
    return [...map.values()].sort((a, b) => b.total - a.total);
  });

  async fixInventory() {
    if (!confirm('Recalculate all inventory from processing & sales?')) return;
    await this.service.recalculateAll();
    alert('Inventory recalculated');
  }

  formatDate(value: any): any {
    if (!value) return null;
    if (typeof value?.toDate === 'function') return value.toDate();
    if (typeof value === 'string') return new Date(value);
    if (value?.seconds) return new Date(value.seconds * 1000);
    return value;
  }
}
