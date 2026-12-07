import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonContent } from '@ionic/angular/standalone';
import { MatDialog } from '@angular/material/dialog';
import { MineralPricingService, MineralPricing } from './mineral-pricing.service';
import { MineralPricingFormComponent } from './mineral-pricing-form/mineral-pricing-form.component';
import { ToastService } from 'src/app/core/services/toast';
import { AlertService } from 'src/app/core/services/alert';
import { SyncService } from 'src/app/core/services/sync.service';
import { firstValueFrom } from 'rxjs';

@Component({
  selector: 'app-mineral-pricing',
  templateUrl: './mineral-pricing.page.html',
  standalone: true,
  imports: [IonContent, CommonModule, FormsModule]
})
export class MineralPricingPage implements OnInit {
  private service = inject(MineralPricingService);
  private dialog = inject(MatDialog);
  private readonly toast = inject(ToastService);
  private readonly alert = inject(AlertService);
  private readonly sync = inject(SyncService);

  pricings: MineralPricing[] = [];
  filtered: MineralPricing[] = [];
  search = '';
  loading = true;

  async ngOnInit(){
    // FIX: Sync first, then load from local. Was only loading local, so new tab was empty.
    if (navigator.onLine) {
      await this.sync.syncCollection('mineralPricing').catch(() => {});
      await this.sync.syncCollection('mineral_pricing').catch(() => {});
      await this.sync.syncCollection('pricing').catch(() => {});
    }
    await this.load();
  }


  async load(){
    this.loading = true;
    this.service.getAll().subscribe((list: MineralPricing[]) => {
      this.pricings = list;
      this.filter();
      this.loading = false;
    });
  }

  filter(){
    const t = (this.search || '').toLowerCase().trim();
    if(!t){ this.filtered=[...this.pricings]; return; }
    this.filtered = this.pricings.filter(p =>
      (p.mineralName || '').toLowerCase().includes(t) || (p.locationName || '').toLowerCase().includes(t)
    );
  }

  openForm(){
    const ref = this.dialog.open(MineralPricingFormComponent, { width: '500px', data: null });
    ref.afterClosed().subscribe(r => { if(r?.reload) this.load(); });
  }

  editForm(p: MineralPricing){
    const ref = this.dialog.open(MineralPricingFormComponent, { width: '500px', data: { pricing: p } });
    ref.afterClosed().subscribe(r => { if(r?.reload) this.load(); });
  }

  async deletePricing(id: string) {
  const confirmed = await this.alert.confirm(
    'Are you sure you want to delete this pricing? This cannot be undone.',
    'Delete pricing?',
    'Delete',
    'Cancel',
    'danger'
  );
  if (!confirmed) return;

  try {
    await this.service.delete(id);
    this.toast.danger('Pricing deleted successfully');
    await this.load();
  } catch (e: any) {
    await this.alert.info(e?.message ?? 'Unable to delete pricing.', 'Error');
  }
}
}
