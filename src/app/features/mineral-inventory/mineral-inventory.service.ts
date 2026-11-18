import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, doc, getDocs, increment, serverTimestamp, setDoc, runTransaction, query, orderBy, writeBatch, where, getDoc } from '@angular/fire/firestore';
import { Observable } from 'rxjs';

export interface MineralInventory {
  id: string;
  mineralId: string;
  mineralName: string;
  mineralType?: string;
  grade: 'low' | 'medium' | 'high' | 'raw' | 'mixed' | string;
  totalQuantity: number;
  quantity?: number;
  unit: string;
  totalIn: number;
  totalOut: number;
  wastageTracked: number;
  locationName?: string;
  updatedAt?: any;
  lastUpdated?: any;
  createdAt?: any;
}

@Injectable({ providedIn: 'root' })
export class MineralInventoryService {
  private readonly firestore = inject(Firestore);
  private invCol() { return collection(this.firestore, 'mineralInventory'); }
  private txCol() { return collection(this.firestore, 'inventoryTransactions'); }
  private auditCol() { return collection(this.firestore, 'auditLogs'); }

  getAll(): Observable<MineralInventory[]> {
    const q = query(this.invCol(), orderBy('mineralName', 'asc'));
    return collectionData(q, { idField: 'id' }) as Observable<MineralInventory[]>;
  }

  async addFromProcessing(processing: any): Promise<void> {
    const outputs = processing.outputs || [];
    const locationName = processing.locationName || '';
    const wastage = Number(processing.wastage || 0);
    const processingId = processing.id || '';

    if (!outputs.length) return;

    for (const out of outputs) {
      await this.addSingle(out, processingId, locationName, wastage / outputs.length);
    }
  }

