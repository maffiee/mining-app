import { Component, inject, computed, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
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

  readonly inventory = toSignal(this.inventoryService.getAll(), { initialValue: [] as any[] });

  loading = false; errorMessage = ''; isEdit = false;

  readonly form = this.fb.nonNullable.group({
    inventoryDocId: ['', Validators.required],
    buyerName: ['', Validators.required],
    buyerLocation: ['', Validators.required],
    buyerPhone: ['', [Validators.required, Validators.minLength(10)]],
    quantity: [0, [Validators.required, Validators.min(1)]],
    unitPrice: [0, [Validators.required, Validators.min(1)]],
    paidAmount: [0, [Validators.required, Validators.min(0)]],
    saleDate: [new Date().toISOString().split('T')[0], Validators.required],
    notes: [''],
  });

  pricingMap = signal<Record<string, number>>({});

  ngOnInit(): void {
    this.loadPricing();
    if (this.data?.id) {
      this.isEdit = true;
      const docId = `${this.data.mineralId}_${this.data.grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      this.form.patchValue({
        inventoryDocId: docId,
        buyerName: this.data.buyerName, buyerLocation: this.data.buyerLocation,
        buyerPhone: this.data.buyerPhone, quantity: Number(this.data.quantity),
        unitPrice: Number(this.data.unitPrice), paidAmount: Number(this.data.paidAmount),
        saleDate: this.data.saleDate?.split('T')[0], notes: this.data.notes ?? '',
      });
    } else {
      this.form.controls.quantity.valueChanges.subscribe(() => this.autoFillPaid());
      this.form.controls.unitPrice.valueChanges.subscribe(() => this.autoFillPaid());
      this.form.controls.inventoryDocId.valueChanges.subscribe(id => this.onInventoryChange(id));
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
    const price = this.pricingMap()[docId];
    if (price) {
      this.form.controls.unitPrice.setValue(price, { emitEvent: false });
      this.autoFillPaid();
    }
  }

  private autoFillPaid() {
    if (!this.isEdit) this.form.controls.paidAmount.setValue(this.totalAmount(), { emitEvent: false });
  }

  private formValues = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  // Only show stock > 0 for create, but show all for edit
  readonly inventoryList = computed(() => {
    const all = this.inventory();
    if (this.isEdit) return all;
    return all.filter((x: any) => Number(x.totalQuantity || 0) > 0);
  });

  readonly selectedInventory = computed(() => {
    return this.inventory().find((x: any) => x.id === this.formValues().inventoryDocId);
  });

  readonly totalAmount = computed(() => Number(this.formValues().quantity || 0) * Number(this.formValues().unitPrice || 0));
  readonly debtAmount = computed(() => this.totalAmount() - Number(this.formValues().paidAmount || 0));

  // Production fix: max sellable = current stock + old qty (if editing)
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

    if (v.quantity > this.maxSellable()) {
      this.errorMessage = `Insufficient stock: Max sellable is ${this.maxSellable()}kg for ${inv.mineralName} (${inv.grade}). Current stock ${this.availableStock()}kg + your old sale ${this.isEdit ? Number(this.data.quantity) : 0}kg`;
      return;
    }
    if (v.paidAmount > this.totalAmount()) {
      this.errorMessage = `Paid amount ₦${v.paidAmount} cannot exceed total ₦${this.totalAmount()}`;
      return;
    }

    this.loading = true; this.errorMessage = '';
    try {
      const payload: any = {
        buyerName: v.buyerName.trim(), buyerLocation: v.buyerLocation.trim(), buyerPhone: v.buyerPhone.trim(),
        mineralId: inv.mineralId, mineralName: inv.mineralName, grade: inv.grade,
        quantity: v.quantity, unitPrice: v.unitPrice, totalAmount: this.totalAmount(),
        paidAmount: v.paidAmount, debt: this.debtAmount(), saleDate: v.saleDate, notes: v.notes?.trim(),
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