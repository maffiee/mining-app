import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { AuthService, PRESET_ROLES, UserRole } from 'src/app/core/services/auth.service';
import { ToastService } from '../../../core/services/toast';

@Component({
  standalone: true,
  imports: [FormsModule, RouterLink, CommonModule],
  template: `
    <div class="flex min-h-full items-center justify-center bg-slate-50 px-4 py-6">
      <div class="w-full max-w-2xl">
        <div class="mb-4 text-center">
          <p class="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Mining App</p>
          <h1 class="mt-1 text-2xl font-bold tracking-tight text-slate-950">Create your account</h1>
          <p class="mt-1 text-xs text-slate-500">Intake, sales, and operations.</p>
        </div>
        <div class="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <div class="space-y-3">
            <!-- Row 1: Full name - Full width -->
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-900">Full name</label>
              <input [(ngModel)]="fullName" type="text" placeholder="Your full name" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none" />
            </div>

            <!-- Row 2: Email - Full width -->
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-900">Email</label>
              <input [(ngModel)]="email" type="email" placeholder="you@example.com" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none" />
            </div>

            <!-- Row 3: Password - Full width -->
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-900">Password</label>
              <input [(ngModel)]="password" type="password" placeholder="At least 6 characters" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none" />
            </div>

            <!-- Row 4: Phone + Role - 2 cols -->
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="mb-1 block text-xs font-medium text-slate-900">Phone / WhatsApp</label>
                <input [(ngModel)]="phone" type="tel" placeholder="08031234567" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none" />
              </div>
              <div>
                <label class="mb-1 block text-xs font-medium text-slate-900">Role</label>
                <select [(ngModel)]="role" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
                  @for(r of presetRoles; track r.value) {
                    <option [value]="r.value">{{r.label}}</option>
                  }
                </select>
              </div>
            </div>
          </div>

          <button type="button" (click)="signup()" [disabled]="loading()" class="mt-3 w-full rounded-xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">
            {{ loading() ? 'Creating account...' : 'Create account' }}
          </button>
          <div class="text-center mt-2">
            <p class="text-sm text-slate-600">Already have an account? <a routerLink="/login" class="font-semibold text-slate-950 underline">Sign in</a></p>
          </div>
        </div>
      </div>
    </div>
    @if (welcomeMsg()) {
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" (click)="closeWelcome()">
        <div class="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl" (click)="$event.stopPropagation()">
          <div class="text-center">
            <div class="mx-auto w-12 h-12 rounded-full bg-green-100 flex items-center justify-center text-xl">✓</div>
            <h3 class="font-bold text-lg mt-3">Account Created!</h3>
            <p class="text-xs text-slate-500 mt-1">Send this to the new user</p>
          </div>
          <div class="bg-green-50 border border-green-200 rounded-xl p-3 text-xs whitespace-pre-line mt-4">{{ welcomeMsg() }}</div>
          <div class="grid grid-cols-2 gap-2 mt-3">
            <button type="button" (click)="copyWelcome()" class="rounded-xl bg-green-600 px-3 py-2.5 text-sm font-semibold text-white">Copy</button>
            <button type="button" (click)="sendWhatsApp()" class="rounded-xl bg-[#25D366] px-3 py-2.5 text-sm font-semibold text-white">WhatsApp</button>
          </div>
          <button type="button" (click)="closeWelcome()" class="mt-3 w-full rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white">Done</button>
        </div>
      </div>
    }
  `
})
export class SignupPage {
  private readonly authService = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  fullName = ''; email = ''; phone = ''; password = '';
  role: UserRole = 'staff';
  presetRoles = PRESET_ROLES;
  loading = signal(false);
  error = signal('');
  welcomeMsg = signal('');

  buildWelcomeMsg(finalRole: UserRole): string {
    return `Hello ${this.fullName}, your Mining App account is ready.\n\nName: ${this.fullName}\nRole: ${finalRole}\nEmail: ${this.email.trim().toLowerCase()}\nPhone: ${this.phone}\n\nGo to app, login with your email, then set your 4-digit PIN for offline login.`;
  }

  async copyWelcome() {
    if (!this.welcomeMsg()) return;
    await navigator.clipboard.writeText(this.welcomeMsg());
    await this.toast.success('Copied! Paste to WhatsApp / Email');
  }

  sendWhatsApp() {
    const cleanPhone = this.phone.replace(/[^0-9]/g, '');
    const ngPhone = cleanPhone.startsWith('0') ? '234' + cleanPhone.slice(1) : cleanPhone;
    const text = encodeURIComponent(this.welcomeMsg());
    window.open(`https://wa.me/${ngPhone}?text=${text}`, '_blank');
  }

  closeWelcome() {
    this.welcomeMsg.set('');
    this.router.navigate(['/login']);
  }

  getFriendlyError(e: any): string {
    const code = e?.code || '';
    if (code.includes('wrong-pin') || code.includes('invalid-pin') || code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
      return 'Wrong email or password. Please check and try again.';
    }
    if (code.includes('email-already-in-use')) {
      return 'This email is already used. Try login instead, or use another email.';
    }
    if (code.includes('network-request-failed') || (!navigator.onLine && !code)) {
      return 'No internet. Turn data ON and try again.';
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

  async signup() {
    if (!this.fullName.trim() || !this.email.trim() || !this.phone.trim() || !this.password.trim()) {
      this.error.set('Please complete all fields, including phone.');
      await this.toast.warning('Please complete all fields');
      return;
    }
    if (this.password.length < 6) {
      this.error.set('Password must be at least 6 characters long.');
      await this.toast.warning('Password must be at least 6 characters');
      return;
    }
    this.loading.set(true);
    this.error.set('');
    try {
      const existing = await this.authService.getCachedUsers().catch(() => []);
      const isFirstUser = existing.length === 0;
      const finalRole: UserRole = isFirstUser ? 'owner' : this.role;
      // Location removed - owner assigns later, pass '' for now
      await this.authService.signup(this.email.trim().toLowerCase(), this.password, this.fullName.trim(), finalRole, this.phone);      this.welcomeMsg.set(this.buildWelcomeMsg(finalRole));
      await navigator.clipboard.writeText(this.welcomeMsg());
      await this.toast.success('Account created! Message copied');
    } catch (e: any) {
      this.error.set(this.getFriendlyError(e));
      await this.toast.error(this.error());
    } finally { this.loading.set(false); }
  }
}
