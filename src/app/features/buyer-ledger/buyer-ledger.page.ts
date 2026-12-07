import { Component, inject, signal, computed } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { IonContent, IonHeader, IonToolbar } from '@ionic/angular/standalone';
import { BuyerService } from '../../core/services/buyer.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { WhatsappService } from '../../core/services/whatsapp.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { ToastService} from "../../core/services/toast";
import { AlertService} from "../../core/services/alert";
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-buyer-ledger',
  standalone: true,
  imports: [IonToolbar, IonHeader, CommonModule, IonContent, DecimalPipe],
  templateUrl: './buyer-ledger.page.html'
})
export class BuyerLedgerPage {
  private buyerService = inject(BuyerService);
  private whatsapp = inject(WhatsappService);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly alerts = inject(AlertService);
  private readonly sync = inject(SyncService);


  showPayModal = signal(false);
  selectedBuyer = signal<any>(null);
  payAmount = signal(0);
  payMethod = signal('cash');
  paying = signal(false);

  isSuperAdmin = this.auth.isOwner;

  buyers = toSignal(this.buyerService.getAll(), { initialValue: [] as any[] });
  ledgers = toSignal(this.buyerService.getAllLedgers(), { initialValue: [] as any[] });

  // FIX: New tab has empty local DB. Must sync on open, then reload.
  async ngOnInit() {
    if (navigator.onLine) {
      await this.sync.syncCollection('buyers').catch(() => {});
      await this.sync.syncCollection('buyerLedger').catch(() => {});
      await this.sync.syncCollection('mineralSales').catch(() => {});
    }
    const s: any = this.buyerService as any;
    if (s.reload) await s.reload().catch(() => {});
    if (s.reloadLedgers) await s.reloadLedgers().catch(() => {});
  }

  totalDebt = computed(() => this.buyers().reduce((s: number, b: any) => s + (b.balance > 0 ? b.balance : 0), 0));
  debtors = computed(() => this.buyers().filter((b: any) => b.balance > 0).sort((a: any,b: any) => b.balance - a.balance));

  remindDebtor(buyer: any) {
    const msg = `Hello ${buyer.name}, this is JOS BREED MINING. Your outstanding balance is ₦${buyer.balance}. You bought ${buyer.totalBoughtKg}kg total. Please arrange payment. Thank you.`;
    this.whatsapp.openWhatsApp(buyer.phone, msg);
  }

  async collectPayment(buyer: any, amount: number) {
    // You can build a small form to collect
    this.alerts.info(`Collect ₦${amount} from ${buyer.name} - Implement payment form`)
    // alert(`Collect ₦${amount} from ${buyer.name} - Implement payment form`);
  }


   openPayModal(buyer: any) {
    this.selectedBuyer.set(buyer);
    this.payAmount.set(buyer.balance);
    this.showPayModal.set(true);
  }
  async confirmPay() {
    const buyer = this.selectedBuyer();
    const amount = Number(this.payAmount());
    if (!buyer || amount <= 0 || amount > buyer.balance) {
      this.alerts.info('Invalid amount');
      return;
    }
    this.paying.set(true);
    try {
      await this.buyerService.payDebt(buyer.id, amount, this.payMethod());
      this.showPayModal.set(false);
      this.alerts.info(`Paid ₦${amount} - ${buyer.name} now owes ₦${buyer.balance - amount}`);
    } catch (e: any) {
      alert(e.message);
    } finally {
      this.paying.set(false);
    }
  }
  async runMigration() {
    const fixed = await this.buyerService.migrateFixDebt();
    this.alerts.info(`Fixed ${fixed} sales`);
  }
}
