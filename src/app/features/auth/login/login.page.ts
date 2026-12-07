import { Component, inject, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, FormsModule } from '@angular/forms';
import { IonContent } from '@ionic/angular/standalone';
import { CommonModule } from '@angular/common';
import { AuthService } from 'src/app/core/services/auth.service';
import { ToastService } from '../../../core/services/toast';
import { Router, RouterLink } from '@angular/router';

@Component({
  selector: 'app-login',
  templateUrl: './login.page.html',
  styleUrls: ['./login.page.scss'],
  standalone: true,
  imports: [IonContent, ReactiveFormsModule, RouterLink, CommonModule, FormsModule],
})
export class LoginPage implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly toast = inject(ToastService);
  private router = inject(Router);

  loading = false;
  errorMessage = '';
  isOffline = signal(false);
  cachedUsers = signal<any[]>([]);

  // PIN Modal
  showPinModal = signal(false);
  newPin = '';
  pinError = signal('');
  pendingEmail = '';

  loginForm = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(6)]],
    pin: [''],
  });

  async ngOnInit() {
    this.isOffline.set(!navigator.onLine);
    window.addEventListener('online', () => this.isOffline.set(false));
    window.addEventListener('offline', () => this.isOffline.set(true));
    try {
      const users = await this.authService.getCachedUsers();
      this.cachedUsers.set(users);
    } catch {}
  }

  async login(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.errorMessage = '';
    const { email, password, pin } = this.loginForm.getRawValue();
    try {
      if (!navigator.onLine) {
        if (!pin || pin.length !== 4) {
          this.errorMessage = 'Enter your 4-digit PIN to login offline';
          await this.toast.warning('Enter your 4-digit PIN');
          this.loading = false;
          return;
        }
        try {
          await this.authService.loginOffline(email, pin);
          await this.toast.success('Welcome back! Offline mode');
          await this.router.navigateByUrl('/app/dashboard');
          return;
        } catch (err: any) {
          this.errorMessage = this.getFriendlyError(err);
          await this.toast.error(this.errorMessage);
          this.loading = false;
          return;
        }
      }
      if (!email || !password) { this.loginForm.markAllAsTouched(); return; }
      await this.authService.login(email, password);
      const cached = await this.authService.getCachedUsers();
      const me = cached.find((u: any) => u.email?.toLowerCase() === email.toLowerCase() && u.pinHash && u.id !== u.email);
      if (!me) {
        this.pendingEmail = email;
        this.showPinModal.set(true);
        return;
      }
      await this.toast.success('Login successful');
      await this.router.navigateByUrl('/app/dashboard');
    } catch (error: any) {
      this.errorMessage = this.getFriendlyError(error);
      await this.toast.error(this.errorMessage);
    } finally { this.loading = false; }
  }

  async savePin() {
    if (this.newPin.length !== 4) {
      this.pinError.set('PIN must be 4 digits');
      await this.toast.warning('PIN must be 4 digits');
      return;
    }
    try {
      await this.authService.setPin(this.pendingEmail, this.newPin);
      localStorage.setItem('pin_set_' + this.pendingEmail, '1');
      this.showPinModal.set(false);
      await this.toast.success('PIN saved! You can now login offline');
      await this.router.navigateByUrl('/app/dashboard');
    } catch (e: any) {
      await this.toast.error(e.message || 'Failed to save PIN');
    }
  }

  getFriendlyError(e: any): string {
    const code = e?.code || '';
    if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found') || code.includes('wrong-pin') || code.includes('invalid-pin')) {
      return 'Wrong PIN. Please check and try again.';
    }
    if (code.includes('network-request-failed') || (!navigator.onLine && !code)) {
      return 'No internet. Turn data ON, or login offline with your PIN.';
    }
    if (code.includes('email-already-in-use')) {
      return 'This email is already used. Try login instead, or use another email.';
    }
    if (code.includes('invalid-email')) {
      return 'Please enter a valid email address.';
    }
    if (code.includes('weak-password')) {
      return 'Password too weak. Use at least 6 characters.';
    }
    if (code.includes('too-many-requests')) {
      return 'Too many tries. Wait 1 minute and try again.';
    }
    return e?.message || 'Something went wrong. Please try again.';
  }


  skipPin() {
    this.showPinModal.set(false);
    this.router.navigateByUrl('/app/dashboard');
  }
}
