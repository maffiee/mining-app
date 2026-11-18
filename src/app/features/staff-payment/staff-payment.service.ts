import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, addDoc, serverTimestamp, getDocs, query, where, doc, runTransaction, setDoc } from '@angular/fire/firestore';
import { Observable } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class StaffPaymentService {
  private readonly firestore = inject(Firestore);
  private readonly col = collection(this.firestore, 'staffPayments');
  private readonly expenseCol = collection(this.firestore, 'companyExpenses');

  getAll(): Observable<any[]> {
    return collectionData(this.col, { idField: 'id' }) as any;
  }

  async isPaid(staffId: string, month: string): Promise<boolean> {
    const q = query(this.col, where('staffId','==', staffId), where('paymentMonth','==', month));
    const snap = await getDocs(q);
    return !snap.empty;
  }

  async create(payment: any): Promise<void> {
    // DETERMINISTIC ID prevents double-pay even with bad network
    const paymentId = `${payment.staffId}_${payment.paymentMonth}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const paymentRef = doc(this.col, paymentId);
    const expenseRef = doc(this.expenseCol); // auto ID

    await runTransaction(this.firestore, async (tx) => {
      const existing = await tx.get(paymentRef);
      if (existing.exists()) {
        throw new Error(`${payment.staffName} already paid for ${payment.paymentMonth}`);
      }

      tx.set(paymentRef, {
        ...payment,
        id: paymentId,
        createdAt: serverTimestamp()
      });

      tx.set(expenseRef, {
        category: 'labor',
        amount: payment.amount,
        description: `${payment.paymentType} - ${payment.staffName} (${payment.role}) - ${payment.paymentMonth}`,
        expenseDate: payment.paymentDate,
        relatedStaffPaymentId: paymentId,
        staffId: payment.staffId,
        createdAt: serverTimestamp(),
      });
    });
  }
}