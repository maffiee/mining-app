import { Component, OnInit, inject } from '@angular/core';
import { FormBuilder, Validators, ReactiveFormsModule } from '@angular/forms';
import { CustomerService } from '../customer.service';
import { MatDialogRef } from '@angular/material/dialog';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { ToastService } from 'src/app/core/services/toast';

@Component({
  selector: 'app-customer-form',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './customer-form.component.html',
  styleUrls: ['./customer-form.component.scss'],
})
export class CustomerFormComponent implements OnInit {
  private readonly customerService = inject(CustomerService);
  private readonly fb = inject(FormBuilder);
  private readonly dialogRef = inject(MatDialogRef<CustomerFormComponent>);
  private readonly toast = inject(ToastService);

  public data = inject<any | null>(MAT_DIALOG_DATA);

  readonly customerForm = this.fb.nonNullable.group({
    name: ['', Validators.required],
    phone: ['', Validators.required],
    whatsapp: [''],
    email: [''],
    address: [''],
    location: [''],
    notes: [''],
    status: [''],
  });

  loading = false;
  errorMessage = '';

  get isEditMode(): boolean {
    return !!this.data;
  }

  ngOnInit(): void {
    if (this.data) {
      this.customerForm.patchValue({
        name: this.data.name,
        phone: this.data.phone,
        whatsapp: this.data.whatsapp ?? this.data.phone ?? '',
        email: this.data.email ?? '',
        address: this.data.address ?? '',
        location: this.data.location ?? '',
        notes: this.data.notes ?? '',
        status: this.data.status ?? 'active',
      });
    }
  }

  close(): void {
    this.dialogRef.close();
  }

  async save(): Promise<void> {
    if (this.customerForm.invalid) {
      this.customerForm.markAllAsTouched();
      return;
    }
    this.loading = true;
    this.errorMessage = '';
    try {
      const raw = this.customerForm.getRawValue();
      const customer: any = {
        ...raw,
        status: raw.status || 'active',
        whatsapp: raw.whatsapp?.trim() || raw.phone?.trim(),
        email: raw.email?.trim() || '',
        location: raw.location?.trim() || '',
      };
      if (this.data) {
        await this.customerService.updateCustomer(this.data.id, customer);
        this.toast.success('Customer updated successfully');
      } else {
        await this.customerService.createCustomer(customer);
        this.toast.success('Customer created successfully');
      }
      this.customerForm.reset();
      this.dialogRef.close();
    } catch (error) {
      this.errorMessage = this.isEditMode ? 'Unable to update customer.' : 'Unable to create customer.';
    } finally {
      this.loading = false;
    }
  }
}
