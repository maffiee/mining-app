import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular/standalone';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { CustomerService } from '../customer.service';
import { DatabaseService } from 'src/app/core/services/database.service';
import { ToastService } from 'src/app/core/services/toast';

import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import ExcelJS from 'exceljs';

@Component({
  selector: 'app-customer-details',
  templateUrl: './customer-details.page.html',
  styleUrls: ['./customer-details.page.scss'],
  standalone: true,
  imports: [IonContent, IonHeader, IonTitle, IonToolbar, CommonModule, FormsModule, RouterModule, DecimalPipe]
})
export class CustomerDetailsPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly customerService = inject(CustomerService);
  private readonly db = inject(DatabaseService);
  private readonly toast = inject(ToastService);

  readonly customer = signal<any | null>(null);
  readonly intakes = signal<any[]>([]);
  readonly processings = signal<any[]>([]);
  readonly settlements = signal<any[]>([]);
  readonly payments = signal<any[]>([]);
  readonly loading = signal(true);

  readonly totalIntakeKg = computed(() => this.intakes().reduce((s: number, r: any) => s + Number(r.quantity || 0), 0));
  readonly totalOutputKg = computed(() => this.processings().reduce((s: number, r: any) => s + Number(r.totalOutputQuantity || 0), 0));
  readonly totalSettlement = computed(() => this.settlements().reduce((s: number, r: any) => s + Number(r.total || r.amount || r.totalAmount || 0), 0));
  readonly totalPaid = computed(() => this.payments().reduce((s: number, r: any) => s + Number(r.amountPaid || r.amount || r.paidAmount || r.paid || 0), 0));
  readonly balance = computed(() => this.totalSettlement() - this.totalPaid());

  selectedHistoryTab = signal<'intake' | 'processing' | 'settlement' | 'payments'>('intake');

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) { this.router.navigateByUrl('/app/customers'); return; }
    await this.load(id);
  }

  async load(id: string) {
    this.loading.set(true);
    try {
      await this.db.waitReady();
      const c = await this.customerService.getById(id);
      if (!c) { await this.toast.error('Customer not found'); this.router.navigateByUrl('/app/customers'); return; }
      this.customer.set(c);

      this.intakes.set(await this.tryQuery(`SELECT * FROM material_intakes WHERE customerId = ? ORDER BY createdAt DESC`, [id]));
      if (!this.intakes().length) this.intakes.set(await this.tryQuery(`SELECT * FROM material_intakes WHERE customerName = ? ORDER BY createdAt DESC`, [c.name]));

      this.processings.set(await this.tryQuery(`SELECT * FROM mineral_processing WHERE customerId = ? ORDER BY createdAt DESC`, [id]));
      if (!this.processings().length) this.processings.set(await this.tryQuery(`SELECT * FROM mineral_processing WHERE customerName = ? ORDER BY createdAt DESC`, [c.name]));

      let rawSettlements = await this.tryQuery(`SELECT * FROM customer_settlements WHERE customerId = ? ORDER BY createdAt DESC`, [id]);
      if (!rawSettlements.length) rawSettlements = await this.tryQuery(`SELECT * FROM customer_settlements WHERE customerName = ? ORDER BY createdAt DESC`, [c.name]);

      // FIXED: Settlement mineral is in items (mineralName), source is already in settlement row, fallback to Processing if empty
      const enriched: any[] = [];
      for (const s of rawSettlements) {
        let mineral = this.settlementMineral(s);
        let source = s.sourceLocation || s.sourceLocationName || '';
        let shed = s.locationName || s.location || '';
        if (mineral === '—' || !source) {
          const pid = s.processingId || s.processing_id || '';
          if (pid) {
            const pr: any[] = await this.tryQuery(`SELECT * FROM mineral_processing WHERE id = ?`, [pid]);
            if (pr.length) {
              const p = pr[0];
              if (!source) source = p.sourceLocation || p.sourceLocationName || '';
              if (!shed) shed = p.locationName || '';
              if (mineral === '—') {
                const outs = this.parseOutputs(p);
                if (outs.length) mineral = outs.map((o: any) => o.mineral || o.mineralType || o.type || o.name).filter(Boolean).join(', ');
              }
            }
          }
        }
        enriched.push({ ...s, mineral, sourceLocation: source, sourceLocationName: source, locationName: shed });
      }
      this.settlements.set(enriched);

      this.payments.set(await this.tryQuery(`SELECT * FROM customer_payments WHERE customerId = ? ORDER BY createdAt DESC`, [id]));
      if (!this.payments().length) this.payments.set(await this.tryQuery(`SELECT * FROM customer_payments WHERE customerName = ? ORDER BY createdAt DESC`, [c.name]));
    } finally { this.loading.set(false); }
  }

  private async tryQuery(sql: string, params: any[]): Promise<any[]> {
    try { return await this.db.query(sql, params) as any[]; } catch { return []; }
  }

  parseOutputs(r: any): any[] {
    try { return typeof r.outputs === 'string' ? JSON.parse(r.outputs) : (r.outputs || []); } catch { return []; }
  }

  parseItems(r: any): any[] {
    try { return typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || []); } catch { return []; }
  }

  goBack() { this.router.navigateByUrl('/app/customers'); }

  callCustomer() {
    const phone = this.customer()?.phone;
    if (phone) window.open(`tel:${phone}`, '_self');
  }

  whatsappCustomer() {
    const phone = this.customer()?.whatsapp || this.customer()?.phone;
    if (!phone) return;
    const clean = String(phone).replace(/\D/g, '');
    const intl = clean.startsWith('0') ? '234' + clean.slice(1) : clean;
    window.open(`https://wa.me/${intl}?text=${encodeURIComponent('Hello ' + this.customer()?.name)}`, '_blank');
  }

  formatDate(d: any): string {
    if (!d) return '';
    try { return new Date(d).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return String(d); }
  }

  formatDateTime(d: any): string {
    if (!d) return '';
    try {
      const date = new Date(d);
      const day = date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
      const time = date.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit', hour12: true });
      return `${day} • ${time}`;
    } catch { return String(d); }
  }

  statusClass(status: any): string {
    const s = String(status || '').toLowerCase().replace(/_/g, '-').trim();
    if (['completed', 'paid', 'active', 'done'].includes(s)) return 'bg-[#DCFCE7] text-[#166534]';
    if (['partial', 'partially-paid', 'partially paid', 'processing', 'in progress', 'in-progress'].includes(s)) return 'bg-[#FFEDD5] text-[#9A3412]';
    if (['pending', 'awaiting', 'unpaid'].includes(s)) return 'bg-[#FEF9C3] text-[#854D0E]';
    if (['processed', 'settled'].includes(s)) return 'bg-[#DBEAFE] text-[#1E40AF]';
    if (['blocked', 'inactive', 'failed', 'cancelled', 'void'].includes(s)) return 'bg-[#FEE2E2] text-[#991B1B]';
    return 'bg-[#F2F0EC] text-[#6E6E73]';
  }

  // FIXED: Settlement mineral is in items -> mineralName, NOT outputs
  settlementMineral(r: any): string {
    if (r.mineral || r.mineralType || r.mineralName) return r.mineral || r.mineralType || r.mineralName;
    const items = this.parseItems(r);
    if (items.length) {
      const names = items.map((o: any) => o.mineralName || o.mineral || o.mineralType || o.type || o.name).filter(Boolean);
      if (names.length) return names.join(', ');
    }
    // Last fallback - old code checked outputs, keep it just in case
    const outs = this.parseOutputs(r);
    if (outs.length) {
      const names = outs.map((o: any) => o.mineral || o.mineralType || o.type || o.name).filter(Boolean);
      if (names.length) return names.join(', ');
    }
    return '—';
  }

  processingMineralsText(r: any): string {
    const list = this.parseOutputs(r);
    if (!list.length) return '—';
    return list.map((o: any) => `${o.mineral || o.mineralType || o.type || 'Mineral'}: ${o.quantity || 0} kg @ ${o.grade || o.purity || ''}`).join(', ');
  }


  // ===== STATEMENT EXPORTS =====
  private statementRows() {
    const c: any = this.customer();
    return {
      header: [
        ['JOS BREED MINING LTD'],
        ['Customer Statement'],
        [`Customer: ${c?.name || ''}`],
        [`Phone: ${c?.phone || '—'}  •  Location: ${c?.location || c?.address || '—'}`],
        [`Period: All records  •  Generated: ${new Date().toLocaleString('en-NG')}`],
      ],
      totals: [
        ['Total Intake', `${this.totalIntakeKg().toFixed(1)} kg`],
        ['Total Output', `${this.totalOutputKg().toFixed(1)} kg`],
        ['Total Settlement', `₦${this.totalSettlement().toLocaleString()}`],
        ['Total Paid', `₦${this.totalPaid().toLocaleString()}`],
        ['Balance', `₦${this.balance().toLocaleString()}`],
      ]
    };
  }

  async downloadStatementPDF() {
    const c: any = this.customer();
    const doc = new jsPDF();
    const N = 'NGN '; // Use NGN, not ₦ - jsPDF font has no Naira sign
    let y = 10;

    doc.setFontSize(16);
    doc.setTextColor(176, 88, 58);
    doc.text('JOS BREED MINING LTD', 14, y); y += 7;
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11);
    doc.text('Customer Statement', 14, y); y += 6;
    doc.setFontSize(9);
    doc.text(`Customer: ${c?.name || ''}  |  Phone: ${c?.phone || '-'}`, 14, y); y += 5;
    doc.text(`Location: ${c?.location || c?.address || '-'}  |  Status: ${c?.status || 'active'}`, 14, y); y += 5;
    doc.text(`Generated: ${new Date().toLocaleString('en-NG')}`, 14, y); y += 8;

    const headStyle = { fillColor: [176, 88, 58] as any, fontSize: 8, cellPadding: 2 };
    const bodyStyle = { fontSize: 8, cellPadding: 2 };

    autoTable(doc, {
      startY: y,
      head: [['Summary', 'Value']],
      body: [
        ['Total Intake', `${this.totalIntakeKg().toFixed(1)} kg`],
        ['Total Output', `${this.totalOutputKg().toFixed(1)} kg`],
        ['Total Settlement', `${N}${this.totalSettlement().toLocaleString()}`],
        ['Total Paid', `${N}${this.totalPaid().toLocaleString()}`],
        ['Balance', `${N}${this.balance().toLocaleString()}`],
      ],
      theme: 'grid', headStyles: headStyle, bodyStyles: bodyStyle,
      columnStyles: { 0: { cellWidth: 90 }, 1: { cellWidth: 90 } },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    autoTable(doc, {
      startY: y,
      head: [['INTAKE - Date / Time', 'Shed', 'Source', 'Qty', 'Status']],
      body: this.intakes().map((r: any) => [this.formatDateTime(r.createdAt), r.locationName || r.location || '-', r.sourceLocation || r.sourceLocationName || '-', `${r.quantity || 0} kg`, r.status || 'pending']),
      theme: 'grid', headStyles: headStyle, bodyStyles: bodyStyle,
      columnStyles: { 0: { cellWidth: 52 }, 1: { cellWidth: 32 }, 2: { cellWidth: 32 }, 3: { cellWidth: 28 }, 4: { cellWidth: 36 } },
    });
    y = (doc as any).lastAutoTable.finalY + 6;

    autoTable(doc, {
      startY: y,
      head: [['PROCESSING - Date / Time', 'Shed', 'Source', 'Mineral', 'In -> Out', 'Recovery']],
      body: this.processings().map((r: any) => [this.formatDateTime(r.createdAt), r.locationName || '-', r.sourceLocation || r.sourceLocationName || '-', this.processingMineralsText(r), `${r.inputQuantity || 0} -> ${r.totalOutputQuantity || 0} kg`, `${Number(r.recoveryRate || 0).toFixed(0)}% (Waste ${r.wastage || 0} kg)`]),
      theme: 'grid', headStyles: headStyle, bodyStyles: bodyStyle,
      columnStyles: { 0: { cellWidth: 42 }, 1: { cellWidth: 22 }, 2: { cellWidth: 22 }, 3: { cellWidth: 48 }, 4: { cellWidth: 24 }, 5: { cellWidth: 22 } },
      styles: { overflow: 'linebreak' },
    });
    y = (doc as any).lastAutoTable.finalY + 6;

    autoTable(doc, {
      startY: y,
      head: [['SETTLEMENT - Date / Time', 'Shed', 'Source', 'Mineral', 'Qty', 'Total', 'Status']],
      body: this.settlements().map((r: any) => [this.formatDateTime(r.createdAt), r.locationName || r.location || '-', r.sourceLocation || r.sourceLocationName || '-', this.settlementMineral(r), `${r.totalQuantity || r.quantity || 0} kg`, `${N}${Number(r.total || r.amount || r.totalAmount || 0).toLocaleString()}`, r.status || 'pending']),
      theme: 'grid', headStyles: headStyle, bodyStyles: bodyStyle,
      columnStyles: { 0: { cellWidth: 42 }, 1: { cellWidth: 22 }, 2: { cellWidth: 22 }, 3: { cellWidth: 30 }, 4: { cellWidth: 18 }, 5: { cellWidth: 26 }, 6: { cellWidth: 20 } },
      styles: { overflow: 'linebreak' },
    });
    y = (doc as any).lastAutoTable.finalY + 6;

    autoTable(doc, {
      startY: y,
      head: [['PAYMENT - Date / Time', 'Method', 'Shed', 'Amount', 'Status']],
      body: this.payments().map((r: any) => [this.formatDateTime(r.createdAt), r.method || r.paymentMethod || 'Cash', r.locationName || r.location || '-', `${N}${Number(r.amountPaid || r.amount || 0).toLocaleString()}`, r.status || 'paid']),
      theme: 'grid', headStyles: headStyle, bodyStyles: bodyStyle,
      columnStyles: { 0: { cellWidth: 52 }, 1: { cellWidth: 32 }, 2: { cellWidth: 32 }, 3: { cellWidth: 32 }, 4: { cellWidth: 32 } },
    });

    doc.save(`Statement-${c?.name || 'Customer'}-${new Date().toISOString().split('T')[0]}.pdf`);
  }

  async downloadStatementExcel() {
    const c: any = this.customer();
    const wb = new ExcelJS.Workbook();
    wb.creator = 'JOS BREED MINING LTD';
    wb.created = new Date();

    const COPPER = 'B0583A';
    const COPPER_LIGHT = 'FDF2EC';
    const GREY_BG = 'F2F0EC';
    const GREEN = 'DCFCE7';
    const ORANGE = 'FFEDD5';
    const YELLOW = 'FEF9C3';

    const headerStyle = {
      font: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } },
      fill: { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FF' + COPPER } },
      alignment: { vertical: 'middle' as const, horizontal: 'left' as const, wrapText: true },
      border: { top: { style: 'thin' as const }, bottom: { style: 'thin' as const }, left: { style: 'thin' as const }, right: { style: 'thin' as const } },
    };
    const cellStyle = {
      font: { size: 10 },
      alignment: { vertical: 'middle' as const, wrapText: true },
      border: { top: { style: 'thin' as const, color: { argb: 'FFE5E5E7' } }, bottom: { style: 'thin' as const, color: { argb: 'FFE5E5E7' } }, left: { style: 'thin' as const, color: { argb: 'FFE5E5E7' } }, right: { style: 'thin' as const, color: { argb: 'FFE5E5E7' } } },
    };
    const moneyFmt = '#,##0';
    const kgFmt = '#,##0.0';

    const statusFill = (status: string) => {
      const s = String(status || '').toLowerCase();
      if (['completed', 'paid', 'active'].includes(s)) return GREEN;
      if (['partial', 'partially-paid', 'processing'].includes(s)) return ORANGE;
      if (['pending', 'unpaid'].includes(s)) return YELLOW;
      return GREY_BG;
    };

    const addTitleBlock = (ws: ExcelJS.Worksheet, totalCols: number, sheetTitle: string) => {
      ws.mergeCells(1, 1, 1, totalCols);
      const t = ws.getCell(1, 1);
      t.value = 'JOS BREED MINING LTD';
      t.font = { bold: true, size: 14, color: { argb: 'FF' + COPPER } };
      t.alignment = { vertical: 'middle', wrapText: true };
      ws.mergeCells(2, 1, 2, totalCols);
      const st = ws.getCell(2, 1);
      st.value = `${sheetTitle}  •  ${c?.name || ''}  •  Phone: ${c?.phone || '-'}  •  Location: ${c?.location || c?.address || '-'}`;
      st.font = { size: 10, color: { argb: 'FF6E6E73' } };
      st.alignment = { vertical: 'middle', wrapText: true };
      ws.mergeCells(3, 1, 3, totalCols);
      const gen = ws.getCell(3, 1);
      gen.value = `Generated: ${new Date().toLocaleString('en-NG')}  •  Status: ${c?.status || 'active'}`;
      gen.font = { size: 10, color: { argb: 'FF6E6E73' } };
      gen.alignment = { vertical: 'middle', wrapText: true };
      ws.getRow(1).height = 22; ws.getRow(2).height = 30; ws.getRow(3).height = 16;
    };

    const styleHeaderRow = (ws: ExcelJS.Worksheet, rowNum: number, cols: number) => {
      const row = ws.getRow(rowNum);
      row.height = 22;
      for (let col = 1; col <= cols; col++) {
        const cell = row.getCell(col);
        cell.font = headerStyle.font; cell.fill = headerStyle.fill; cell.alignment = headerStyle.alignment; cell.border = headerStyle.border;
      }
    };

    const styleDataRows = (ws: ExcelJS.Worksheet, startRow: number, endRow: number, cols: number) => {
      for (let r = startRow; r <= endRow; r++) {
        const row = ws.getRow(r);
        row.height = 18;
        const isAlt = (r - startRow) % 2 === 1;
        for (let col = 1; col <= cols; col++) {
          const cell = row.getCell(col);
          cell.font = cellStyle.font; cell.alignment = cellStyle.alignment; cell.border = cellStyle.border;
          if (isAlt) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + GREY_BG } };
        }
      }
    };

    // ===== 1. SUMMARY =====
    {
      const ws = wb.addWorksheet('Summary');
      ws.columns = [{ width: 32 }, { width: 36 }];
      addTitleBlock(ws, 2, 'Customer Statement - Summary');
      ws.addRow([]);
      const h = ws.addRow(['Summary', 'Value']);
      styleHeaderRow(ws, h.number, 2);
      const rows: any[][] = [
        ['Total Intake', `${this.totalIntakeKg().toFixed(1)} kg`],
        ['Total Output', `${this.totalOutputKg().toFixed(1)} kg`],
        ['Total Settlement (₦)', this.totalSettlement()],
        ['Total Paid (₦)', this.totalPaid()],
        ['Balance (₦)', this.balance()],
      ];
      rows.forEach(r => ws.addRow(r));
      styleDataRows(ws, h.number + 1, h.number + rows.length, 2);
      for (let r = h.number + 3; r <= h.number + 5; r++) {
        const cell = ws.getCell(r, 2);
        cell.numFmt = moneyFmt; cell.font = { size: 10, bold: true };
      }
      const balRow = ws.getRow(h.number + 5);
      balRow.getCell(1).font = { size: 11, bold: true };
      balRow.getCell(2).font = { size: 11, bold: true, color: { argb: this.balance() > 0 ? 'FF991B1B' : 'FF166534' } };
      balRow.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: this.balance() > 0 ? 'FFFEE2E2' : 'FFDCFCE7' } };
      ws.views = [{ state: 'frozen', ySplit: h.number }];
      ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: 2 } };
      ws.pageSetup = { orientation: 'portrait', fitToWidth: 1, fitToHeight: 1, paperSize: 9 };
    }

    // ===== 2. FULL STATEMENT - Exactly like PDF, 7 columns for all tables =====
    // Cols: A Date/Time (24) | B Shed (16) | C Source (16) | D Mineral / Method (32) | E Qty / In->Out (18) | F Total / Recovery / Amount (20) | G Status / Balance (18)
    {
      const ws = wb.addWorksheet('Full Statement');
      ws.columns = [
        { width: 24 },
        { width: 16 },
        { width: 16 },
        { width: 32 },
        { width: 18 },
        { width: 20 },
        { width: 18 },
      ];
      addTitleBlock(ws, 7, 'Full Statement - All Records');
      ws.addRow([]);
      let r = ws.rowCount + 1;

      const addSectionTitle = (title: string) => {
        ws.mergeCells(r, 1, r, 7);
        const cell = ws.getCell(r, 1);
        cell.value = title;
        cell.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        ws.getRow(r).height = 24;
        r++;
      };

      const addHeader = (headers: string[]) => {
        const row = ws.getRow(r);
        headers.forEach((h, i) => {
          const cell = row.getCell(i + 1);
          cell.value = h;
          cell.font = headerStyle.font; cell.fill = headerStyle.fill; cell.alignment = headerStyle.alignment; cell.border = headerStyle.border;
        });
        row.height = 22;
        r++;
      };

      const addDataRow = (values: any[], statusCol: number, moneyCols: number[] = [], kgCols: number[] = []) => {
        const row = ws.getRow(r);
        row.height = 20;
        const isAlt = r % 2 === 0;
        values.forEach((v, i) => {
          const cell = row.getCell(i + 1);
          cell.value = v;
          cell.font = cellStyle.font; cell.alignment = cellStyle.alignment; cell.border = cellStyle.border;
          if (isAlt) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + GREY_BG } };
        });
        moneyCols.forEach(col => { row.getCell(col).numFmt = moneyFmt; });
        kgCols.forEach(col => { row.getCell(col).numFmt = kgFmt; });
        const scell = row.getCell(statusCol);
        scell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(String(scell.value || '')) } };
        scell.font = { size: 10, bold: true };
        r++;
      };

      const addTotalRow = (label: string, col: number, value: number, isMoney = false) => {
        const row = ws.getRow(r);
        row.height = 20;
        row.getCell(1).value = label;
        row.getCell(1).font = { bold: true, size: 11 };
        const cell = row.getCell(col);
        cell.value = value;
        cell.font = { bold: true, size: 11 };
        cell.numFmt = isMoney ? moneyFmt : kgFmt;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } };
        cell.border = cellStyle.border;
        r++;
      };
      const addSpacer = () => { ws.addRow([]); r++; };

      // --- INTAKE - Same as PDF: Date | Shed | Source | Qty | Status ---
      // Mapped to 7 cols: Date | Shed | Source | (empty) | Qty | (empty) | Status
      // Instead, use: Date | Shed | Source | Qty merged? No - use clean 7-col version:
      addSectionTitle('INTAKE');
      addHeader(['Date / Time', 'Shed', 'Source', 'Qty (kg)', 'Status', '', '']);
      // Actually fill Intake rows with 7-col mapping: A Date, B Shed, C Source, D Qty, E Status (merged F-G)
      this.intakes().forEach((it: any) => {
        const row = ws.getRow(r);
        row.height = 20;
        const isAlt = r % 2 === 0;
        const vals = [this.formatDateTime(it.createdAt), it.locationName || it.location || '-', it.sourceLocation || it.sourceLocationName || '-', Number(it.quantity || 0), it.status || 'pending'];
        // A-D
        vals.slice(0, 4).forEach((v, i) => {
          const cell = row.getCell(i + 1);
          cell.value = v; cell.font = cellStyle.font; cell.alignment = cellStyle.alignment; cell.border = cellStyle.border;
          if (isAlt) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + GREY_BG } };
        });
        row.getCell(4).numFmt = kgFmt;
        // E-G merged Status
        ws.mergeCells(r, 5, r, 7);
        const sc = row.getCell(5);
        sc.value = it.status || 'pending';
        sc.font = { size: 10, bold: true }; sc.alignment = cellStyle.alignment; sc.border = cellStyle.border;
        sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(it.status || 'pending') } };
        // Fill merged area borders
        row.getCell(6).border = cellStyle.border; row.getCell(7).border = cellStyle.border;
        r++;
      });
      // Total - Qty in D
      {
        const row = ws.getRow(r); row.height = 20;
        row.getCell(1).value = 'TOTAL INTAKE'; row.getCell(1).font = { bold: true, size: 11 };
        row.getCell(4).value = this.totalIntakeKg(); row.getCell(4).font = { bold: true, size: 11 }; row.getCell(4).numFmt = kgFmt;
        row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } }; row.getCell(4).border = cellStyle.border;
        r++;
      }
      addSpacer();

      // --- PROCESSING - Same as PDF: Date | Shed | Source | Mineral | In -> Out | Recovery ---
      addSectionTitle('PROCESSING');
      addHeader(['Date / Time', 'Shed', 'Source', 'Mineral', 'In -> Out', 'Recovery', 'Status']);
      this.processings().forEach((pr: any) => {
        addDataRow([
          this.formatDateTime(pr.createdAt),
          pr.locationName || '-',
          pr.sourceLocation || pr.sourceLocationName || '-',
          this.processingMineralsText(pr),
          `${Number(pr.inputQuantity || 0).toFixed(1)} -> ${Number(pr.totalOutputQuantity || 0).toFixed(1)} kg`,
          `${Number(pr.recoveryRate || 0).toFixed(0)}% (Waste ${pr.wastage || 0} kg)`,
          pr.status || 'completed'
        ], 7, [], []);
      });
      addTotalRow('TOTAL OUTPUT', 5, this.totalOutputKg());
      // Fix total row: total output should be in E (In->Out col) as kg number, keep as is
      addSpacer();

      // --- SETTLEMENT - Same as PDF: Date | Shed | Source | Mineral | Qty | Total | Status ---
      addSectionTitle('SETTLEMENT');
      addHeader(['Date / Time', 'Shed', 'Source', 'Mineral', 'Qty (kg)', 'Total (₦)', 'Status']);
      this.settlements().forEach((st: any) => {
        addDataRow([
          this.formatDateTime(st.createdAt),
          st.locationName || st.location || '-',
          st.sourceLocation || st.sourceLocationName || '-',
          this.settlementMineral(st),
          Number(st.totalQuantity || st.quantity || 0),
          Number(st.total || st.amount || st.totalAmount || 0),
          st.status || 'pending'
        ], 7, [6], [5]);
      });
      addTotalRow('TOTAL SETTLEMENT', 6, this.totalSettlement(), true);
      addSpacer();

      // --- PAYMENT - Same as PDF: Date | Method | Shed | Amount | Status ---
      addSectionTitle('PAYMENT');
      addHeader(['Date / Time', 'Method', 'Shed', 'Amount (₦)', 'Status', '', '']);
      this.payments().forEach((pay: any) => {
        const row = ws.getRow(r); row.height = 20;
        const isAlt = r % 2 === 0;
        const vals = [this.formatDateTime(pay.createdAt), pay.method || pay.paymentMethod || 'Cash', pay.locationName || pay.location || '-', Number(pay.amountPaid || pay.amount || 0)];
        vals.forEach((v, i) => {
          const cell = row.getCell(i + 1);
          cell.value = v; cell.font = cellStyle.font; cell.alignment = cellStyle.alignment; cell.border = cellStyle.border;
          if (isAlt) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + GREY_BG } };
        });
        row.getCell(4).numFmt = moneyFmt;
        ws.mergeCells(r, 5, r, 7);
        const sc = row.getCell(5);
        sc.value = pay.status || 'paid'; sc.font = { size: 10, bold: true }; sc.alignment = cellStyle.alignment; sc.border = cellStyle.border;
        sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(pay.status || 'paid') } };
        row.getCell(6).border = cellStyle.border; row.getCell(7).border = cellStyle.border;
        r++;
      });
      {
        const row = ws.getRow(r); row.height = 20;
        row.getCell(1).value = 'TOTAL PAID'; row.getCell(1).font = { bold: true, size: 11 };
        row.getCell(4).value = this.totalPaid(); row.getCell(4).font = { bold: true, size: 11 }; row.getCell(4).numFmt = moneyFmt;
        row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } }; row.getCell(4).border = cellStyle.border;
        r++;
      }
      addSpacer();

      // --- FINAL BALANCE ---
      ws.mergeCells(r, 1, r, 7);
      const balCell = ws.getCell(r, 1);
      balCell.value = `BALANCE:  ₦${this.balance().toLocaleString()}  •  Settlement: ₦${this.totalSettlement().toLocaleString()}  -  Paid: ₦${this.totalPaid().toLocaleString()}`;
      balCell.font = { bold: true, size: 12, color: { argb: this.balance() > 0 ? 'FF991B1B' : 'FF166534' } };
      balCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: this.balance() > 0 ? 'FFFEE2E2' : 'FFDCFCE7' } };
      balCell.alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getRow(r).height = 26;

      ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
      (ws as any).pageSetup.printTitles = '1:3';
    }

    // ===== 3. INTAKE =====
    {
      const ws = wb.addWorksheet('Intake');
      ws.columns = [{ width: 24 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 16 }];
      addTitleBlock(ws, 5, 'Intake History');
      ws.addRow([]);
      const h = ws.addRow(['Date / Time', 'Shed', 'Source', 'Qty (kg)', 'Status']);
      styleHeaderRow(ws, h.number, 5);
      const start = h.number + 1;
      this.intakes().forEach((r: any) => {
        const row = ws.addRow([this.formatDateTime(r.createdAt), r.locationName || r.location || '-', r.sourceLocation || r.sourceLocationName || '-', Number(r.quantity || 0), r.status || 'pending']);
        row.getCell(4).numFmt = kgFmt;
        row.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(r.status || 'pending') } };
        row.getCell(5).font = { size: 10, bold: true };
      });
      styleDataRows(ws, start, ws.rowCount, 5);
      for (let r = start; r <= ws.rowCount; r++) {
        const status = ws.getCell(r, 5).value as string;
        ws.getCell(r, 5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(status) } };
      }
      const tr = ws.addRow(['TOTAL', '', '', this.totalIntakeKg(), '']);
      tr.getCell(1).font = { bold: true, size: 11 }; tr.getCell(4).font = { bold: true, size: 11 }; tr.getCell(4).numFmt = kgFmt;
      tr.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } };
      ws.views = [{ state: 'frozen', ySplit: h.number }];
      ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: 5 } };
      ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    }

    // ===== 4. PROCESSING =====
    {
      const ws = wb.addWorksheet('Processing');
      ws.columns = [{ width: 24 }, { width: 16 }, { width: 16 }, { width: 42 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 16 }];
      addTitleBlock(ws, 9, 'Processing History');
      ws.addRow([]);
      const h = ws.addRow(['Date / Time', 'Shed', 'Source', 'Mineral', 'Input (kg)', 'Output (kg)', 'Recovery %', 'Wastage (kg)', 'Status']);
      styleHeaderRow(ws, h.number, 9);
      const start = h.number + 1;
      this.processings().forEach((r: any) => {
        const row = ws.addRow([this.formatDateTime(r.createdAt), r.locationName || '-', r.sourceLocation || r.sourceLocationName || '-', this.processingMineralsText(r), Number(r.inputQuantity || 0), Number(r.totalOutputQuantity || 0), Number(r.recoveryRate || 0), Number(r.wastage || 0), r.status || 'completed']);
        row.getCell(5).numFmt = kgFmt; row.getCell(6).numFmt = kgFmt; row.getCell(7).numFmt = '0"%"'; row.getCell(8).numFmt = kgFmt;
        row.getCell(9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(r.status || 'completed') } };
        row.getCell(9).font = { size: 10, bold: true };
      });
      styleDataRows(ws, start, ws.rowCount, 9);
      for (let r = start; r <= ws.rowCount; r++) {
        const status = ws.getCell(r, 9).value as string;
        ws.getCell(r, 9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(status) } };
      }
      const tr = ws.addRow(['TOTAL', '', '', '', '', this.totalOutputKg(), '', '', '']);
      tr.getCell(1).font = { bold: true, size: 11 }; tr.getCell(6).font = { bold: true, size: 11 }; tr.getCell(6).numFmt = kgFmt;
      tr.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } };
      ws.views = [{ state: 'frozen', ySplit: h.number }];
      ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: 9 } };
      ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    }

    // ===== 5. SETTLEMENTS =====
    {
      const ws = wb.addWorksheet('Settlements');
      ws.columns = [{ width: 24 }, { width: 16 }, { width: 16 }, { width: 24 }, { width: 12 }, { width: 16 }, { width: 18 }, { width: 16 }, { width: 16 }];
      addTitleBlock(ws, 9, 'Settlement History');
      ws.addRow([]);
      const h = ws.addRow(['Date / Time', 'Shed', 'Source', 'Mineral', 'Qty (kg)', 'Total (₦)', 'Amount Paid (₦)', 'Balance (₦)', 'Status']);
      styleHeaderRow(ws, h.number, 9);
      const start = h.number + 1;
      this.settlements().forEach((r: any) => {
        const row = ws.addRow([this.formatDateTime(r.createdAt), r.locationName || r.location || '-', r.sourceLocation || r.sourceLocationName || '-', this.settlementMineral(r), Number(r.totalQuantity || r.quantity || 0), Number(r.total || r.amount || r.totalAmount || 0), Number(r.amountPaid || 0), Number(r.balance || 0), r.status || 'pending']);
        row.getCell(5).numFmt = kgFmt; row.getCell(6).numFmt = moneyFmt; row.getCell(7).numFmt = moneyFmt; row.getCell(8).numFmt = moneyFmt;
        row.getCell(9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(r.status || 'pending') } };
        row.getCell(9).font = { size: 10, bold: true };
      });
      styleDataRows(ws, start, ws.rowCount, 9);
      for (let r = start; r <= ws.rowCount; r++) {
        const status = ws.getCell(r, 9).value as string;
        ws.getCell(r, 9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(status) } };
      }
      const tr = ws.addRow(['TOTAL', '', '', '', '', this.totalSettlement(), this.totalPaid(), this.balance(), '']);
      tr.getCell(1).font = { bold: true, size: 11 };
      [6, 7, 8].forEach(col => { tr.getCell(col).font = { bold: true, size: 11 }; tr.getCell(col).numFmt = moneyFmt; tr.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } }; });
      ws.views = [{ state: 'frozen', ySplit: h.number }];
      ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: 9 } };
      ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    }

    // ===== 6. PAYMENTS =====
    {
      const ws = wb.addWorksheet('Payments');
      ws.columns = [{ width: 24 }, { width: 16 }, { width: 16 }, { width: 18 }, { width: 16 }];
      addTitleBlock(ws, 5, 'Payment History');
      ws.addRow([]);
      const h = ws.addRow(['Date / Time', 'Method', 'Shed', 'Amount (₦)', 'Status']);
      styleHeaderRow(ws, h.number, 5);
      const start = h.number + 1;
      this.payments().forEach((r: any) => {
        const row = ws.addRow([this.formatDateTime(r.createdAt), r.method || r.paymentMethod || 'Cash', r.locationName || r.location || '-', Number(r.amountPaid || r.amount || 0), r.status || 'paid']);
        row.getCell(4).numFmt = moneyFmt;
        row.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(r.status || 'paid') } };
        row.getCell(5).font = { size: 10, bold: true };
      });
      styleDataRows(ws, start, ws.rowCount, 5);
      for (let r = start; r <= ws.rowCount; r++) {
        const status = ws.getCell(r, 5).value as string;
        ws.getCell(r, 5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + statusFill(status) } };
      }
      const tr = ws.addRow(['TOTAL', '', '', this.totalPaid(), '']);
      tr.getCell(1).font = { bold: true, size: 11 }; tr.getCell(4).font = { bold: true, size: 11 }; tr.getCell(4).numFmt = moneyFmt;
      tr.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COPPER_LIGHT } };
      ws.views = [{ state: 'frozen', ySplit: h.number }];
      ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: 5 } };
      ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    }

    // Save file
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Statement-${c?.name || 'Customer'}-${new Date().toISOString().split('T')[0]}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  }

  async shareStatementWhatsApp() {
    // WhatsApp can't receive a file directly from browser, so we download PDF and open WhatsApp with summary text
    this.downloadStatementPDF();
    const c: any = this.customer();
    const phone = String(c?.whatsapp || c?.phone || '').replace(/\D/g, '');
    const intl = phone.startsWith('0') ? '234' + phone.slice(1) : phone;
    const text = `Hello ${c?.name}, here is your statement from JOS BREED MINING LTD.\nIntake: ${this.totalIntakeKg().toFixed(1)} kg\nSettlement: ₦${this.totalSettlement().toLocaleString()}\nPaid: ₦${this.totalPaid().toLocaleString()}\nBalance: ₦${this.balance().toLocaleString()}\nPDF downloaded - please find attached.`;
    window.open(`https://wa.me/${intl}?text=${encodeURIComponent(text)}`, '_blank');
  }
}
