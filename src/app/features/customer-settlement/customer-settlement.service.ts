import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  addDoc,
  collection,
  collectionData,
  doc,
  serverTimestamp,
  updateDoc,
  query,
  orderBy,
  getDocs,
  where,
  writeBatch,
  getDoc
} from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { CustomerSettlement, SettlementItem } from './customer-settlement.model';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { CompanyExpenseService } from '../company-expense/company-expense.service';

@Injectable({ providedIn: 'root' })
export class CustomerSettlementService {
  private readonly firestore = inject(Firestore);
  private readonly audit = inject(AuditLogService);
  private readonly auth = inject(AuthService);
  private readonly expenseService = inject(CompanyExpenseService);

  private col() { return collection(this.firestore, 'customerSettlements'); }
  private paymentsCol() { return collection(this.firestore, 'customerPayments'); }
  private pricingCol() { return collection(this.firestore, 'mineral_pricing'); }

  getAll(): Observable<CustomerSettlement[]> {
    const q = query(this.col(), orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<CustomerSettlement[]>;
  }

  async getPrice(mineralId: string, locationId: string, grade: 'low'|'medium'|'high'): Promise<number> {
    const q = query(this.pricingCol(), where('mineralId', '==', mineralId), where('locationId', '==', locationId));
    const snap = await getDocs(q);
    if (snap.empty) throw new Error(`No price set for ${mineralId} in ${locationId} — set price in Mineral Pricing`);
    const data: any = snap.docs[0].data();
    if (grade === 'low') return Number(data.lowPrice || 0);
    if (grade === 'medium') return Number(data.mediumPrice || 0);
    if (grade === 'high') return Number(data.highPrice || 0);
    return 0;
  }

  async removeByProcessingId(processingId: string): Promise<void> {
    const q = query(this.col(), where('processingId', '==', processingId));
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(this.firestore);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  async addFromProcessing(params: {
    processingId: string;
    customerId: string;
    customerName: string;
    locationId: string;
    locationName: string;
    outputs: { mineralId: string; mineralName: string; grade: 'low'|'medium'|'high'; quantity: number }[];
    date: string;
  }): Promise<string> {
    const items: SettlementItem[] = [];
    let totalAmount = 0;
    let totalQuantity = 0;

    for (const out of params.outputs) {
      const unitPrice = await this.getPrice(out.mineralId, params.locationId, out.grade);
      const qty = Number(out.quantity);
      const amount = unitPrice * qty;
      items.push({ mineralId: out.mineralId, mineralName: out.mineralName, grade: out.grade, quantity: qty, unitPrice, amount });
      totalAmount += amount;
      totalQuantity += qty;
    }

    const payload: any = {
      processingId: params.processingId,
      customerId: params.customerId,
      customerName: params.customerName,
      locationId: params.locationId,
      locationName: params.locationName,
      items,
      totalQuantity,
      totalAmount,
      amountPaid: 0,
      balance: totalAmount,
      status: 'pending',
      date: params.date || new Date().toISOString().split('T')[0],
      createdAt: serverTimestamp(),
      createdBy: this.auth.user()?.email || 'system',
      updatedAt: serverTimestamp(),
    };

    const docRef = await addDoc(this.col(), payload);
    const itemsDesc = items.map(i => `${i.quantity}kg ${i.mineralName}(${i.grade}) @ ₦${i.unitPrice} = ₦${i.amount}`).join(', ');
    await this.audit.log({
      action: 'CREATE',
      collection: 'customerSettlements',
      recordId: docRef.id,
      description: `Settlement from processing ${params.locationName} for ${params.customerName} → ${itemsDesc} | Total ₦${totalAmount}`,
    });
    return docRef.id;
  }

  async create(settlement: Omit<CustomerSettlement, 'id' | 'createdAt' | 'createdBy'>): Promise<string> {
    if (!settlement.items?.length) throw new Error('Settlement needs items');

    const totalAmount = settlement.items.reduce((s, i) => s + Number(i.amount || 0), 0);
    const totalQuantity = settlement.items.reduce((s, i) => s + Number(i.quantity || 0), 0);
    const amountPaid = Number((settlement as any).amountPaid || 0);

    const payload: any = {
      ...settlement,
      totalAmount,
      totalQuantity,
      balance: totalAmount - amountPaid,
      status: totalAmount - amountPaid <= 0 ? 'paid' : amountPaid > 0 ? 'partially-paid' : 'pending',
      date: settlement.date || new Date().toISOString().split('T')[0],
      createdAt: serverTimestamp(),
      createdBy: this.auth.user()?.email || 'system',
      updatedAt: serverTimestamp(),
    };

    const docRef = await addDoc(this.col(), payload);
    const itemsDesc = settlement.items.map(i => `${i.quantity}kg ${i.mineralName}(${i.grade}) @ ₦${i.unitPrice} = ₦${i.amount}`).join(', ');
    await this.audit.log({
      action: 'CREATE',
      collection: 'customerSettlements',
      recordId: docRef.id,
      description: `Settlement for ${settlement.customerName} from ${settlement.locationName} → ${itemsDesc} | Total ₦${totalAmount} | Balance ₦${payload.balance}`,
    });
    return docRef.id;
  }

  // PRODUCTION: Payment + auto expense with real settlement value
  async updatePayment(id: string, amountPaid: number, balance: number, status: 'pending' | 'partially-paid' | 'paid'): Promise<void> {
    const ref = doc(this.firestore, 'customerSettlements', id);
    const snap = await getDocs(query(this.col(), where('__name__', '==', id)));

    // Get settlement data for expense description
    let settlementData: any = null;
    try {
      const docSnap = await (await import('@angular/fire/firestore')).getDoc(ref);
      if (docSnap.exists()) settlementData = docSnap.data();
    } catch {}

    await updateDoc(ref, { amountPaid, balance, status, updatedAt: serverTimestamp() });

    // If money paid, create customerPayments + companyExpenses auto
    if (amountPaid > 0) {
      const paymentRef = await addDoc(this.paymentsCol(), {
        settlementId: id,
        customerId: settlementData?.customerId || '',
        customerName: settlementData?.customerName || '',
        amountPaid,
        balance,
        status,
        paymentDate: new Date().toISOString().split('T')[0],
        createdAt: serverTimestamp(),
        createdBy: this.auth.user()?.email || 'system',
      });

      // Auto expense with REAL settlement value — fixes your rLTNDwAaR7AVN3bFsldz issue
      await this.expenseService.addFromCustomerPayment({
        id: paymentRef.id,
        customerName: settlementData?.customerName || 'customer',
        settlementId: id,
        amountPaid,
        paymentDate: new Date().toISOString().split('T')[0],
      });
    }

    await this.audit.log({
      action: 'UPDATE',
      collection: 'customerSettlements',
      recordId: id,
      description: `Payment — Paid ₦${amountPaid}, Balance ₦${balance}, Status ${status}`,
    });
  }

  async getById(id: string): Promise<CustomerSettlement | null> {
    const docRef = doc(this.firestore, 'customerSettlements', id);
    const snap = await getDoc(docRef);

    if (!snap.exists()) return null;

    const item = snap.data() as Partial<CustomerSettlement>;

    return {
      id: snap.id,
      processingId: item.processingId ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? 'Unknown',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? '',
      items: item.items ?? [],
      totalQuantity: Number(item.totalQuantity ?? 0),
      totalAmount: Number(item.totalAmount ?? 0),
      amountPaid: Number(item.amountPaid ?? 0),
      balance: Number(item.balance ?? 0),
      status: item.status ?? 'pending',
      date: item.date ?? new Date().toISOString().split('T')[0],
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? 'system',
    };
  }
}
