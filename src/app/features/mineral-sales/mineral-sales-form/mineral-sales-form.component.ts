import { Component, inject, computed, OnInit, signal, DestroyRef } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MineralInventoryService } from '../../mineral-inventory/mineral-inventory.service';
import { MineralSaleService } from '../mineral-sale.service';
import { DecimalPipe, CommonModule } from '@angular/common';
import { ToastService } from 'src/app/core/services/toast';
import { Firestore, collection, getDocs } from '@angular/fire/firestore';

@Component({
  selector: 'app-mineral-sale-form',
  standalone: true,
  imports: [ReactiveFormsModule, DecimalPipe, CommonModule],
  templateUrl: './mineral-sales-form.component.html',
})
export class MineralSaleFormComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly saleService = inject(MineralSaleService);
  private readonly inventoryService = inject(MineralInventoryService);
  private readonly dialogRef = inject(MatDialogRef<MineralSaleFormComponent>);
  readonly data = inject(MAT_DIALOG_DATA, { optional: true }) as any;
  private readonly toast = inject(ToastService);
  private readonly firestore = inject(Firestore);
  private readonly destroyRef = inject(DestroyRef);

  readonly inventory = toSignal(this.inventoryService.getAll(), { initialValue: [] as any[] });

  loading = false; errorMessage = ''; isEdit = false;

  readonly form = this.fb.nonNullable.group({
    inventoryDocId: ['', Validators.required],
    buyerName: ['', Validators.required],
    buyerLocation: ['', Validators.required],
    buyerPhone: ['', [Validators.required, Validators.minLength(10)]],
    quantity: [0, [Validators.required, Validators.min(0.1)]],
    unitPrice: [0, [Validators.required, Validators.min(1)]],
    paidAmount: [0, [Validators.required, Validators.min(0)]],
    saleDate: [new Date().toISOString().split('T')[0], Validators.required],
    notes: [''],
  });

  pricingMap = signal<Record<string, number>>({});

  ngOnInit(): void {
    this.loadPricing();
    this.form.controls.quantity.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.autoFillPaid());
    this.form.controls.unitPrice.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.autoFillPaid());
    this.form.controls.inventoryDocId.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(id => this.onInventoryChange(id));

    if (this.data?.id) {
      this.isEdit = true;
      // POOLED: match by mineral + grade, not by single location doc
      const pooledKey = `${this.data.mineralId}_${this.data.grade}`.toLowerCase();
      const match = this.pooledInventory().find((x: any) => x.id === pooledKey);
      this.form.patchValue({
        inventoryDocId: match?.id || pooledKey,
        buyerName: this.data.buyerName, buyerLocation: this.data.buyerLocation,
        buyerPhone: this.data.buyerPhone, quantity: Number(this.data.quantity),
        unitPrice: Number(this.data.unitPrice), paidAmount: Number(this.data.paidAmount),
        saleDate: this.data.saleDate?.split('T')[0], notes: this.data.notes ?? '',
      });
      if (!match) {
        setTimeout(() => {
          const retry = this.pooledInventory().find((x: any) => x.id === pooledKey);
          if (retry) this.form.controls.inventoryDocId.setValue(retry.id);
        }, 500);
      }
    }
  }

  private async loadPricing() {
    try {
      const snap = await getDocs(collection(this.firestore, 'mineral_pricing'));
      const map: Record<string, number> = {};
      snap.forEach(d => {
        const data: any = d.data();
        const key = `${data.mineralId}_${data.grade || 'mixed'}`.toLowerCase();
        map[key] = Number(data.unitPrice || data.price || 0);
      });
      this.pricingMap.set(map);
    } catch {}
  }

  private onInventoryChange(docId: string) {
    if (this.isEdit) return;
    const inv = this.pooledInventory().find((x: any) => x.id === docId);
    if (!inv) return;
    const key = `${inv.mineralId}_${inv.grade}`.toLowerCase();
    const price = this.pricingMap()[key];
    if (price) {
      this.form.controls.unitPrice.setValue(price, { emitEvent: false });
      this.autoFillPaid();
    }
  }

  private autoFillPaid() {
    if (!this.isEdit) {
      const v = this.form.getRawValue();
      this.form.controls.paidAmount.setValue(Number(v.quantity || 0) * Number(v.unitPrice || 0), { emitEvent: false });
    }
  }

  private formValues = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  // POOLED: Group per-location rows into 1 row per mineral + grade
  // Gold Medium Jos 50 + Bauchi 50 + Galita 50 = Gold Medium 150 pooled
  readonly pooledInventory = computed(() => {
    const map = new Map<string, any>();
    this.inventory().forEach((x: any) => {
      const key = `${x.mineralId || x.mineralName}_${x.grade}`.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.totalQuantity += Number(x.totalQuantity || 0);
        if (x.locationName && !existing.locations.includes(x.locationName)) {
          existing.locations.push(x.locationName);
        }
      } else {
        map.set(key, {
          id: key, // pooled key, NOT a single location docId
          mineralId: x.mineralId || x.mineralName,
          mineralName: x.mineralName,
          mineralType: x.mineralType || x.mineralName?.toLowerCase(),
          grade: x.grade,
          totalQuantity: Number(x.totalQuantity || 0),
          locations: x.locationName ? [x.locationName] : [],
          locationName: x.locationName || '',
        });
      }
    });
    return [...map.values()].sort((a, b) => a.mineralName.localeCompare(b.mineralName));
  });

  // Dropdown now shows pooled rows only - no duplicates
  readonly inventoryList = computed(() => {
    const all = this.pooledInventory();
    if (this.isEdit) return all;
    return all.filter((x: any) => Number(x.totalQuantity || 0) > 0);
  });

  readonly selectedInventory = computed(() => {
    return this.pooledInventory().find((x: any) => x.id === this.formValues().inventoryDocId);
  });

  readonly totalAmount = computed(() => Number(this.formValues().quantity || 0) * Number(this.formValues().unitPrice || 0));
  readonly debtAmount = computed(() => this.totalAmount() - Number(this.formValues().paidAmount || 0));

  // POOLED max: total across all locations + old sale if editing
  readonly maxSellable = computed(() => {
    const current = Number(this.selectedInventory()?.totalQuantity || 0);
    const oldQty = this.isEdit ? Number(this.data.quantity || 0) : 0;
    return current + oldQty;
  });

  readonly availableStock = computed(() => Number(this.selectedInventory()?.totalQuantity || 0));

  close() { this.dialogRef.close(); }

  async save() {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    const v = this.form.getRawValue();
    const inv = this.selectedInventory();
    if (!inv) { this.errorMessage = 'Select mineral from inventory'; return; }

    const total = Number(v.quantity || 0) * Number(v.unitPrice || 0);
    const debt = total - Number(v.paidAmount || 0);

    if (v.quantity > this.maxSellable()) {
      this.errorMessage = `Insufficient stock: Max sellable is ${this.maxSellable()}kg pooled for ${inv.mineralName} (${inv.grade}). Available ${this.availableStock()}kg across ${inv.locations.join(', ')} + your old sale ${this.isEdit ? Number(this.data.quantity) : 0}kg`;
      return;
    }
    if (v.paidAmount > total) {
      this.errorMessage = `Paid amount ₦${v.paidAmount} cannot exceed total ₦${total}`;
      return;
    }

    this.loading = true; this.errorMessage = '';
    try {
      const payload: any = {
        buyerName: v.buyerName.trim(), buyerLocation: v.buyerLocation.trim(), buyerPhone: v.buyerPhone.trim(),
        mineralId: inv.mineralId, mineralName: inv.mineralName,
        mineralType: inv.mineralType || inv.mineralName?.toLowerCase(),
        grade: inv.grade,
        quantity: v.quantity, unitPrice: v.unitPrice, totalAmount: total,
        paidAmount: v.paidAmount, debt, saleDate: v.saleDate, notes: v.notes?.trim(),
      };
      if (this.isEdit) {
        await this.saleService.update(this.data.id, payload);
        this.toast.success('Sale updated');
      } else {
        await this.saleService.create(payload);
        this.toast.success('Sale successful');
      }
      this.dialogRef.close(true);
    } catch (e: any) { this.errorMessage = e.message || 'Failed to save sale'; } finally { this.loading = false; }
  }
}
