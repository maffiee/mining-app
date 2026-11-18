import { Injectable, inject } from '@angular/core';
import { Firestore, collection, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, setDoc } from '@angular/fire/firestore';

export interface SaleDetail {
  id: string; buyerName: string; buyerLocation: string; mineralType: string; quantity: number;
  totalAmount: number; saleDate: string; saleTime: string; staffEmail?: string; createdAt: Date;
}
export interface ExpenseDetail {
  id: string; description: string; amount: number; category: string; createdAt: Date; staffEmail: string;
}
export interface DayReport {
  date: string; intakeKg: number; processedKg: number; salesKg: number; salesNaira: number;
  expenseNaira: number; revenueNaira?: number; profit: number; lossFlag: boolean;
  salesDetails: SaleDetail[]; expenseDetails: ExpenseDetail[]; stockLeft?: number;
}

@Injectable({ providedIn: 'root' })
export class DailyReportService {
  private readonly firestore = inject(Firestore);

  private toDate(d: any): Date {
    if (!d) return new Date(0);
    if (d.toDate) return d.toDate();
    if (d.seconds) return new Date(d.seconds * 1000);
    if (d instanceof Date) return d;
    return new Date(d);
  }
  private getDateKey(docDate: any): string | null {
    if (!docDate) return null;
    try { const dt = this.toDate(docDate); if (isNaN(dt.getTime())) return null; return dt.toISOString().split('T')[0]; } catch { return null; }
  }

  private async getBulkData() {
    const [intakeSnap, procSnap, salesSnap, revSnap, expSnap, inventorySnap] = await Promise.all([
      getDocs(collection(this.firestore, 'materialIntakes')),
      getDocs(collection(this.firestore, 'mineralProcessing')),
      getDocs(collection(this.firestore, 'mineralSales')),
      getDocs(collection(this.firestore, 'companyRevenues')),
      getDocs(collection(this.firestore, 'companyExpenses')),
      getDocs(collection(this.firestore, 'mineralInventory')),
    ]);

    const groupByDay = (snap: any, primaryFields: string[]) => {
      const map = new Map<string, any[]>();
      snap.forEach((docSnap: any) => {
        const data = docSnap.data();
        let rawDate = null;
        for (const f of primaryFields) { if (data[f]) { rawDate = data[f]; break; } }
        if (!rawDate) rawDate = data.createdAt;
        const key = this.getDateKey(rawDate);
        if (!key) return;
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push({ _id: docSnap.id, ...data });
      });
      return map;
    };

    let stockLeft = 0;
    inventorySnap.forEach((docSnap: any) => { stockLeft += Number(docSnap.data().totalQuantity || 0); });

    return {
      intakeByDay: groupByDay(intakeSnap, ['intakeDate', 'date']),
      procByDay: groupByDay(procSnap, ['date', 'processingDate']),
      salesByDay: groupByDay(salesSnap, ['saleDate', 'date']),
      revByDay: groupByDay(revSnap, ['revenueDate', 'date']),
      expByDay: groupByDay(expSnap, ['expenseDate', 'date', 'createdAt']),
      stockLeft,
    };
  }

  private buildDayReport(dateStr: string, bulk: any): DayReport {
    const intakeDocs = bulk.intakeByDay.get(dateStr) || [];
    const procDocs = bulk.procByDay.get(dateStr) || [];
    const salesDocs = bulk.salesByDay.get(dateStr) || [];
    const revDocs = bulk.revByDay.get(dateStr) || [];
    const expDocs = bulk.expByDay.get(dateStr) || [];

    let intakeKg = 0, processedKg = 0, salesKg = 0, salesNaira = 0, expenseNaira = 0, revenueNaira = 0;
    const salesDetails: SaleDetail[] = [];
    const expenseDetails: ExpenseDetail[] = [];

    intakeDocs.forEach((d: any) => intakeKg += Number(d.quantity || d.totalWeight || 0));
    procDocs.forEach((d: any) => {
      if (Array.isArray(d.outputs)) processedKg += d.outputs.reduce((s: number, o: any) => s + Number(o.quantity || 0), 0);
      else processedKg += Number(d.totalOutputQuantity || d.totalQuantity || 0);
    });
    salesDocs.forEach((d: any) => {
      salesKg += Number(d.quantity || 0);
      salesNaira += Number(d.totalAmount || 0);
      const created = this.toDate(d.createdAt || d.saleDate);
      salesDetails.push({
        id: d._id, buyerName: d.buyerName || 'Unknown', buyerLocation: d.buyerLocation || '',
        mineralType: d.mineralType || d.mineralName || 'Mineral', quantity: Number(d.quantity || 0),
        totalAmount: Number(d.totalAmount || 0), saleDate: d.saleDate,
        saleTime: created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        staffEmail: d.createdBy || 'System', createdAt: created
      });
    });
    revDocs.forEach((d: any) => revenueNaira += Number(d.totalAmount || d.amount || 0));
    expDocs.forEach((d: any) => {
      expenseNaira += Number(d.amount || 0);
      expenseDetails.push({
        id: d._id, description: d.description || d.title || d.category || 'Company expense',
        amount: Number(d.amount || 0), category: d.category || 'General',
        createdAt: this.toDate(d.createdAt || d.expenseDate), staffEmail: d.createdBy || 'System'
      });
    });

    salesDetails.sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime());
    expenseDetails.sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime());
    const effectiveRevenue = revenueNaira > 0 ? revenueNaira : salesNaira;

    return {
      date: dateStr, intakeKg, processedKg, salesKg, salesNaira, expenseNaira,
      revenueNaira: effectiveRevenue, stockLeft: bulk.stockLeft,
      profit: effectiveRevenue - expenseNaira,
      lossFlag: intakeKg > 0 && (intakeKg - processedKg) / intakeKg > 0.05,
      salesDetails, expenseDetails
    };
  }

  async getReportForDate(dateStr: string): Promise<DayReport> {
    const bulk = await this.getBulkData();
    return this.buildDayReport(dateStr, bulk);
  }
  async getTodayReport() { return this.getReportForDate(new Date().toISOString().split('T')[0]); }
  async getHistory(days = 30): Promise<DayReport[]> {
    const bulk = await this.getBulkData();
    const reports: DayReport[] = [];
    const today = new Date();
    for (let i = 0; i < days; i++) {
      const d = new Date(today); d.setDate(today.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const report = this.buildDayReport(dateStr, bulk);
      if (report.intakeKg === 0 && report.processedKg === 0 && report.salesKg === 0 && report.expenseNaira === 0 && report.salesDetails.length === 0 && report.expenseDetails.length === 0) continue;
      reports.push(report);
    }
    return reports;
  }
  async getSavedReports(limitDays = 90): Promise<DayReport[]> {
    const col = collection(this.firestore, 'dailyReports');
    const q = query(col, orderBy('date', 'desc'), limit(limitDays));
    const snap = await getDocs(q);
    const reports: DayReport[] = [];
    snap.forEach(d => reports.push(d.data() as DayReport));
    return reports;
  }
}