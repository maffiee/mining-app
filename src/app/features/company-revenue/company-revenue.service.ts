import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, query, orderBy, getDocs, addDoc, doc, deleteDoc, serverTimestamp } from '@angular/fire/firestore';
import { Observable, map } from 'rxjs';
import { AuditLogService } from 'src/app/core/services/audit-log.service';

export interface CompanyRevenue {
  id?: string;
  source: 'mineral_sale' | 'mineral_sale_payment' | 'other'; // FIXED: added payment
  sourceId?: string;
  buyerName: string;
  buyerLocation?: string;
  mineralType?: string;
  mineralName?: string;
  mineralId?: string;
  grade?: string;
  quantity?: number;
  totalAmount: number;
  revenueDate: string;
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class CompanyRevenueService {
  private readonly firestore = inject(Firestore);
  private readonly col = collection(this.firestore, 'companyRevenues');
  private readonly salesCol = collection(this.firestore, 'mineralSales');
  private readonly audit = inject(AuditLogService);

  getAll(): Observable<CompanyRevenue[]> {
    return collectionData(this.col, { idField: 'id' }) as Observable<CompanyRevenue[]>;
  }

  // FIXED: This was missing - now dashboard can sum it
  getTotal(): Observable<number> {
    return this.getAll().pipe(
      map(revenues => revenues.reduce((sum, r) => sum + Number(r.totalAmount || 0), 0))
    );
  }

  async recalculateAll(): Promise<void> {
    const salesSnap = await getDocs(this.salesCol);
    const revenueSnap = await getDocs(this.col);

    for (const d of revenueSnap.docs) {
      await deleteDoc(doc(this.firestore, 'companyRevenues', d.id));
    }

    for (const s of salesSnap.docs) {
      const sale: any = s.data();
      await addDoc(this.col, {
        source: 'mineral_sale',
        sourceId: s.id,
        buyerName: sale.buyerName,
        buyerLocation: sale.buyerLocation,
        mineralType: sale.mineralType || sale.mineralName,
        mineralName: sale.mineralName,
        mineralId: sale.mineralId,
        grade: sale.grade,
        quantity: sale.quantity,
        totalAmount: sale.paidAmount ?? sale.totalAmount,
        revenueDate: sale.saleDate,
        createdAt: serverTimestamp(),
      });
    }
  }
}