  private async addSingle(out: any, processingId: string, locationName: string, wastagePart: number) {
    const mineralId = out.mineralId;
    const grade = out.grade || 'mixed';
    const qty = Number(out.quantity || 0);
    if (!qty || qty <= 0) return;

    const docId = `${mineralId}_${grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const ref = doc(this.firestore, 'mineralInventory', docId);

    await runTransaction(this.firestore, async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.exists() ? Number((snap.data() as any).totalQuantity || 0) : 0;
      const newQty = prev + qty;

      if (snap.exists()) {
        tx.set(ref, {
          totalQuantity: increment(qty),
          quantity: increment(qty),
          totalIn: increment(qty),
          wastageTracked: increment(wastagePart),
          lastUpdated: serverTimestamp(),
          updatedAt: serverTimestamp(),
          mineralName: out.mineralName,
          mineralType: out.mineralName?.toLowerCase(),
        }, { merge: true });
      } else {
        tx.set(ref, {
          id: docId,
          mineralId,
          mineralName: out.mineralName,
          mineralType: out.mineralName?.toLowerCase(),
          grade,
          totalQuantity: qty,
          quantity: qty,
          unit: 'kg',
          totalIn: qty,
          totalOut: 0,
          wastageTracked: wastagePart,
          locationName,
          createdAt: serverTimestamp(),
          lastUpdated: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(this.txCol()), {
        mineralId, mineralName: out.mineralName, grade,
        type: 'IN', quantity: qty, previousQty: prev, newQty,
        referenceId: processingId, referenceType: 'processing',
        createdAt: serverTimestamp(),
      });
    });
  }

  // FIXED: This now actually reverses stock, not tries to delete inventory docs
  async removeByProcessingId(processingId: string): Promise<void> {
    // Try to get outputs from processing doc first
    let outputs: any[] = [];
    try {
      const procRef = doc(this.firestore, 'mineralProcessing', processingId);
      const procSnap = await getDoc(procRef);
      if (procSnap.exists()) {
        outputs = (procSnap.data() as any).outputs || [];
      }
    } catch {}

    // Fallback: get from transaction logs
    if (outputs.length === 0) {
      const txQ = query(this.txCol(), where('referenceId', '==', processingId), where('type', '==', 'IN'));
      const txSnap = await getDocs(txQ);
      outputs = txSnap.docs.map(d => {
        const data: any = d.data();
        return { mineralId: data.mineralId, mineralName: data.mineralName, grade: data.grade, quantity: data.quantity };
      });
    }

    if (outputs.length === 0) return; // nothing to reverse

    for (const out of outputs) {
      const docId = `${out.mineralId}_${out.grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const ref = doc(this.firestore, 'mineralInventory', docId);

      await runTransaction(this.firestore, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const current = Number((snap.data() as any).totalQuantity || 0);
        const qty = Number(out.quantity || 0);
        const newQty = Math.max(0, current - qty);

        tx.set(ref, {
          totalQuantity: increment(-qty),
          quantity: increment(-qty),
          totalIn: increment(-qty),
          updatedAt: serverTimestamp(),
          lastUpdated: serverTimestamp(),
        }, { merge: true });

        tx.set(doc(this.txCol()), {
          mineralId: out.mineralId,
          mineralName: out.mineralName,
          grade: out.grade,
          type: 'OUT',
          subType: 'reversal',
          quantity: qty,
          previousQty: current,
          newQty,
          referenceId: processingId,
          referenceType: 'processing-reversal',
          createdAt: serverTimestamp(),
        });
      });
    }
  }

  async deduct(mineralId: string, grade: string, qty: number, saleId?: string): Promise<void> {
    const docId = `${mineralId}_${grade}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const ref = doc(this.firestore, 'mineralInventory', docId);

    await runTransaction(this.firestore, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error(`No stock for ${mineralId} ${grade}`);
      const current = Number((snap.data() as any).totalQuantity || 0);
      if (current < qty) throw new Error(`Insufficient stock: ${current}kg available, ${qty}kg requested`);

      const newQty = current - qty;
      tx.set(ref, {
        totalQuantity: increment(-qty),
        quantity: increment(-qty),
        totalOut: increment(qty),
        updatedAt: serverTimestamp(),
        lastUpdated: serverTimestamp(),
      }, { merge: true });

      tx.set(doc(this.txCol()), {
        mineralId, grade, type: 'OUT', quantity: qty,
        previousQty: current, newQty,
        referenceId: saleId || '', referenceType: 'sale',
        createdAt: serverTimestamp(),
      });
    });
  }

  async recalculateAll(): Promise<void> {
    // Keep this as admin repair tool, but you won't need it daily now
    const procCol = collection(this.firestore, 'mineralProcessing');
    const salesCol = collection(this.firestore, 'mineralSales');
    const [procSnap, salesSnap] = await Promise.all([getDocs(procCol), getDocs(salesCol)]);

    const map = new Map<string, { mineralId: string; mineralName: string; grade: string; in: number; out: number }>();

    procSnap.forEach(d => {
      const data: any = d.data();
      if (data.status === 'voided') return;
      const outs = data.outputs || [];
      outs.forEach((o: any) => {
        const key = `${o.mineralId}_${o.grade}`.toLowerCase();
        const existing = map.get(key) || { mineralId: o.mineralId, mineralName: o.mineralName, grade: o.grade, in: 0, out: 0 };
        existing.in += Number(o.quantity || 0);
        map.set(key, existing);
      });
    });

    salesSnap.forEach(d => {
      const data: any = d.data();
      const key = `${data.mineralId || data.mineralType}_${data.grade || 'mixed'}`.toLowerCase();
      const existing = map.get(key);
      if (existing) existing.out += Number(data.quantity || 0);
    });

    for (const [docId, val] of map.entries()) {
      const ref = doc(this.firestore, 'mineralInventory', docId);
      await setDoc(ref, {
        id: docId,
        mineralId: val.mineralId,
        mineralName: val.mineralName,
        mineralType: val.mineralName.toLowerCase(),
        grade: val.grade,
        totalQuantity: Math.max(0, val.in - val.out),
        quantity: Math.max(0, val.in - val.out),
        unit: 'kg',
        totalIn: val.in,
        totalOut: val.out,
        wastageTracked: 0,
        updatedAt: serverTimestamp(),
        lastUpdated: serverTimestamp(),
      }, { merge: true });
    }
  }
}