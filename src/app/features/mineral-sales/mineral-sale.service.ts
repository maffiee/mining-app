import { Injectable, inject } from '@angular/core';
import { Firestore, addDoc, collection, collectionData, doc, serverTimestamp, getDoc, query, orderBy } from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { MineralInventoryService } from '../mineral-inventory/mineral-inventory.service';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { BuyerService } from '../../core/services/buyer.service';
import { WhatsappService } from '../../core/services/whatsapp.service';

export interface MineralSale {
  id?: string;
  buyerName: string;
  buyerLocation: string;
  buyerPhone?: string;
  mineralId: string;
  mineralName: string;
  mineralType?: string; // compat
  grade: 'low' | 'medium' | 'high' | 'mixed' | string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  paidAmount?: number;
  debt?: number;
  saleDate: string;
  notes?: string;
  createdAt?: any;
  createdBy?: string;
}

@Injectable({ providedIn: 'root' })
export class MineralSaleService {
  private readonly firestore = inject(Firestore);
  private readonly inventoryService = inject(MineralInventoryService);
  private readonly audit = inject(AuditLogService);
  private readonly col = collection(this.firestore, 'mineralSales');
  private readonly revenueCol = collection(this.firestore, 'companyRevenues');
  private readonly buyerService = inject(BuyerService);
  private readonly whatsappService = inject(WhatsappService);
  private readonly auth = inject(AuthService);

  getAll(): Observable<MineralSale[]> {
    const q = query(this.col, orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<MineralSale[]>;
  }

  async create(sale: Omit<MineralSale, 'id' | 'createdAt'>): Promise<string> {
    // 1. Deduct stock — DYNAMIC mineralId + grade
    await this.inventoryService.deduct(sale.mineralId, sale.grade, sale.quantity);

    const paid = (sale as any).paidAmount ?? sale.totalAmount;
    const debt = sale.totalAmount - paid;

    const saleRef = await addDoc(this.col, {
      ...sale,
      mineralType: sale.mineralName.toLowerCase(), // compat
      paidAmount: paid,
      debt,
      createdAt: serverTimestamp(),
      createdBy: this.auth.user()?.email || 'system'
    });

    // 2. Buyer ledger
    try {
      const buyerId = await this.buyerService.findOrCreateBuyer(sale.buyerName, sale.buyerLocation, (sale as any).buyerPhone || '');
      await this.buyerService.updateBalance(buyerId, sale.totalAmount, paid, sale.quantity);
      const buyerSnap = await getDoc(doc(this.firestore, 'buyers', buyerId));
      const balanceAfter = (buyerSnap.data() as any)?.balance || 0;
      await this.buyerService.addLedger({
        buyerId, buyerName: sale.buyerName,
        type: debt > 0 ? 'DEBT' : 'SALE',
        saleId: saleRef.id,
        amount: sale.totalAmount, paid, debt, balanceAfter,
        saleDetails: `${sale.quantity}kg ${sale.mineralName}(${sale.grade})`,
        createdBy: this.auth.user()?.email || 'system'
      });
    } catch (e) { console.error('Buyer ledger failed', e); }

    // 3. Audit
    await this.audit.log({
      action: 'CREATE', collection: 'mineralSales', recordId: saleRef.id,
      description: `Sold ${sale.quantity}kg ${sale.mineralName}(${sale.grade}) for ₦${sale.totalAmount} to ${sale.buyerName} — Paid ₦${paid}, Debt ₦${debt}`
    });

    // 4. Revenue
    await addDoc(this.revenueCol, {
      source: 'mineral_sale', sourceId: saleRef.id,
      buyerName: sale.buyerName, buyerLocation: sale.buyerLocation,
      mineralId: sale.mineralId, mineralName: sale.mineralName, grade: sale.grade,
      quantity: sale.quantity, totalAmount: paid,
      revenueDate: sale.saleDate, createdAt: serverTimestamp(),
    });

    // 5. WhatsApp only here
    try {
      const phone = (sale as any).buyerPhone;
      if (phone) await this.whatsappService.sendToBuyerAndOwner({ ...sale, id: saleRef.id } as any, phone, this.auth.user()?.email || 'Staff', debt);
    } catch (e) { console.error('WhatsApp failed', e); }

    return saleRef.id;
  }

  async update(id: string, data: Partial<MineralSale>): Promise<void> {
  const ref = doc(this.firestore, 'mineralSales', id);
  const oldSnap = await getDoc(ref);
  if (!oldSnap.exists()) throw new Error('Sale not found');
  const old = oldSnap.data() as MineralSale;

  // Handle stock diff
  if (data.quantity && Number(data.quantity) !== Number(old.quantity)) {
    const diff = Number(data.quantity) - Number(old.quantity);
    if (diff > 0) {
      await this.inventoryService.deduct(data.mineralId || old.mineralId, data.grade || old.grade, diff, id);
    } else {
      const invRef = doc(this.firestore, 'mineralInventory', `${old.mineralId}_${old.grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_'));
      const { increment, setDoc } = await import('@angular/fire/firestore');
      await setDoc(invRef, {
        totalQuantity: increment(Math.abs(diff)),
        quantity: increment(Math.abs(diff)),
        totalOut: increment(-Math.abs(diff)),
        updatedAt: serverTimestamp()
      }, { merge: true });
    }
  }

  const totalAmount = (data.quantity || old.quantity) * (data.unitPrice || old.unitPrice);
  const paidAmount = data.paidAmount ?? (old as any).paidAmount ?? totalAmount;

  const { updateDoc } = await import('@angular/fire/firestore');
  await updateDoc(ref, {
    ...data,
    totalAmount,
    paidAmount,
    debt: totalAmount - paidAmount,
    updatedAt: serverTimestamp()
  });

  await this.audit.log({ action: 'UPDATE', collection: 'mineralSales', recordId: id, description: `Updated sale ${old.buyerName}: ${old.quantity}kg → ${data.quantity}kg` });
}
}
