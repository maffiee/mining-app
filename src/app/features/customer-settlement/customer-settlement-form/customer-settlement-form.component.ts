import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, CommonModule } from '@angular/common';
import { MineralProcessingService } from '../../mineral-processing/mineral-processing-service';
import { CustomerSettlementService } from '../customer-settlement.service';
import { ToastService } from 'src/app/core/services/toast';

@Component({
  selector: 'app-customer-settlement-form',
  standalone: true,
  imports: [ReactiveFormsModule, DecimalPipe, CommonModule],
  templateUrl: './customer-settlement-form.component.html',
})
export class CustomerSettlementFormComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly processingService = inject(MineralProcessingService);
  private readonly settlementService = inject(CustomerSettlementService);
  private readonly dialogRef = inject(MatDialogRef<CustomerSettlementFormComponent>);
  private readonly dialogData = inject<{processingId?: string; processing: any;} | null>(MAT_DIALOG_DATA, { optional: true });
  private readonly toast = inject(ToastService);

  readonly processingRecords = toSignal(this.processingService.getAll() as any, { initialValue: [] as any[] });
  readonly settlements = toSignal(this.settlementService.getAll() as any, { initialValue: [] as any[] });

  readonly selectedProcessingId = signal('');
  readonly pricedItems = signal<any[]>([]);
  loadingPrice = false;

  readonly selectedProcessing = computed(() => (this.processingRecords() as any[]).find((r: any) => r.id === this.selectedProcessingId()));

  loading = false;
  errorMessage = '';

  readonly form = this.fb.nonNullable.group({
    processingId: ['', Validators.required],
    amountPaid: [0, [Validators.required, Validators.min(0)]],
  });

  readonly amounts = computed(() => {
    const items = this.pricedItems();
    const total = items.reduce((sum: number, i: any) => sum + Number(i.amount || 0), 0);
    const paid = Number(this.form.get('amountPaid')?.value || 0);
    return { items, total, paid, balance: total - paid };
  });

  async ngOnInit(): Promise<void> {
    const processingId = this.dialogData?.processingId;
    if (processingId) {
      // FIXED: no setTimeout guess - selectProcessing already retries
      await this.selectProcessing(processingId);
    }
  }

  async selectProcessing(id: string): Promise<void> {
    this.selectedProcessingId.set(id);
    this.form.controls.processingId.setValue(id);
    let processing =
      (this.processingRecords() as any[]).find((r: any) => r.id === id) ||
      (this.dialogData?.processing?.id === id ? this.dialogData.processing : null);

    // Retry up to 5 times - DB may not have synced yet
    for (let attempt = 0; attempt < 5 && !processing && id; attempt++) {
      try {
        processing = await this.processingService.getById(id);
      } catch { processing = null; }
      if (!processing) await new Promise(r => setTimeout(r, 300));
    }

    // FIXED: guard - don't crash if still not found
    if (!processing) {
      this.errorMessage = 'Processing record not found. Close and try again.';
      this.pricedItems.set([]);
      return;
    }

    this.loadingPrice = true;
    this.errorMessage = '';
    try {
      const priced = [];
      for (const output of processing.outputs || []) {
        const qty = Number(output.quantity);
        const res = await this.settlementService.getTotal(output.mineralId, processing.locationId, output.grade, qty);
        // FIXED: same rule as service - unitPrice ALWAYS pricePerKg, amount ALWAYS total
        // Before: 1.1kg showed @ ₦210 = ₦210
        // Now: 1.1kg shows @ ₦190.91 = ₦210
        const unitPrice = res.pricePerKg;
        const amount = res.total;
        priced.push({
          mineralId: output.mineralId,
          mineralName: output.mineralName,
          grade: output.grade,
          quantity: qty,
          unitPrice,
          amount,
        });
      }
      this.pricedItems.set(priced);
    } catch (e: any) {
      this.errorMessage = e.message || 'Failed to get price — set price in Mineral Pricing page first';
      this.pricedItems.set([]);
    } finally {
      this.loadingPrice = false;
    }
  }

  close(): void { this.dialogRef.close(); }

  readonly unsettledProcessingRecords = computed(() => {
    const settledIds = new Set((this.settlements() as any[]).map((s: any) => s.processingId));
    return (this.processingRecords() as any[]).filter((r: any) => !settledIds.has(r.id));
  });

  async save(): Promise<void> {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    const processing = this.selectedProcessing() || (this.dialogData?.processing as any);
    let proc = processing;
    if (!proc) {
      try { proc = await this.processingService.getById(this.selectedProcessingId()); } catch { proc = null; }
    }
    if (!proc) { this.errorMessage = 'Select processing'; return; }
    if (this.pricedItems().length === 0) { this.errorMessage = 'No priced items'; return; }

    this.loading = true;
    try {
      const calc = this.amounts();
      const newId: string = await this.settlementService.create({
        processingId: proc.id,
        customerId: proc.customerId,
        customerName: proc.customerName,
        locationId: proc.locationId,
        locationName: proc.locationName,
        items: calc.items,
        totalQuantity: calc.items.reduce((s: number, i: any) => s + i.quantity, 0),
        totalAmount: calc.total,
        amountPaid: calc.paid,
        balance: calc.balance,
        status: calc.balance <= 0 ? 'paid' : calc.paid > 0 ? 'partially-paid' : 'pending',
        date: new Date().toISOString().split('T')[0],
      } as any);
      this.toast.success('Settlement created successfully');
      this.dialogRef.close({ saved: true, id: newId, settlementId: newId, settlement: { id: newId } });
    } catch (e: any) {
      this.errorMessage = e.message || 'Unable to create settlement';
    } finally { this.loading = false; }
  }
}
