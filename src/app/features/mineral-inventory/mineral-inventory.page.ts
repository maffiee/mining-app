import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { DecimalPipe, DatePipe } from '@angular/common';
import { MineralInventoryService } from './mineral-inventory.service';

@Component({
  selector: 'app-mineral-inventory-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe],
  templateUrl: './mineral-inventory.page.html',
})
export class MineralInventoryPage {
  private readonly service = inject(MineralInventoryService);
  readonly inventory = toSignal(this.service.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');

  readonly filteredInventory = computed(() => {
    const s = this.searchTerm().trim().toLowerCase();
    if (!s) return this.inventory();
    return this.inventory().filter((i: any) => 
      i.mineralName?.toLowerCase().includes(s) || 
      i.mineralType?.toLowerCase().includes(s) ||
      i.grade?.toLowerCase().includes(s)
    );
  });

  readonly totals = computed(() => {
    const list = this.inventory();
    let total = 0;
    list.forEach((x: any) => total += Number(x.totalQuantity || 0));
    return { total, count: list.length };
  });

  async fixInventory() {
    if (!confirm('Recalculate all inventory from processing & sales?')) return;
    await this.service.recalculateAll();
    alert('Inventory recalculated');
  }
}