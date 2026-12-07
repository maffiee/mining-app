import { Component, computed, inject, signal, OnInit, OnDestroy } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, CommonModule } from '@angular/common';
import { CustomerSettlementService } from './customer-settlement.service';
import { CustomerSettlementFormComponent } from './customer-settlement-form/customer-settlement-form.component';
import { CustomerPaymentService } from '../customer-payment/customer-payment.service';
import { CustomerPaymentFormComponent } from '../customer-payment/customer-payment-form/customer-payment-form.component';
import { AuthService } from '../../core/services/auth.service';
import { Router, ActivatedRoute } from '@angular/router';
import { Subscription } from "rxjs";
import { ToastService } from "../../core/services/toast";
import { MineralProcessingService } from "../mineral-processing/mineral-processing-service";
import { SyncService } from '../../core/services/sync.service';

@Component({
  selector: 'app-customer-settlement-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, CommonModule],
  templateUrl: './customer-settlement.page.html',
})
export class CustomerSettlementPage implements OnInit, OnDestroy {
  private readonly settlementService = inject(CustomerSettlementService);
  private readonly customerPaymentService = inject(CustomerPaymentService);
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = inject(ToastService);
  private readonly processingService = inject(MineralProcessingService);
  private readonly sync = inject(SyncService);

  private querySub?: Subscription;
  private modalOpen = false;
  private handledId: string | null = null;

  readonly settlements = toSignal(this.settlementService.getAll(), { initialValue: [] as any[] });
  readonly payments = toSignal(this.customerPaymentService.getAll(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');

  canEditCustomerSettlement(): boolean {
    return this.auth.isOwner();
  }

  // STEP 1 FIX: pull from Firebase FIRST, then reload local
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('customerSettlements').catch(() => {});
      await this.sync.syncCollection('mineralProcessing').catch(() => {});
      await this.sync.syncCollection('customerPayments').catch(() => {});
    }
    await this.settlementService.reload();
    this.querySub = this.route.queryParamMap.subscribe(params => {
      const processingId = params.get('processingId');
      if (!processingId || processingId === this.handledId || this.modalOpen) return;
      this.handledId = processingId;
      this.openSettlementForProcessing(processingId);
    });
  }

  ngOnDestroy(): void { this.querySub?.unsubscribe(); }

  private clearParam(): void {
    this.handledId = null;
    this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }

  // STEP 1 FIX: wait + retry - don't fail on first try
  private async waitForProcessing(id: string): Promise<any | null> {
    for (let i = 0; i < 10; i++) {
      try {
        const proc = await this.processingService.getById(id);
        if (proc) return proc;
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    return null;
  }

  private async openSettlementForProcessing(processingId: string): Promise<void> {
    try {
      // STEP 1 FIX: 1. try state backup first (from Processing page)
      let processing: any = this.router.getCurrentNavigation()?.extras?.state?.['processing'];
      // 2. if no backup, wait + retry local DB
      if (!processing) {
        processing = await this.waitForProcessing(processingId);
      }
      // 3. if still nothing, pull from Firebase then try once more
      if (!processing && navigator.onLine) {
        await this.sync.syncCollection('mineralProcessing').catch(() => {});
        processing = await this.processingService.getById(processingId);
      }
      if (!processing) { this.toast.error('Processing record not found'); this.clearParam(); return; }

      this.modalOpen = true;
      const ref = this.dialog.open(CustomerSettlementFormComponent, {
        width: '750px', maxWidth: '95vw',
        data: { processingId: processing.id, processing }
      });
      ref.afterClosed().subscribe((result: any) => {
        this.modalOpen = false;
        this.clearParam();
        if (!result?.saved) return;
        const settlementId = result?.id || result?.settlementId || result?.settlement?.id;
        if (settlementId) {
          this.router.navigate(['/app/customer-payment'], {
            queryParams: { settlementId },
          });
        }
      });
    } catch (e) {
      console.error('Failed to open settlement for processing', e);
      this.toast.error('Failed to open settlement for processing');
      this.clearParam();
    }
  }

  readonly filteredSettlements = computed(() => {
    const search = this.searchTerm().trim().toLowerCase();
    if (!search) return this.settlements();
    return this.settlements().filter((s: any) => (s.customerName || '').toLowerCase().includes(search) || (s.locationName || '').toLowerCase().includes(search));
  });

  isSettlementFullyPaid(s: any): boolean { return s.status === 'paid' || Number(s.balance ?? 0) <= 0; }
  isSettlementPaid(id: string): boolean {
    const s = this.settlements().find((x: any) => x.id === id);
    return s ? this.isSettlementFullyPaid(s) : false;
  }

  openAddSettlement(): void {
    this.dialog.open(CustomerSettlementFormComponent, { width: '750px', maxWidth: '95vw', });
  }

  openCustomerSettlementForm(): void {
    const dialogRef = this.dialog.open(CustomerSettlementFormComponent, {
      width: '750px', maxWidth: '95vw', disableClose: true,
    });

    dialogRef.afterClosed().subscribe((result: any) => {
      if (!result?.saved) return;
      const settlementId = result?.id || result?.settlementId || result?.settlement?.id;
      if (!settlementId) return;

      this.router.navigate(['/app/customer-payment'], {
        queryParams: {
          settlementId,
        },
      });
    });
  }

  openPay(settlement: any): void {
    if (this.isSettlementPaid(settlement.id)) { alert('Already paid'); return; }
    this.dialog.open(CustomerPaymentFormComponent, {
      width: '650px', maxWidth: '95vw', panelClass: 'rounded-2xl',
      data: { settlementId: settlement.id, settlement }
    });
  }
}
