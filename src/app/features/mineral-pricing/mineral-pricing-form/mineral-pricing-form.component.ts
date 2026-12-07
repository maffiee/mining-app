import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, FormArray, Validators } from '@angular/forms';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MineralListService, Minerals } from '../../mineral-list/mineral-list.service';
import { LocationService, LocationModel } from '../../location/location.service';
import { MineralPricingService, MineralPricing, PriceTier } from '../mineral-pricing.service';
import { ToastService } from 'src/app/core/services/toast';
import { AlertService } from 'src/app/core/services/alert';

@Component({
  selector: 'app-mineral-pricing-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './mineral-pricing-form.component.html'
})
export class MineralPricingFormComponent implements OnInit {
  private fb = inject(FormBuilder);
  private pricingService = inject(MineralPricingService);
  private mineralService = inject(MineralListService);
  private locationService = inject(LocationService);
  private dialogRef = inject(MatDialogRef<MineralPricingFormComponent>);
  public data = inject(MAT_DIALOG_DATA) as { pricing?: MineralPricing } | null;
  private toast = inject(ToastService);
  private alert = inject(AlertService);

  form: FormGroup;
  minerals: Minerals[] = [];
  locations: LocationModel[] = [];
  loading = false;
  isEdit = false;
  loadingData = true;
  errorMessage: string | null = null;

  constructor() {
    this.form = this.fb.group({
      mineralId: ['', Validators.required],
      locationId: ['', Validators.required],
      lowPrice: [null, [Validators.required, Validators.min(0)]],
      mediumPrice: [null, [Validators.required, Validators.min(0)]],
      highPrice: [null, [Validators.required, Validators.min(0)]],
      tiers: this.fb.array([]),
    });
  }

  get tiersArray(): FormArray { return this.form.get('tiers') as FormArray; }

  private tierGroup(t?: PriceTier): FormGroup {
    return this.fb.group({
      kg: [t?.kg ?? 0.1, [Validators.required, Validators.min(0.1), Validators.max(0.9)]],
      lowPrice: [t?.lowPrice ?? null, [Validators.required, Validators.min(0)]],
      mediumPrice: [t?.mediumPrice ?? null, [Validators.required, Validators.min(0)]],
      highPrice: [t?.highPrice ?? null, [Validators.required, Validators.min(0)]],
    });
  }

  addTier() {
    if (this.tiersArray.length >= 9) { this.toast.warning('Only 0.1 to 0.9 needed'); return; }
    const lastKg = this.tiersArray.length ? Number(this.tiersArray.at(this.tiersArray.length - 1).get('kg')?.value ?? 0) : 0;
    const nextKg = Math.round((lastKg + 0.1) * 10) / 10;
    if (nextKg > 0.9) { this.toast.warning('Only 0.1 to 0.9 needed'); return; }
    const baseLow = Number(this.form.get('lowPrice')?.value ?? 0);
    const baseMed = Number(this.form.get('mediumPrice')?.value ?? 0);
    const baseHigh = Number(this.form.get('highPrice')?.value ?? 0);
    this.tiersArray.push(this.tierGroup({
      kg: nextKg,
      lowPrice: Math.round(baseLow * nextKg),
      mediumPrice: Math.round(baseMed * nextKg),
      highPrice: Math.round(baseHigh * nextKg),
    }));
  }

  removeTier(i: number) { this.tiersArray.removeAt(i); }

  generateTiers() {
    const baseLow = Number(this.form.get('lowPrice')?.value ?? 0);
    const baseMed = Number(this.form.get('mediumPrice')?.value ?? 0);
    const baseHigh = Number(this.form.get('highPrice')?.value ?? 0);
    if (!baseMed) { this.toast.warning('Set base prices first'); return; }
    this.tiersArray.clear();
    for (let i = 1; i <= 9; i++) {
      const kg = i / 10;
      this.tiersArray.push(this.tierGroup({
        kg,
        lowPrice: Math.round(baseLow * kg),
        mediumPrice: Math.round(baseMed * kg),
        highPrice: Math.round(baseHigh * kg),
      }));
    }
    this.toast.success('Tiers 0.1 - 0.9 generated. Edit if decimal price differs from base x fraction.');
  }

  async ngOnInit(){
    this.isEdit = !!this.data?.pricing;
    try {
      this.minerals = await this.mineralService.getAll();
      this.locations = await this.locationService.getAll();
      if(this.isEdit && this.data?.pricing){
        this.form.patchValue({
          mineralId: this.data.pricing.mineralId,
          locationId: this.data.pricing.locationId,
          lowPrice: this.data.pricing.lowPrice,
          mediumPrice: this.data.pricing.mediumPrice,
          highPrice: this.data.pricing.highPrice,
        });
        this.tiersArray.clear();
        // Migrate old 1.0-2.0 tiers: keep only 0.1-0.9, ignore rest
        (this.data.pricing.tiers ?? []).filter((t: PriceTier) => t.kg >= 0.1 && t.kg <= 0.9).forEach((t: PriceTier) => {
          this.tiersArray.push(this.tierGroup(t));
        });
      }
    } catch(e){ console.error(e); } finally { this.loadingData = false; }
  }

  async save(){
    this.errorMessage = null;
    if(this.form.invalid){ this.form.markAllAsTouched(); this.errorMessage = 'Please fill all fields'; return; }
    this.loading = true;
    try {
      const val = this.form.value;
      const mineral = this.minerals.find(m => m.id===val.mineralId);
      const location = this.locations.find(l => l.id===val.locationId);
      if(!mineral || !location){ this.errorMessage = 'Mineral or Location not found'; this.loading = false; return; }
      const tiers: PriceTier[] = (val.tiers ?? [])
        .map((t: any) => ({ kg: Number(t.kg), lowPrice: Number(t.lowPrice), mediumPrice: Number(t.mediumPrice), highPrice: Number(t.highPrice) }))
        .filter((t: PriceTier) => t.kg >= 0.1 && t.kg <= 0.9)
        .sort((a: PriceTier, b: PriceTier) => a.kg - b.kg)
        .filter((t: PriceTier, i: number, arr: PriceTier[]) => arr.findIndex((x: PriceTier) => x.kg === t.kg) === i);
      const payload: any = {
        mineralId: val.mineralId, mineralName: mineral.name,
        locationId: val.locationId, locationName: location.name,
        lowPrice: Number(val.lowPrice), mediumPrice: Number(val.mediumPrice), highPrice: Number(val.highPrice),
        tiers,
      };
      if(this.isEdit){ await this.pricingService.update(this.data!.pricing!.id!, payload); this.toast.success('Mineral pricing updated'); }
      else { await this.pricingService.create(payload); this.toast.success('Mineral pricing created'); }
      this.dialogRef.close({ reload: true });
    } catch(e:any){ console.error(e); this.errorMessage = e?.message ?? 'Unable to save mineral pricing.'; await this.alert.info(this.errorMessage ?? 'Unable to save mineral pricing.'); }
    this.loading = false;
  }
  close(){ this.dialogRef.close(); }
}
