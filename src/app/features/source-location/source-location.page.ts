import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { DatabaseService } from '../../core/services/database.service';

interface SourceStat {
  name: string;
  totalKg: number;
  totalValue: number;
  customerCount: number;
  settlementCount: number;
  avgGrade: string;
}

@Component({
  selector: 'app-source-locations',
  standalone: true,
  imports: [CommonModule, IonicModule, FormsModule],
  templateUrl: './source-location.page.html',
})
export class SourceLocationPage implements OnInit {
  private readonly db = inject(DatabaseService);
  private readonly router = inject(Router);

  allSources = signal<SourceStat[]>([]);
  filtered = signal<SourceStat[]>([]);
  search = signal('');
  isLoading = signal(true);

  async ngOnInit() {
    await this.load();
  }

  async load() {
    this.isLoading.set(true);
    await this.db.waitReady();
    // Use Settlements as truth - they have final kg + value + source
    const settlements = await this.db.query(`SELECT * FROM customer_settlements`);
    const map = new Map<string, SourceStat & { customers: Set<string>, grades: string[] }>();

    for (const s of settlements) {
      const name = (s.sourceLocation || s.sourceLocationName || '').trim();
      if (!name) continue;
      if (!map.has(name)) {
        map.set(name, { name, totalKg: 0, totalValue: 0, customerCount: 0, settlementCount: 0, avgGrade: '', customers: new Set(), grades: [] });
      }
      const row = map.get(name)!;
      row.totalKg += Number(s.totalQuantity || 0);
      row.totalValue += Number(s.totalAmount || 0);
      row.settlementCount += 1;
      if (s.customerId) row.customers.add(s.customerId);
      try {
        const items = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items ?? []);
        for (const it of items) if (it.grade) row.grades.push(it.grade);
      } catch {}
    }

    const list: SourceStat[] = [...map.values()].map(r => {
      // Most common grade = best display
      const counts: any = {};
      for (const g of r.grades) counts[g] = (counts[g] || 0) + 1;
      const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
      return { name: r.name, totalKg: r.totalKg, totalValue: r.totalValue, customerCount: r.customers.size, settlementCount: r.settlementCount, avgGrade: best };
    }).sort((a, b) => b.totalValue - a.totalValue);

    this.allSources.set(list);
    this.filtered.set(list);
    this.isLoading.set(false);
  }

  onSearch() {
    const q = this.search().toLowerCase().trim();
    if (!q) { this.filtered.set(this.allSources()); return; }
    this.filtered.set(this.allSources().filter(s => s.name.toLowerCase().includes(q)));
  }

  openSource(name: string) {
    // Go to Customers filtered by this source
    this.router.navigate(['/app/customers'], { queryParams: { source: name } });
  }
}
