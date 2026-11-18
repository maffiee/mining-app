import { Component, computed, inject, signal, OnInit, OnDestroy } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { CustomerPaymentService } from '../customer-payment.service';
import { CustomerSettlementService } from '../../customer-settlement/customer-settlement.service';
import { CustomerSettlement } from '../../customer-settlement/customer-settlement.model';
import { ToastService } from 'src/app/core/services/toast';
import { Subscription } from 'rxjs';

@Component({
  selector: 'app-customer-payment-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, DecimalPipe],
  templateUrl: './customer-payment-form.component.html',
})
export class CustomerPaymentFormComponent implements OnInit, OnDestroy {
  private readonly fb = inject(FormBuilder);
  private readonly dialogRef = inject(MatDialogRef<CustomerPaymentFormComponent>);
  private readonly paymentService = inject(CustomerPaymentService);
  private readonly settlementService = inject(CustomerSettlementService);
  private readonly toast = inject(ToastService);
  private readonly dialogData = inject<{ settlementId?: string; settlement?: CustomerSettlement } | null>(MAT_DIALOG_DATA, { optional: true });

  private readonly subs = new Subscription();

  readonly settlements = signal<CustomerSettlement[]>([]);
  readonly selectedSettlement = signal<CustomerSettlement | undefined>(undefined);
  readonly amountPaid = signal(0);
  readonly saving = signal(false);
  readonly loadingSettlements = signal(true);

  readonly remainingBalance = computed(() => {
    const s = this.selectedSettlement();
    return s ? Math.max(s.balance - this.amountPaid(), 0) : 0;
  });

  readonly paymentStatus = computed(() => {
    const s = this.selectedSettlement();
    const amt = this.amountPaid();
    if (!s || amt <= 0) return 'pending';
    return amt >= s.balance ? 'paid' : 'partially-paid';
  });

  readonly form = this.fb.nonNullable.group({
    settlementId: ['', Validators.required],
    amountPaid: [0, [Validators.required, Validators.min(1)]],
    paymentMethod: ['cash' as 'cash' | 'transfer' | 'pos', Validators.required],
    paymentDate: [new Date().toISOString().split('T')[0], Validators.required],
    reference: [''],
    notes: [''],
  });

  constructor() {
    // Keep existing reactive behaviour, but route through selectSettlement()
    // so manual dropdown change and programmatic pre-select use the same path.
    this.subs.add(
      this.form.controls.settlementId.valueChanges.subscribe((id) => {
        if (!id) return;
        // Avoid re-selecting if already selected (prevents loop from selectSettlement)
        if (this.selectedSettlement()?.id === id) return;
        this.selectSettlement(id);
      })
    );

    this.subs.add(
      this.form.controls.amountPaid.valueChanges.subscribe((value) => {
        this.amountPaid.set(Number(value) || 0);
      })
    );
  }

  ngOnInit(): void {
    this.loadSettlements();

    // --- FIX 1: honour incoming settlement immediately ---
    // Don't wait for Firestore list. Seed it so the form shows instantly.
    const incoming = this.dialogData?.settlement;
    const incomingId = this.dialogData?.settlementId || incoming?.id;

    if (incoming) {
      this.upsertSettlementIntoList(incoming);
      // Select now — selectSettlement() falls back to dialogData if list lookup fails
      this.selectSettlement(incoming.id);
    } else if (incomingId) {
      // Only ID was passed (e.g. direct navigation) — try list, else fetch below
      this.selectSettlement(incomingId);
    }
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
  }

  private upsertSettlementIntoList(settlement: CustomerSettlement): void {
    const current = this.settlements();
    if (current.some((s) => s.id === settlement.id)) return;
    this.settlements.set([settlement, ...current]);
  }

