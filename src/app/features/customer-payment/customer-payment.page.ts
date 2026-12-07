import { Component, computed, inject, OnInit, OnDestroy, signal } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { CustomerPaymentService } from './customer-payment.service';
import { CustomerPaymentFormComponent } from './customer-payment-form/customer-payment-form.component';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ActivatedRoute, Router } from "@angular/router";
import { ToastService } from "../../core/services/toast";
import { Subscription } from "rxjs";
import { SyncService} from "../../core/services/sync.service";
import { CustomerSettlementService } from "../customer-settlement/customer-settlement.service";

@Component({
  selector: 'app-customer-payment-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe],
  templateUrl: './customer-payment.page.html',
})
export class CustomerPaymentPage implements OnInit, OnDestroy {
  private readonly service = inject(CustomerPaymentService);
  private readonly dialog = inject(MatDialog);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly customerSettlementService = inject(CustomerSettlementService);
  private readonly toast = inject(ToastService);
  private sync = inject(SyncService);

  private querySub?: Subscription;
  private modalOpen = false;
  private handledId: string | null = null;

  readonly payments = toSignal(this.service.getAll(), { initialValue: [] as any });
  readonly searchTerm = signal('');

  // CHANGE 1: Reload from SQLite when page opens
async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('customerSettlements').catch(() => {});
      await this.sync.syncCollection('customerPayment').catch(() => {});
    }
    this.service.reload();
    this.querySub = this.route.queryParamMap.subscribe(params => {
      const settlementId = params.get('settlementId');
      if (!settlementId || settlementId === this.handledId || this.modalOpen) return;
      this.handledId = settlementId;
      this.openPaymentForSettlement(settlementId);
    });
  }

  ngOnDestroy(): void { this.querySub?.unsubscribe(); }

  private clearParam(): void {
    this.handledId = null;
    this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }

  private async openPaymentForSettlement(settlementId: string): Promise<void> {
    try {
      const settlement = await this.customerSettlementService.getById(settlementId);
      if (!settlement) { this.toast.error('Settlement record not found'); this.clearParam(); return; }

      this.modalOpen = true;
      const ref = this.dialog.open(CustomerPaymentFormComponent, {
        width: '650px', maxWidth: '95vw',
        panelClass: 'rounded-2xl',
        data: { settlementId: settlement.id, settlement }
      });
      ref.afterClosed().subscribe(() => { this.modalOpen = false; this.clearParam(); });
    } catch (e) {
      console.error('Error opening payment form:', e);
      this.toast.error('Error opening payment form');
      this.clearParam();
    }
  }

  // CHANGE 2: Safe guards for search
  readonly filteredPayments = computed(() => {
    const search = this.searchTerm().trim().toLowerCase();
    if (!search) return this.payments() as any[];
    return (this.payments() as any[]).filter((p: any) =>
      (p.customerName || '').toLowerCase().includes(search) ||
      (p.paymentMethod || '').toLowerCase().includes(search) ||
      (p.reference || '').toLowerCase().includes(search)
    );
  });

  openAddPayment(): void {
    this.dialog.open(CustomerPaymentFormComponent, {
      width: '650px',
      maxWidth: '95vw',
      panelClass: 'rounded-2xl',
    });
  }
}
