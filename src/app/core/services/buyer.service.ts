import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, doc, getDocs, query, where, setDoc, serverTimestamp, increment, orderBy, getDoc } from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { AuthService } from './auth.service';
import { AuditLogService } from './audit-log.service';

export interface Buyer {
  id?: string;
  name: string;
  location: string;
  phone: string; // WhatsApp number e.g. 2348012345678
  totalBoughtKg: number;
  totalBoughtNaira: number;
  totalPaid: number;
  balance: number; // negative = owes you, positive = you owe refund
  lastSaleDate?: string;
  createdAt?: any;
}

export interface BuyerLedger {
  id?: string;
  buyerId: string;
  buyerName: string;
  type: 'SALE' | 'PAYMENT' | 'DEBT';
  saleId?: string;
  amount: number; // total sale amount
  paid: number;   // amount paid now
  debt: number;   // amount - paid
  balanceAfter: number; // buyer total balance after this
  saleDetails?: string; // e.g. 100kg monazite
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class BuyerService {
  private readonly firestore = inject(Firestore);
  private readonly auth = inject(AuthService);
  private readonly audit = inject(AuditLogService);

  private readonly buyerCol = collection(this.firestore, 'buyers');
  private readonly ledgerCol = collection(this.firestore, 'buyerLedgers');

  getAll(): Observable<Buyer[]> {
    return collectionData(this.buyerCol, { idField: 'id' }) as Observable<Buyer[]>;
  }

  getLedger(buyerId: string): Observable<BuyerLedger[]> {
    const q = query(this.ledgerCol, where('buyerId', '==', buyerId), orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<BuyerLedger[]>;
  }

  getAllLedgers(): Observable<BuyerLedger[]> {
    const q = query(this.ledgerCol, orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<BuyerLedger[]>;
  }

  async findOrCreateBuyer(name: string, location: string, phone: string): Promise<string> {
    const q = query(this.buyerCol, where('name', '==', name));
    const snap = await getDocs(q);
    if (!snap.empty) return snap.docs[0].id;

    const ref = doc(this.buyerCol);
    await setDoc(ref, {
      name, location, phone,
      totalBoughtKg: 0,
      totalBoughtNaira: 0,
      totalPaid: 0,
      balance: 0,
      createdAt: serverTimestamp()
    });
    return ref.id;
  }

  async updateBalance(buyerId: string, saleAmount: number, paid: number, kg: number) {
    const ref = doc(this.firestore, 'buyers', buyerId);
    const debt = saleAmount - paid;
    await setDoc(ref, {
      totalBoughtKg: increment(kg),
      totalBoughtNaira: increment(saleAmount),
      totalPaid: increment(paid),
      balance: increment(debt), // balance = total debt owed to you
      lastSaleDate: new Date().toISOString().split('T')[0],
      updatedAt: serverTimestamp()
    }, { merge: true });
    return debt;
  }

  async addLedger(entry: Omit<BuyerLedger, 'id'|'createdAt'>) {
    const ref = doc(this.ledgerCol);
    await setDoc(ref, { ...entry, createdAt: serverTimestamp() });
  }

  // Total debt owed by all buyers - for auditing
  async getTotalDebt(): Promise<number> {
    const snap = await getDocs(this.buyerCol);
    let total = 0;
    snap.forEach(d => {
      const data = d.data() as Buyer;
      if (data.balance > 0) total += data.balance;
    });
    return total;
  }

 // PAY DEBT - NO INDEX NEEDED
async payDebt(buyerId: string, amount: number, method: string = 'cash', note: string = ''): Promise<void> {
  const buyerRef = doc(this.firestore, 'buyers', buyerId);
  const buyerSnap = await getDoc(buyerRef);
  if (!buyerSnap.exists()) throw new Error('Buyer not found');
  const buyer = buyerSnap.data() as any;

  // Only filter by buyerName - no composite index
  const salesQ = query(collection(this.firestore, 'mineralSales'), where('buyerName', '==', buyer.name));
  const salesSnap = await getDocs(salesQ);
  
  // Filter debt > 0 in JS, sort oldest first
  const unpaidSales = salesSnap.docs
    .map(d => ({ id: d.id, ...d.data() } as any))
    .filter(s => (s.debt || 0) > 0)
    .sort((a, b) => {
      const dateA = a.saleDate ? new Date(a.saleDate).getTime() : 0;
      const dateB = b.saleDate ? new Date(b.saleDate).getTime() : 0;
      return dateA - dateB;
    });
  
  let remaining = amount;
  
  for (const sale of unpaidSales) {
    if (remaining <= 0) break;
    const payForThisSale = Math.min(remaining, sale.debt);
    
    const newPaid = (sale.paidAmount || sale.paid || 0) + payForThisSale;
    const newDebt = sale.totalAmount - newPaid;
    
    await setDoc(doc(this.firestore, 'mineralSales', sale.id), {
      paidAmount: newPaid,
      debt: newDebt,
      isPaid: newDebt <= 0,
      updatedAt: serverTimestamp()
    }, { merge: true });
    
    await this.addLedger({
      buyerId,
      buyerName: buyer.name,
      type: 'PAYMENT',
      saleId: sale.id,
      amount: payForThisSale,
      paid: payForThisSale,
      debt: newDebt,
      balanceAfter: buyer.balance - payForThisSale,
      saleDetails: `Payment for ${sale.quantity}kg ${sale.mineralName} - ${method} ${note}`,
      createdBy: this.auth.user()?.email || 'system'
    });
    
    remaining -= payForThisSale;
  }

  await setDoc(buyerRef, {
    balance: increment(-amount),
    totalPaid: increment(amount),
    lastPaymentDate: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true });

  await this.audit.log({
    action: 'PAYMENT',
    collection: 'buyers',
    recordId: buyerId,
    description: `Debt payment ₦${amount} from ${buyer.name} via ${method} - Balance now ₦${buyer.balance - amount}`
  });
}

async migrateFixDebt() {
  // ONE TIME - run from ledger page
  const { collection, getDocs, writeBatch, doc } = await import('@angular/fire/firestore');
  const snap = await getDocs(collection(this.firestore, 'mineralSales'));
  let batch = writeBatch(this.firestore);
  let c = 0, fixed = 0;
  for (const d of snap.docs) {
    const data: any = d.data();
    if (data.debt === undefined) {
      const total = Number(data.totalAmount || 0);
      const paid = Number(data.paidAmount || data.paidAmount || 0);
      batch.update(doc(this.firestore, 'mineralSales', d.id), {
        paidAmount: paid,
        debt: total - paid,
        isPaid: (total - paid) <= 0
      });
      fixed++; c++;
      if (c >= 400) { await batch.commit(); batch = writeBatch(this.firestore); c = 0; }
    }
  }
  if (c > 0) await batch.commit();
  return fixed;
}
}