  private loadSettlements(): void {
    this.loadingSettlements.set(true);
    this.subs.add(
      this.settlementService.getAll().subscribe({
        next: (settlements) => {
          // Keep only unpaid for manual selection, but ALWAYS keep incoming
          const unpaid = (settlements as CustomerSettlement[]).filter(
            (s) => Number(s.balance ?? 0) > 0
          );

          const incoming = this.dialogData?.settlement;
          if (incoming && !unpaid.some((s) => s.id === incoming.id)) {
            // Incoming may be newly created and not yet in the snapshot,
            // or may have balance 0 — still show it so user sees context.
            // Save will be blocked by validation if balance <= 0.
            unpaid.unshift(incoming);
          }

          this.settlements.set(unpaid);
          this.loadingSettlements.set(false);

          // --- FIX 2: resolve race — if incoming arrived after list, select now ---
          const incomingId = this.dialogData?.settlementId || incoming?.id;
          if (incomingId && !this.selectedSettlement()) {
            this.selectSettlement(incomingId);
          }
        },
        error: () => {
          this.loadingSettlements.set(false);
          // If list fails, we still have dialogData settlement seeded in ngOnInit
          // so the form remains usable.
        },
      })
    );
  }

  /**
   * Single place to select a settlement — mirrors selectProcessing() in Settlement Form.
   * Falls back to dialogData.settlement if list hasn't loaded yet.
   */
   selectSettlement(id: string): void {
    if (!id) return;

    const settlement =
      this.settlements().find((item) => item.id === id) ||
      (this.dialogData?.settlement?.id === id ? this.dialogData.settlement : undefined);

    if (!settlement) {
      // List not loaded yet and no dialogData fallback — will be retried
      // in loadSettlements() when the list arrives.
      return;
    }

    this.selectedSettlement.set(settlement);
    // Use emitEvent: false to avoid re-triggering valueChanges loop.
    // We already set selectedSettlement directly above.
    if (this.form.controls.settlementId.value !== id) {
      this.form.controls.settlementId.setValue(id, { emitEvent: false });
    }
    this.amountPaid.set(0);
    if (this.form.controls.amountPaid.value !== 0) {
      this.form.controls.amountPaid.setValue(0, { emitEvent: false });
    }
  }

  async save(): Promise<void> {
    if (this.saving()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const values = this.form.getRawValue();
    const settlement = this.selectedSettlement();

    if (!settlement) {
      this.toast.error('Please select settlement');
      return;
    }

    const amount = Number(values.amountPaid);
    if (amount <= 0) {
      this.toast.error('Enter valid amount');
      return;
    }

    // Use fresh balance from selected settlement — this is the value
    // the transaction will re-validate against. Prevents overpay in UI.
    const currentBalance = Number(settlement.balance ?? 0);
    if (currentBalance <= 0) {
      this.toast.error('This settlement is already fully paid');
      return;
    }
    if (amount > currentBalance) {
      this.toast.error(`Payment cannot exceed ₦${currentBalance.toLocaleString()}`);
      return;
    }

    this.saving.set(true);
    try {
      // SINGLE WRITER: PaymentService.create() does in ONE transaction:
      // create payment + update settlement (amountPaid/balance/status) + audit + expense
      // Do NOT also call SettlementService.updatePayment() — that would duplicate.
      await this.paymentService.create({
        settlementId: settlement.id,
        customerId: settlement.customerId,
        customerName: settlement.customerName,
        settlementAmount: settlement.totalAmount,
        amountPaid: amount,
        balance: currentBalance - amount, // kept for old UI compat, transaction recalculates
        paymentMethod: values.paymentMethod,
        paymentDate: values.paymentDate,
        reference: values.reference || undefined,
        notes: values.notes || undefined,
        status: currentBalance - amount === 0 ? 'paid' : 'partially-paid',
      } as any);

      this.toast.success('Payment saved successfully');
      this.dialogRef.close(true);
    } catch (error: any) {
      console.error(error);
      this.toast.error(error.message || 'Failed to save payment');
    } finally {
      this.saving.set(false);
    }
  }

  close(): void {
    this.dialogRef.close();
  }

  onSettlementChange(id: string): void {
    this.selectSettlement(id);
  }
}
