import { Injectable, inject } from '@angular/core';
import {
  Firestore, collection, collectionData, addDoc, doc,
  serverTimestamp, updateDoc, query, orderBy, getDoc, writeBatch,
  getDocs,
  where
} from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { MineralProcessing } from './mineral-processing.model';
import { AuditLogService } from '../../core/services/audit-log.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { MineralInventoryService } from '../mineral-inventory/mineral-inventory.service';
import {SettlementItem} from "../customer-settlement/customer-settlement.model";

@Injectable({ providedIn: 'root' })
export class MineralProcessingService {
  private readonly firestore = inject(Firestore);
  private readonly audit = inject(AuditLogService);
  private readonly auth = inject(AuthService);
  private readonly inventoryService = inject(MineralInventoryService);

  private col() { return collection(this.firestore, 'mineralProcessing'); }

  getAll(): Observable<MineralProcessing[]> {
    const q = query(this.col(), orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<MineralProcessing[]>;
  }

  async create(processing: Omit<MineralProcessing, 'id' | 'createdAt' | 'totalOutputQuantity' | 'wastage' | 'recoveryRate' | 'status' | 'createdBy'>): Promise<string> {
    const totalOutput = processing.outputs.reduce((sum, o) => sum + Number(o.quantity || 0), 0);
    if (totalOutput > Number(processing.inputQuantity)) throw new Error(`Total ${totalOutput}kg exceeds RAW ${processing.inputQuantity}kg`);
    const wastage = Number(processing.inputQuantity || 0) - totalOutput;
    const recoveryRate = processing.inputQuantity > 0 ? (totalOutput / processing.inputQuantity) * 100 : 0;

    const payload = {
      ...processing,
      totalOutputQuantity: totalOutput,
      wastage,
      recoveryRate,
      status: 'completed' as const,
      createdAt: serverTimestamp(),
      createdBy: this.auth.user()?.email || 'system',
    };

    const docRef = await addDoc(this.col(), payload);

    try {
      await this.inventoryService.addFromProcessing({
        id: docRef.id,
        outputs: processing.outputs,
        locationName: processing.locationName,
        wastage,
      } as any);
    } catch (e) { console.error('Inventory add failed:', e); }

    // ❌ REMOVED AUTO-SETTLEMENT - now settlement is manual via + Add button
    // await this.settlementService.addFromProcessing(...)

    await this.audit.log({
      action: 'CREATE',
      collection: 'mineralProcessing',
      recordId: docRef.id,
      description: `Processed ${processing.inputQuantity}kg RAW from ${processing.locationName} for ${processing.customerName} → ${processing.outputs.map(o => `${o.quantity}kg ${o.mineralName}`).join(', ')} | Wastage ${wastage}kg`,
    });

    return docRef.id;
  }

  async update(id: string, data: Partial<MineralProcessing>): Promise<void> {
  if (!this.auth.isOwner()) throw new Error('Only owner can edit processing');
  const ref = doc(this.firestore, 'mineralProcessing', id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Processing record not found');

  const old = snap.data() as MineralProcessing;

  const settlementQ = query(
    collection(this.firestore, 'customerSettlements'),
    where('processingId', '==', id)
  );
  const settlementSnap = await getDocs(settlementQ);
  if (!settlementSnap.empty) {
    const settlement: any = settlementSnap.docs[0].data();
    if (settlement.status !== 'pending') {
      throw new Error(
        `Cannot edit — settlement is already ${settlement.status} (Paid ₦${settlement.amountPaid}, Balance ₦${settlement.balance}). Void this record and create a new one.`
      );
    }
  }

  const payload: any = {};

  if (data.customerName !== undefined) {
    const v = data.customerName.trim();
    if (!v) throw new Error('Customer name cannot be empty');
    payload.customerName = v;
  }
  if (data.locationName !== undefined) {
    const v = data.locationName.trim();
    if (!v) throw new Error('Location cannot be empty');
    payload.locationName = v;
  }
  if (data.notes !== undefined) payload.notes = data.notes;
  if (data.customerId !== undefined) payload.customerId = data.customerId;
  if (data.locationId !== undefined) payload.locationId = data.locationId;
  if (data.date !== undefined) payload.date = data.date;

  const inputChanged = data.inputQuantity !== undefined;
  const outputsChanged = data.outputs !== undefined;
  const dateChanged = data.date !== undefined;

  if (inputChanged || outputsChanged || dateChanged) {
    const finalInput = data.inputQuantity ?? old.inputQuantity;
    const finalOutputs = data.outputs ?? old.outputs;
    const finalDate = data.date ?? old.date;

    if (finalInput <= 0) throw new Error('Input quantity must be > 0');
    if (!finalOutputs?.length) throw new Error('At least one output required');

    const totalOutput = finalOutputs.reduce((sum, o) => sum + Number(o.quantity || 0), 0);
    if (totalOutput <= 0) throw new Error('Total output must be > 0');

    const wastage = Number(finalInput) - totalOutput;
    const recoveryRate = (totalOutput / finalInput) * 100;

    if (wastage < 0) throw new Error(`Output (${totalOutput}kg) cannot be greater than input (${finalInput}kg)`);

    payload.inputQuantity = finalInput;
    payload.outputs = finalOutputs;
    payload.totalOutputQuantity = totalOutput;
    payload.wastage = wastage;
    payload.recoveryRate = recoveryRate;
    payload.date = finalDate;

    try {
      await this.inventoryService.removeByProcessingId(id);
      await this.inventoryService.addFromProcessing({
        id,
        outputs: finalOutputs,
        locationName: payload.locationName ?? old.locationName,
        wastage,
      } as any);
    } catch (e: any) {
      throw new Error(`Inventory update failed: ${e.message}`);
    }

    // ❌ REMOVED AUTO-SETTLEMENT RECREATE - settlement is manual
    // Settlement will remain as is, or you can manually re-settle if pending
  }

  if (Object.keys(payload).length === 0) return;

  payload.updatedAt = serverTimestamp();
  payload.updatedBy = this.auth.user()?.email || 'system';

  await updateDoc(ref, payload);

  await this.audit.log({
    action: 'UPDATE',
    collection: 'mineralProcessing',
    recordId: id,
    description: `Updated processing ${id} → ${payload.totalOutputQuantity ?? old.totalOutputQuantity}kg output`,
  });
}

  async getById(id: string): Promise<MineralProcessing | null> {
    const docRef = doc(this.firestore, 'mineralProcessing', id);
    const snap =await getDoc(docRef);

    if(!snap.exists()) return null;

    const item = snap.data() as Partial<MineralProcessing>;

    return {
      id: snap.id,
      intakeId: item.intakeId ?? '',
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? 'Unknown',
      locationId: item.locationId ?? '',
      locationName: item.locationName ?? '',
      inputQuantity: Number(item.inputQuantity ?? 0),
      inputUnit: item.inputUnit ?? 'kg',
      outputs: item.outputs ?? [],
      totalOutputQuantity: Number(item.totalOutputQuantity ?? 0),
      wastage: Number(item.wastage ?? 0),
      recoveryRate: Number(item.recoveryRate ?? 0),
      date: item.date ?? new Date().toISOString().split('T')[0],
      notes: item.notes ?? '',
      status: item.status ?? 'processing',
      createdAt: item.createdAt,
      createdBy: item.createdBy ?? 'system',
    };
  }
}


