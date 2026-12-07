import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { CommonModule } from '@angular/common';
import { UserService } from '../user.service';
import { ToastService } from 'src/app/core/services/toast';
import { PRESET_ROLES } from 'src/app/core/services/auth.service';

@Component({
  standalone: true,
  imports: [FormsModule, CommonModule],
  templateUrl: './user-form.component.html',
})
export class UserFormComponent {
  private readonly userService = inject(UserService);
  private readonly toast = inject(ToastService);
  private readonly dialogRef = inject(MatDialogRef<UserFormComponent>);
  readonly data: { mode: 'create' | 'edit'; user?: any; locations: any[] } = inject(MAT_DIALOG_DATA);

  presetRoles = PRESET_ROLES;
  fullName = '';
  email = '';
  phone = '';
  password = '';
  role = 'staff';
  location = 'Unassigned';
  saving = false;

  constructor() {
    if (this.data.mode === 'edit' && this.data.user) {
      this.fullName = this.data.user.fullName || '';
      this.email = this.data.user.email || '';
      this.phone = this.data.user.phone || '';
      this.role = this.data.user.role || 'staff';
      this.location = this.data.user.location || 'Unassigned';
    }
  }

  close() { this.dialogRef.close(); }

  async save() {
    if (!this.fullName.trim() || !this.email.trim()) {
      await this.toast.warning('Fill name + email');
      return;
    }
    if (this.data.mode === 'create' && !this.password.trim()) {
      await this.toast.warning('Set temp password for staff');
      return;
    }
    this.saving = true;
    try {
      if (this.data.mode === 'create') {
        await this.userService.createUser({
          fullName: this.fullName.trim(),
          email: this.email.trim().toLowerCase(),
          phone: this.phone.trim(),
          role: this.role,
          location: this.location,
          password: this.password
        });
        await this.toast.success('User added! Temp password: ' + this.password + ' - Send to staff');
      } else {
        await this.userService.updateUser(this.data.user.id, {
          fullName: this.fullName.trim(),
          phone: this.phone.trim(),
          role: this.role,
          location: this.location
        });
        await this.toast.success('User updated - Role + Location saved');
      }
      this.dialogRef.close(true);
    } catch (e: any) {
      await this.toast.error(e.message || 'Failed to save user');
    } finally { this.saving = false; }
  }
}
