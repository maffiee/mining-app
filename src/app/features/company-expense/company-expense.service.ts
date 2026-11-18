import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, getDocs, getDoc, addDoc, serverTimestamp, deleteDoc, doc, updateDoc, query, orderBy } from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { AuditLogService } from '../../core/services/audit-log.service';

export type ExpenseCategory = 'transport' | 'customer_payment' | 'diesel' | 'labor' | 'other';

export interface CompanyExpense {
  id?: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  customerName?: string;
  settlementId?: string;
  mineralName?: string;
  quantity?: number;
  expenseDate: string;
  relatedSaleId?: string;
  relatedPaymentId?: string;
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class CompanyExpenseService {
  private readonly firestore = inject(Firestore);
  private readonly col = collection(this.firestore, 'companyExpenses');
  private readonly salesCol = collection(this.firestore, 'mineralSales');
  private readonly paymentsCol = collection(this.firestore, 'customerPayments');
  private readonly settlementsCol = collection(this.firestore, 'customerSettlements');
  private readonly audit = inject(AuditLogService);

  private normalizeAmount(value: unknown): number {
    if (value === null || value === undefined || value === '') return 0;
    const parsed = typeof value === 'string' ? Number(String(value).replace(/[^0-9.-]/g, '')) : Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  getAll(): Observable<CompanyExpense[]> {
    const q = query(this.col, orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<CompanyExpense[]>;
  }

  getTotal(): Observable<number> {
    return this.getAll().pipe(map(list => list.reduce((s, r) => s + this.normalizeAmount(r.amount), 0)));
  }

  // Auto-create expense when customer is paid — PRODUCTION
  async addFromCustomerPayment(payment: { id?: string; customerName: string; settlementId: string; amountPaid: number; paymentDate?: string }): Promise<void> {
  const amount = this.normalizeAmount(payment.amountPaid);
  if (amount <= 0) return;

  let settlement: any = null;
  try {
    const snap = await getDoc(doc(this.firestore, 'customerSettlements', payment.settlementId));
    if (snap.exists()) settlement = snap.data();
  } catch {}

  // Build real description from your items array
  let mineralSummary = '';
  if (settlement?.items?.length) {
    if (settlement.items.length === 1) {
      mineralSummary = `${settlement.items[0].quantity}kg ${settlement.items[0].mineralName}`;
    } else {
      // For multiple minerals like yours: Zircon, Iron, Monazite
      mineralSummary = `${settlement.totalQuantity}kg (${settlement.items.map((i:any) => `${i.mineralName} ${i.quantity}kg`).join(', ')})`;
    }
  } else {
    mineralSummary = `${settlement?.totalQuantity || ''}kg`;
  }

  const description = `Payment to ${payment.customerName} - ${mineralSummary} - ₦${Number(amount).toLocaleString()} of ₦${Number(settlement?.totalAmount || amount).toLocaleString()}`;

  await addDoc(this.col, {
    category: 'customer_payment' as ExpenseCategory,
    amount,
    description, // NEVER ID — real value
    customerName: payment.customerName,
    settlementId: payment.settlementId,
    mineralName: settlement?.items?.[0]?.mineralName || '',
    quantity: settlement?.totalQuantity || 0,
    expenseDate: payment.paymentDate || new Date().toISOString().split('T')[0],
    relatedPaymentId: payment.id || '',
    createdAt: serverTimestamp(),
  });
}

  async recalculateAll(): Promise<void> {
    const [salesSnap, paySnap, expenseSnap] = await Promise.all([
      getDocs(this.salesCol),
      getDocs(this.paymentsCol),
      getDocs(this.col)
    ]);

    for (const d of expenseSnap.docs) {
      const data = d.data() as any;
      if (data.category === 'transport' || data.category === 'customer_payment') {
        await deleteDoc(doc(this.firestore, 'companyExpenses', d.id));
      }
    }

    for (const s of salesSnap.docs) {
      const sale: any = s.data();
      const transportCost = this.normalizeAmount(sale.transportationCost);
      if (transportCost > 0) {
        await addDoc(this.col, {
          category: 'transport',
          amount: transportCost,
          description: `Transport to ${sale.buyerLocation} for ${sale.buyerName} - ${sale.quantity}kg ${sale.mineralType}`,
          expenseDate: sale.saleDate,
          relatedSaleId: s.id,
          createdAt: serverTimestamp(),
        });
      }
    }

    for (const p of paySnap.docs) {
      const pay: any = p.data();
      const amount = this.normalizeAmount(pay.amountPaid ?? pay.amount ?? 0);
      if (amount <= 0) continue;

      let settlement: any = null;
      try {
        if (pay.settlementId) {
          const snap = await getDoc(doc(this.firestore, 'customerSettlements', pay.settlementId));
          if (snap.exists()) settlement = snap.data();
        }
      } catch {}

      // Same logic as addFromCustomerPayment
      let mineralSummary = '';
      if (settlement?.items?.length) {
        if (settlement.items.length === 1) {
          mineralSummary = `${settlement.items[0].quantity}kg ${settlement.items[0].mineralName}`;
        } else {
          mineralSummary = `${settlement.totalQuantity}kg (${settlement.items.map((i:any) => `${i.mineralName} ${i.quantity}kg`).join(', ')})`;
        }
      } else {
        mineralSummary = `${settlement?.totalQuantity || ''}kg`;
      }

      await addDoc(this.col, {
        category: 'customer_payment',
        amount,
        description: `Payment to ${pay.customerName || settlement?.customerName} - ${mineralSummary} - ₦${Number(amount).toLocaleString()} of ₦${Number(settlement?.totalAmount || amount).toLocaleString()}`,
        customerName: pay.customerName || settlement?.customerName || '',
        settlementId: pay.settlementId || '',
        mineralName: settlement?.items?.[0]?.mineralName || '',
        quantity: settlement?.totalQuantity || 0,
        expenseDate: pay.paymentDate || new Date().toISOString().split('T')[0],
        relatedPaymentId: p.id,
        createdAt: serverTimestamp(),
      });
    }
  }

  async create(expense: Omit<CompanyExpense, 'id'>): Promise<void> {
    const docRef = await addDoc(this.col, {
      ...expense,
      amount: this.normalizeAmount(expense.amount),
      expenseDate: expense.expenseDate || new Date().toISOString().split('T')[0],
      createdAt: serverTimestamp(),
    });
    await this.audit.log({ action: 'CREATE', collection: 'companyExpenses', recordId: docRef.id, description: `Expense ₦${expense.amount} - ${expense.description}` });
  }

  async update(id: string, data: Partial<CompanyExpense>): Promise<void> {
    const ref = doc(this.firestore, 'companyExpenses', id);
    const snap = await getDoc(ref);
    const old = snap.exists() ? snap.data() as any : null;
    await updateDoc(ref, {
      ...data,
      ...(data.amount !== undefined ? { amount: this.normalizeAmount(data.amount) } : {}),
      updatedAt: serverTimestamp(),
    });
    await this.audit.log({ action: 'UPDATE', collection: 'companyExpenses', recordId: id, description: `Updated expense ${id}`, before: old, after: data });
  }

  async delete(id: string): Promise<void> {
    const ref = doc(this.firestore, 'companyExpenses', id);
    const snap = await getDoc(ref);
    const old = snap.exists() ? snap.data() as any : null;
    await deleteDoc(ref);
    await this.audit.log({ action: 'DELETE', collection: 'companyExpenses', recordId: id, description: `Deleted expense ${old?.description}`, before: old });
  }
}
