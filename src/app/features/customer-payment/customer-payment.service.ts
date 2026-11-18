import { Injectable, inject } from '@angular/core';
import {
  Firestore, collection, collectionData, serverTimestamp,
  doc, runTransaction, query, orderBy, where, getDocs
} from '@angular/fire/firestore';
import { Observable } from 'rxjs';

export interface CustomerPayment {
  id: string;
  settlementId: string;
  customerId: string;
  customerName: string;
  locationId?: string;
  locationName?: string;
  settlementAmount: number;
  amountPaid: number;
  balanceAfter: number;
  previousBalance: number;
  balance: number; // keep old field for your table compatibility = balanceAfter
  paymentMethod: 'cash' | 'transfer' | 'pos';
  paymentDate: string;
  reference?: string;
  notes?: string;
  status: 'partially-paid' | 'paid' | 'pending';
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class CustomerPaymentService {
  private readonly firestore = inject(Firestore);
  private paymentCol() { return collection(this.firestore, 'customerPayments'); }
  private auditCol() { return collection(this.firestore, 'auditLogs'); }
  private expenseCol() { return collection(this.firestore, 'companyExpenses'); }

  getAll(): Observable<CustomerPayment[]> {
    const q = query(this.paymentCol(), orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<CustomerPayment[]>;
  }

  // async create(payment: Omit<CustomerPayment, 'id' | 'createdAt' | 'balanceAfter' | 'previousBalance' | 'balance' | 'status'> & { amountPaid: number }): Promise<string> {
  //   const settlementRef = doc(this.firestore, 'customerSettlements', payment.settlementId);

  //   const newId = await runTransaction(this.firestore, async (tx) => {
  //     const settSnap = await tx.get(settlementRef);
  //     if (!settSnap.exists()) throw new Error('Settlement not found');
  //     const sett: any = settSnap.data();
  //     const currentBalance = Number(sett.balance || 0);
  //     const currentPaid = Number(sett.amountPaid || 0);
  //     const amount = Number(payment.amountPaid);

  //     if (amount <= 0) throw new Error('Invalid amount');
  //     if (amount > currentBalance) throw new Error(`OVERPAY BLOCKED: Trying to pay ₦${amount.toLocaleString()} but balance is ₦${currentBalance.toLocaleString()}`);

  //     const newBalance = currentBalance - amount;
  //     const newPaid = currentPaid + amount;
  //     const newStatus = newBalance === 0 ? 'paid' : 'partially-paid';

  //     const payRef = doc(this.paymentCol());
  //     tx.set(payRef, {
  //       ...payment,
  //       previousBalance: currentBalance,
  //       balanceAfter: newBalance,
  //       balance: newBalance, // for your old UI
  //       status: newStatus,
  //       createdAt: serverTimestamp(),
  //     });

  //     tx.update(settlementRef, {
  //       amountPaid: newPaid,
  //       balance: newBalance,
  //       status: newStatus,
  //       updatedAt: serverTimestamp(),
  //     });

  //     tx.set(doc(this.auditCol()), {
  //       action: 'CREATE', module: 'customer-payments', docId: payRef.id,
  //       settlementId: payment.settlementId, customerName: payment.customerName,
  //       amount, previousBalance: currentBalance, newBalance,
  //       createdAt: serverTimestamp(),
  //     });

  //     tx.set(doc(this.expenseCol()), {
  //       category: 'customer_payment', amount,
  //       description: `Payment to ${payment.customerName} - ${payment.settlementId}`,
  //       expenseDate: payment.paymentDate, relatedPaymentId: payRef.id,
  //       settlementId: payment.settlementId, createdAt: serverTimestamp(),
  //     });

  //     return payRef.id;
  //   });
  //   return newId;
  // }

  async create(payment: Omit<CustomerPayment, 'id' | 'createdAt' | 'balanceAfter' | 'previousBalance' | 'balance' | 'status'> & { amountPaid: number }): Promise<string> {
  const settlementRef = doc(this.firestore, 'customerSettlements', payment.settlementId);

  const newId = await runTransaction(this.firestore, async (tx) => {
    const settSnap = await tx.get(settlementRef);
    if (!settSnap.exists()) throw new Error('Settlement not found');
    const sett: any = settSnap.data();
    const currentBalance = Number(sett.balance || 0);
    const currentPaid = Number(sett.amountPaid || 0);
    const amount = Number(payment.amountPaid);

    if (amount <= 0) throw new Error('Invalid amount');
    if (amount > currentBalance) throw new Error(`OVERPAY BLOCKED: Trying to pay ₦${amount.toLocaleString()} but balance is ₦${currentBalance.toLocaleString()}`);

    const newBalance = currentBalance - amount;
    const newPaid = currentPaid + amount;
    const newStatus = newBalance === 0 ? 'paid' : 'partially-paid';

    const payRef = doc(this.paymentCol());
    tx.set(payRef, {
      ...payment,
      previousBalance: currentBalance,
      balanceAfter: newBalance,
      balance: newBalance,
      status: newStatus,
      createdAt: serverTimestamp(),
    });

    tx.update(settlementRef, {
      amountPaid: newPaid,
      balance: newBalance,
      status: newStatus,
      updatedAt: serverTimestamp(),
    });

    tx.set(doc(this.auditCol()), {
      action: 'CREATE', module: 'customer-payments', docId: payRef.id,
      settlementId: payment.settlementId, customerName: payment.customerName,
      amount, previousBalance: currentBalance, newBalance,
      createdAt: serverTimestamp(),
    });

    // FIXED - NO ID, REAL MINERAL SUMMARY
    let mineralSummary = 'Settlement';
    if (sett.items?.length) {
      mineralSummary = sett.items.length === 1
        ? `${sett.items[0].quantity}kg ${sett.items[0].mineralName}`
        : `${sett.totalQuantity}kg (${sett.items.map((i:any) => `${i.mineralName}`).join(', ')})`;
    }

    tx.set(doc(this.expenseCol()), {
      category: 'customer_payment',
      amount,
      description: `Payment to ${payment.customerName} - ${mineralSummary} - ₦${amount.toLocaleString()}`,
      customerName: payment.customerName,
      mineralName: sett.items?.[0]?.mineralName || '',
      quantity: sett.totalQuantity || 0,
      expenseDate: payment.paymentDate,
      relatedPaymentId: payRef.id,
      settlementId: payment.settlementId,
      createdAt: serverTimestamp(),
    });

    return payRef.id;
  });
  return newId;
}
}
