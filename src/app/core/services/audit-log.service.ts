import { Injectable, inject } from '@angular/core';
import { Firestore, Timestamp, addDoc, collection, collectionData, doc, getDocs, orderBy, query, serverTimestamp, where, writeBatch } from '@angular/fire/firestore';
import { AuthService } from './auth.service';
import { Observable } from 'rxjs';

export interface AuditLog {
  id?: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE' | 'DEDUCT' | 'LOGIN' | 'PAYMENT';
  collection: string;
  recordId: string;
  description: string;
  before?: any;
  after?: any;
  userEmail: string;
  userId?: string;
  createdAt: any;
}

@Injectable({ providedIn: 'root' })
export class AuditLogService {
  private readonly firestore = inject(Firestore);
  private readonly authService = inject(AuthService);
  private readonly col = collection(this.firestore, 'auditLogs');

  getAll(): Observable<AuditLog[]> {
    const q = query(this.col, orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<AuditLog[]>;
  }

  async log(data: Omit<AuditLog, 'id' | 'userEmail' | 'userId' | 'createdAt'>): Promise<void> {
    const user = this.authService.user();
    
    await addDoc(this.col, {
      ...data,
      userEmail: user?.email || 'system@josbreed.local',
      userId: user?.uid || 'system',
      createdAt: serverTimestamp(),
    });
  }

  async deleteAll(): Promise<void> {
  const col = collection(this.firestore, 'auditLogs');
  const snap = await getDocs(col);
  if (snap.empty) return;
  
  let batch = writeBatch(this.firestore);
  let count = 0;
  for (const docSnap of snap.docs) {
    batch.delete(docSnap.ref);
    count++;
    if (count >= 400) {
      await batch.commit();
      batch = writeBatch(this.firestore);
      count = 0;
    }
  }
  if (count > 0) await batch.commit();
}

async deleteOlderThan(days: number): Promise<void> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const q = query(collection(this.firestore, 'auditLogs'), where('createdAt', '<', Timestamp.fromDate(cutoff)));
  const snap = await getDocs(q);
  if (snap.empty) return;
  let batch = writeBatch(this.firestore);
  let count = 0;
  for (const d of snap.docs) {
    batch.delete(d.ref);
    count++;
    if (count >= 400) {
      await batch.commit();
      batch = writeBatch(this.firestore);
      count = 0;
    }
  }
  if (count > 0) await batch.commit();
}
}