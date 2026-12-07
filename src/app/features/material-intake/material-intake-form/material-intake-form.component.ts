import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, Validators, ReactiveFormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MaterialIntakeService } from '../material-intake.service';
import { MaterialIntake } from '../material-intake.model';
import { CustomerService } from '../../customers/customer.service';
import { Customer } from '../../customers/customer.model';
import { LocationService } from '../../location/location.service';
import { ToastService } from 'src/app/core/services/toast';
import { SourceLocationService} from "../../source-location/source-location.service";

@Component({
  selector: 'app-material-intake-form',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './material-intake-form.component.html',
})
export class MaterialIntakeFormComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly customerService = inject(CustomerService);
  private readonly locationService = inject(LocationService);
  private readonly dialogRef = inject(MatDialogRef<MaterialIntakeFormComponent>);
  private readonly materialIntakeService = inject(MaterialIntakeService);
  public data = inject<MaterialIntake | null>(MAT_DIALOG_DATA);
  private toast = inject(ToastService);

  readonly customerList = signal<Customer[]>([]);
  readonly locations = signal<any[]>([]);
  private readonly sourceService = inject(SourceLocationService);
  readonly sourceList = signal<string[]>([]);
  readonly sourceSearch = signal('');
  readonly showSourceDropdown = signal(false);

  filteredSources = () => {
    const q = this.sourceSearch().toLowerCase().trim();
    if (!q) return this.sourceList();
    return this.sourceList().filter(s => s.toLowerCase().includes(q));
  };

  loading = false;
  errorMessage = '';

  readonly materialIntakeForm: any;
  constructor() {
    this.materialIntakeForm = this.fb.nonNullable.group({
      customerName: ['', Validators.required],
      customerId: ['', Validators.required],
      locationId: ['', Validators.required],
      locationName: ['', Validators.required],
      sourceLocation: ['', Validators.required],
      quantity: [0, [Validators.required, Validators.min(1)]],
      unit: ['kg', Validators.required],
      date: [new Date().toISOString().split('T')[0], Validators.required],
      notes: [''],
    });
  }

  get isEditMode(): boolean { return !!this.data; }

  async ngOnInit(): Promise<void> {
    this.sourceList.set(await this.sourceService.getAll());
    try {
      const result: any = this.locationService.getAll();
      if (result && typeof result.then === 'function') {
        const locs = await result;
        this.locations.set(locs || []);
      } else if (result && typeof result.subscribe === 'function') {
        result.subscribe((locs: any) => this.locations.set(locs || []));
      }
    } catch (e) { console.error('Failed to load locations', e); }

    if (this.data) {
      this.materialIntakeForm.patchValue({
        customerName: this.data.customerName,
        customerId: this.data.customerId,
        locationId: (this.data as any).locationId,
        locationName: (this.data as any).locationName,
        sourceLocation: (this.data as any).sourceLocation || (this.data as any).sourceLocationName || '',
        quantity: Number(this.data.quantity),
        unit: this.data.unit,
        date: this.data.date,
        notes: this.data.notes ?? '',
      });
      this.sourceSearch.set((this.data as any).sourceLocation || '');
    }

    this.customerService.getCustomers().subscribe(customers => {
      const selectedId = this.materialIntakeForm.get('customerId')?.value || this.data?.customerId;
      // Only Active + old customers with no status. Blocked / Inactive hidden.
      // But keep the currently selected one even if Blocked, so Edit still works.
      const activeOnly = customers.filter(c => {
        const s = (c as any).status;
        if (c.id === selectedId) return true;
        return !s || s === 'active' || s === 'Active';
      });
      this.customerList.set(activeOnly);
      const match = customers.find(c => c.id === selectedId);
      if (match) this.materialIntakeForm.patchValue({ customerName: match.name, customerId: match.id });
    });
  }

  onCustomerChange(): void {
    const id = this.materialIntakeForm.get('customerId')?.value;
    const cust = this.customerList().find(c => c.id === id);
    if (cust) this.materialIntakeForm.patchValue({ customerId: cust.id, customerName: cust.name });
  }

  onLocationChange(): void {
    const id = this.materialIntakeForm.get('locationId')?.value;
    const loc = this.locations().find((l: any) => l.id === id);
    if (loc) this.materialIntakeForm.patchValue({ locationId: loc.id, locationName: loc.name });
  }

  onSourceInput(event: Event) {
    const value = (event.target as HTMLInputElement)?.value ?? '';
    this.sourceSearch.set(value);
    this.materialIntakeForm.patchValue({ sourceLocation: value });
    // Only show when typing, never on click
    this.showSourceDropdown.set(value.trim().length > 0);
  }

  selectSource(name: string) {
    this.materialIntakeForm.patchValue({ sourceLocation: name });
    this.sourceSearch.set(name);
    this.showSourceDropdown.set(false);
  }
  onSourceBlur() {
    setTimeout(() => this.showSourceDropdown.set(false), 200);
  }


  close(): void { this.dialogRef.close(); }

  async save(): Promise<void> {
    if (this.materialIntakeForm.invalid) { this.materialIntakeForm.markAllAsTouched(); return; }
    this.loading = true;
    try {
      const raw = this.materialIntakeForm.getRawValue();

      const finalSource = await this.sourceService.getOrCreate(raw.sourceLocation);
      this.sourceList.set(await this.sourceService.getAll());

      const payload = {
        customerId: raw.customerId,
        customerName: raw.customerName,
        locationId: raw.locationId,
        locationName: raw.locationName,
        sourceLocation: finalSource,
        sourceLocationName: finalSource,
        quantity: Number(raw.quantity),
        unit: raw.unit,
        date: raw.date,
        notes: raw.notes,
        status: (this.data?.status ?? 'pending') as any,
      } as Omit<MaterialIntake, 'id' | 'createdAt'>;

      if (this.data) {
        await this.materialIntakeService.update(this.data.id, payload);
        this.toast.success('Intake updated successfully.');
        this.dialogRef.close({ saved: true, isEdit: true, id: this.data.id, intake: { ...payload, id: this.data.id } });
      } else {
        const newId: string = await this.materialIntakeService.createMaterialIntake(payload);
        this.toast.success('Intake created successfully.');
        this.dialogRef.close({ saved: true, isEdit: false, id: newId, intake: { ...payload, id: newId } });
      }
    } catch (e) {
      this.toast.error('Unable to save intake.');
    } finally { this.loading = false; }
  }
}
