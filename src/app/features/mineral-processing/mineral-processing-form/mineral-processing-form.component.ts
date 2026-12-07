import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, FormArray, FormGroup } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, CommonModule } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CustomerService } from '../../customers/customer.service';
import { MineralProcessingService } from '../mineral-processing-service';
import { MaterialIntakeService } from '../../material-intake/material-intake.service';
import { MineralListService } from '../../mineral-list/mineral-list.service';
import { ToastService } from 'src/app/core/services/toast';
import { MineralProcessing } from '../mineral-processing.model';

type DialogData = { record?: MineralProcessing; intakeId?: string; intake?: any } | null;

@Component({
  selector: 'app-mineral-processing-form',
  standalone: true,
  imports: [ReactiveFormsModule, DecimalPipe, CommonModule],
  templateUrl: './mineral-processing-form.component.html',
})
export class MineralProcessingFormComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly processingService = inject(MineralProcessingService);
  private readonly customerService = inject(CustomerService);
  private readonly materialIntakeService = inject(MaterialIntakeService);
  private readonly mineralService = inject(MineralListService);
  private readonly dialogRef = inject(MatDialogRef<MineralProcessingFormComponent>);
  private readonly toast = inject(ToastService);
  private readonly dialogData = inject<DialogData>(MAT_DIALOG_DATA, { optional: true });

  readonly customers = toSignal(this.customerService.getCustomers(), { initialValue: [] as any[] });
  readonly intakes = toSignal(this.materialIntakeService.getMaterialIntakes(), { initialValue: [] as any[] });
  readonly minerals = signal<any[]>([]);

  loading = false;
  errorMessage = '';
  isEditMode = false;
  editingId: string | null = null;
  readonly isFromIntake = !!(this.dialogData?.intakeId || this.dialogData?.intake);

  private readonly formTick = signal(0);
  readonly form: FormGroup;

  constructor() {
    this.form = this.fb.group({
      intakeId: ['', Validators.required],
      customerId: ['', Validators.required],
      customerName: ['', Validators.required],
      locationId: ['', Validators.required],
      locationName: ['', Validators.required],
      inputQuantity: [0, [Validators.required, Validators.min(1)]],
      inputUnit: ['kg', Validators.required],
      date: [new Date().toISOString().split('T')[0], Validators.required],
      notes: [''],
      outputs: this.fb.array([this.createOutputGroup()]),
    });

    if (this.dialogData?.record) {
      this.isEditMode = true;
      this.editingId = this.dialogData.record.id!;
    }

    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.formTick.set(this.formTick() + 1));
  }

  get outputsArray(): FormArray { return this.form.get('outputs') as FormArray; }

  createOutputGroup(data?: any): FormGroup {
    return this.fb.group({
      mineralId: [data?.mineralId || '', Validators.required],
      mineralName: [data?.mineralName || '', Validators.required],
      grade: [data?.grade || 'medium', Validators.required],
      quantity: [data?.quantity ?? 0, [Validators.required, Validators.min(0.1)]],
    });
  }

  addOutput(): void {
    this.outputsArray.push(this.createOutputGroup());
    this.formTick.set(this.formTick()+1);
  }

  removeOutput(index: number): void {
    if (this.outputsArray.length > 1) {
      this.outputsArray.removeAt(index);
      this.formTick.set(this.formTick()+1);
    }
  }

  getAvailableMinerals(currentIndex: number): any[] {
    const all = this.minerals();
    if (all.length === 0) return [];
    const selectedIds = this.outputsArray.controls
      .map((ctrl, idx) => idx !== currentIndex ? (ctrl as FormGroup).get('mineralId')?.value : null)
      .filter(Boolean);
    return all.filter((m: any) => !selectedIds.includes(m.id));
  }

  isMineralHiddenForIndex(index: number, mineralId: string): boolean {
    if (!mineralId) return false;
    return !this.getAvailableMinerals(index).some((m: any) => m.id === mineralId);
  }

  onMineralChange(index: number): void {
    const group = this.outputsArray.at(index) as FormGroup;
    const mineralId = group.get('mineralId')?.value;
    const duplicate = this.outputsArray.controls.some((ctrl, idx) => idx !== index && (ctrl as FormGroup).get('mineralId')?.value === mineralId);
    if (duplicate) { alert('Already added'); group.patchValue({ mineralId: '', mineralName: '' }); return; }
    const mineral = this.minerals().find((m: any) => m.id === mineralId);
    if (mineral) group.patchValue({ mineralId: mineral.id, mineralName: mineral.name });
  }

  readonly totalOutput = computed(() => {
    this.formTick();
    return (this.form.get('outputs') as FormArray).controls
      .reduce((sum: number, c: any) => sum + Number(c.get('quantity')?.value || 0), 0);
  });
  readonly wastage = computed(() => { this.formTick(); return Number(this.form.get('inputQuantity')?.value || 0) - this.totalOutput(); });
  readonly recoveryRate = computed(() => { this.formTick(); const input = Number(this.form.get('inputQuantity')?.value || 0); return input > 0 ? (this.totalOutput() / input) * 100 : 0; });
  readonly isOverRaw = computed(() => { this.formTick(); const input = Number(this.form.get('inputQuantity')?.value || 0); return input > 0 && this.totalOutput() > input; });
  readonly remainingRaw = computed(() => { this.formTick(); return Number(this.form.get('inputQuantity')?.value || 0) - this.totalOutput(); });
  readonly pendingIntakes = computed(() => this.intakes().filter((i: any) => i.status === 'pending'));

  async ngOnInit(): Promise<void> {
    try {
      const result: any = this.mineralService.getAll();
      if (result && typeof result.then === 'function') {
        const data = await result; this.minerals.set(Array.isArray(data) ? data : []);
      } else if (result && typeof result.subscribe === 'function') {
        const data = await new Promise<any[]>((resolve) => {
          const sub = result.subscribe((d: any) => { resolve(Array.isArray(d) ? d : []); sub.unsubscribe(); });
        });
        this.minerals.set(data);
      }
    } catch (e) {}
    if (this.isEditMode && this.dialogData?.record) {
      setTimeout(() => this.patchForEdit(this.dialogData!.record!), 150);
    } else if (this.isFromIntake) {
      setTimeout(() => this.prefillFromIntake(), 300);
    }
  }

  // CHANGE 1: Backup getById if list not ready yet
  private async prefillFromIntake(): Promise<void> {
    let intake = this.dialogData?.intake || this.intakes().find((i: any) => i.id === this.dialogData?.intakeId);
    if (!intake && this.dialogData?.intakeId) {
      try {
        intake = await this.materialIntakeService.getById(this.dialogData.intakeId);
      } catch { intake = null; }
    }
    if (!intake) return;
    this.form.patchValue({ intakeId: intake.id, customerId: intake.customerId, customerName: intake.customerName, locationId: intake.locationId, locationName: intake.locationName, inputQuantity: intake.quantity, inputUnit: intake.unit || 'kg' });
    this.form.get('intakeId')?.disable();
    this.formTick.set(this.formTick() + 1);
  }

  private patchForEdit(record: MineralProcessing): void {
    this.outputsArray.clear();
    (record.outputs || []).forEach((o: any) => this.outputsArray.push(this.createOutputGroup(o)));
    if (this.outputsArray.length === 0) this.addOutput();

    this.form.patchValue({
      intakeId: record.intakeId, customerId: record.customerId, customerName: record.customerName,
      locationId: record.locationId, locationName: record.locationName,
      inputQuantity: record.inputQuantity, inputUnit: record.inputUnit || 'kg',
      date: record.date, notes: record.notes || '',
    });

    if (this.isEditMode) this.form.get('intakeId')?.disable();
    this.formTick.set(this.formTick()+1);
  }

  onIntakeChange(intakeId: string): void {
    if (this.isEditMode || this.isFromIntake) return;
    const intake = this.intakes().find((i: any) => i.id === intakeId);
    if (!intake) return;
    this.form.patchValue({
      intakeId: intake.id, customerId: intake.customerId, customerName: intake.customerName,
      locationId: intake.locationId, locationName: intake.locationName,
      inputQuantity: intake.quantity, inputUnit: intake.unit
    });
  }

  close(): void { this.dialogRef.close(); }

  async save(): Promise<void> {
    if (this.form.invalid) { this.form.markAllAsTouched(); this.errorMessage = 'Fill all required minerals'; return; }
    if (this.isOverRaw()) { this.errorMessage = `Total ${this.totalOutput()}kg exceeds RAW ${this.form.get('inputQuantity')?.value}kg`; return; }
    this.loading = true; this.errorMessage = '';
    try {
      const v = this.form.getRawValue();
      const payload = {
        intakeId: v.intakeId, customerId: v.customerId, customerName: v.customerName,
        locationId: v.locationId, locationName: v.locationName,
        inputQuantity: Number(v.inputQuantity), inputUnit: v.inputUnit,
        outputs: v.outputs.map((o: any) => ({ mineralId: o.mineralId, mineralName: o.mineralName, grade: o.grade, quantity: Number(o.quantity), unit: 'kg' })),
        date: v.date, notes: v.notes,
      };
      if (this.isEditMode && this.editingId) {
        await this.processingService.update(this.editingId, payload as any);
        this.toast.success('Minerail(s) Updated successfully');
        this.dialogRef.close({ saved: true, isEdit:true, id: this.editingId, processing: { ...payload, id: this.editingId}});
      } else {
        const newId: string = await this.processingService.create(payload as any);
        // CHANGE 2: Don't fail processing if intake already completed
        try {
          await this.materialIntakeService.markAsCompleted(v.intakeId);
        } catch { /* already completed - ignore, processing already saved */ }
        this.toast.success('Minerial(s) Processed successfully');
        this.dialogRef.close({ saved: true, isEdit: false, id: newId, processing: { ...payload, id: newId} });
      }
    } catch (e: any) { this.errorMessage = e.message; } finally { this.loading = false; }
  }
}
