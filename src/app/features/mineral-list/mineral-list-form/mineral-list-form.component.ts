import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MineralListService, Minerals } from '../mineral-list.service';
import { ToastService } from 'src/app/core/services/toast';

@Component({
  selector: 'app-mineral-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './mineral-list-form.component.html'
})
export class MineralFormComponent implements OnInit {
  private fb = inject(FormBuilder);
  private service = inject(MineralListService);
  private dialogRef = inject(MatDialogRef<MineralFormComponent>);
  public data = inject(MAT_DIALOG_DATA) as { mineral?: Minerals } | null;
  private readonly toast = inject(ToastService);

  form!: FormGroup;
  isEditMode = false;
  loading = false;
  errorMessage = '';

  ngOnInit() {
    this.isEditMode = !!this.data?.mineral;
    this.form = this.fb.group({
      name: [this.data?.mineral?.name || '', [Validators.required, Validators.minLength(2)]],
      isActive: [this.data?.mineral?.isActive ?? true]
    });
  }

  async save() {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.loading = true;
    this.errorMessage = '';
    try {
      if (this.isEditMode) {
        await this.service.updateMineral(this.data!.mineral!.id!, this.form.value);
        this.toast.success('Mineral updated successfully');
      } else {
        await this.service.createMinerals(this.form.value);
        this.toast.success('Mineral created successfully');
      }
      this.dialogRef.close({ reload: true });
    } catch (e: any) {
      this.toast.error('Unable to save mineral');
      // this.errorMessage = e.message;
    }
    this.loading = false;
  }
  close() { this.dialogRef.close(); }
}