import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, addDoc, doc, getDoc, updateDoc, deleteDoc, serverTimestamp, query, orderBy } from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { AuditLogService } from '../../core/services/audit-log.service';
import type { MaterialIntake } from './material-intake.model';
import {MineralOutput} from "../mineral-processing/mineral-processing.model";

@Injectable({ providedIn: 'root' })
export class MaterialIntakeService {
  private readonly firestore = inject(Firestore);
  private readonly audit = inject(AuditLogService);

  // FIX: col() method to avoid Firestore injection error
  private col() { return collection(this.firestore, 'materialIntakes'); }

  getAll(): Observable<MaterialIntake[]> {
    const q = query(this.col(), orderBy('createdAt', 'desc'));
    return (collectionData(q, { idField: 'id' }) as Observable<any[]>).pipe(
      map(items => items.map(item => ({
        id: item.id ?? '',
        customerId: item.customerId ?? '',
        customerName: item.customerName ?? item.supplierName ?? 'Unknown',
        locationId: item.locationId ?? '',
        locationName: item.locationName ?? item.location ?? '',
        quantity: Number(item.quantity ?? item.tonnage ?? 0),
        unit: item.unit ?? 'kg',
        date: item.date ?? item.intakeDate ?? new Date().toISOString().split('T')[0],
        notes: item.notes ?? '',
        status: item.status ?? 'pending',
        createdAt: item.createdAt,
      } as MaterialIntake)))
    );
  }

  getMaterialIntakes(): Observable<MaterialIntake[]> {
    return this.getAll();
  }

  async createMaterialIntake(data: Omit<MaterialIntake, 'id' | 'createdAt'>): Promise<string> {
    const ref = await addDoc(this.col(), { ...data, createdAt: serverTimestamp() });
    await this.audit.log({
      action: 'CREATE',
      collection: 'materialIntakes',
      recordId: ref.id,
      description: `RAW Intake ${data.quantity}kg from ${data.locationName} - Customer: ${data.customerName}`,
    });
    return ref.id;
  }

  async update(id: string, data: Partial<MaterialIntake>) {
    const docRef = doc(this.firestore, 'materialIntakes', id);
    const oldSnap = await getDoc(docRef);
    const oldData = oldSnap.exists() ? oldSnap.data() as any : null;

    await updateDoc(docRef, { ...data, updatedAt: serverTimestamp() });

    await this.audit.log({
      action: 'UPDATE',
      collection: 'materialIntakes',
      recordId: id,
      description: `Updated RAW intake ${oldData?.quantity}kg -> ${data.quantity ?? oldData?.quantity}kg | ${oldData?.locationName} -> ${data.locationName ?? oldData?.locationName}`,
      before: oldData,
      after: data,
    });
  }

  async updateMaterialIntake(id: string, data: Partial<MaterialIntake>) {
    return this.update(id, data);
  }

 async markAsCompleted(id: string) {
  const docRef = doc(this.firestore, 'materialIntakes', id);
  const snap = await getDoc(docRef);
  if (!snap.exists()) throw new Error('Intake not found');
  const intake = snap.data() as any;

  await updateDoc(docRef, { status: 'completed', updatedAt: serverTimestamp() });

  await this.audit.log({
    action: 'UPDATE',
    collection: 'materialIntakes',
    recordId: id,
    description: `Marked intake for ${intake.customerName || intake.customer || 'Customer'} from ${intake.locationName || intake.location || ''} (${intake.quantity || intake.totalWeight || intake.weight || 0}kg) as completed - moved to processing`,
  });
}

  async delete(id: string) {
    const docRef = doc(this.firestore, 'materialIntakes', id);
    const oldSnap = await getDoc(docRef);
    const oldData = oldSnap.exists() ? oldSnap.data() as any : null;

    await deleteDoc(docRef);

    await this.audit.log({
      action: 'DELETE',
      collection: 'materialIntakes',
      recordId: id,
      description: `Deleted RAW intake ${oldData?.quantity}kg from ${oldData?.locationName} - Customer ${oldData?.customerName}`,
      before: oldData,
    });
  }


  async getById(id: string): Promise<MaterialIntake | null> {
    const docRef = doc(this.firestore, 'materialIntakes', id);
    const snap = await getDoc(docRef);

    if (!snap.exists()) {
      return null;
    }

    const item = snap.data() as Partial<MaterialIntake>;

    return {
      id: snap.id,
      customerId: item.customerId ?? '',
      customerName: item.customerName ?? 'Unknown',
      locationId: item.locationId ?? '',
      locationName: item.locationName ??  '',
      quantity: Number(item.quantity ??  0),
      unit: item.unit ?? 'kg',
      date: item.date ??  new Date().toISOString().split('T')[0],
      notes: item.notes ?? '',
      status: item.status ?? 'pending',
      createdAt: item.createdAt,
    } as MaterialIntake;
  }
}

