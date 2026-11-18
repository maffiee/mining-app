import { Injectable, inject, runInInjectionContext, EnvironmentInjector, computed } from '@angular/core';
import { Auth, authState, signInWithEmailAndPassword, signOut } from '@angular/fire/auth';
import { Firestore, collection, collectionData, doc, getDoc } from '@angular/fire/firestore';
import { toSignal } from '@angular/core/rxjs-interop';
import { switchMap, of, from, firstValueFrom } from 'rxjs';
import { filter, map } from 'rxjs/operators';

export type UserRole = 'owner' | 'superAdmin' | 'admin' | 'manager' | 'staff';

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private readonly injector = inject(EnvironmentInjector);

  // Use this everywhere - this waits for Firebase to restore session
  user$ = authState(this.auth);
  currentUser$ = authState(this.auth); // this emits null first, then user

  // authState() itself needs injection context
  readonly user = toSignal(
    runInInjectionContext(this.injector, () => authState(this.auth)),
    { initialValue: null }
  );

  private readonly userDoc$ = runInInjectionContext(this.injector, () =>
    authState(this.auth).pipe(
      switchMap((u) => {
        if (!u) return of(null);

        // doc() + getDoc() also need injection context, and switchMap loses it
        // so wrap again inside the callback
        return runInInjectionContext(this.injector, () => {
          const ref = doc(this.firestore, `users/${u.uid}`);
          return from(getDoc(ref)).pipe(
            map((snapshot) => {
              if (!snapshot.exists()) return null;
              return { id: snapshot.id, ...snapshot.data() };
            })
          );
        });
      })
    )
  );

  readonly userProfile = toSignal(this.userDoc$, { initialValue: null });

  readonly users = toSignal(
    runInInjectionContext(this.injector, () => {
      const ref = collection(this.firestore, 'users');
      return collectionData(ref, { idField: 'id' }) as any;
    }),
    { initialValue: [] as any[] }
  );

  readonly role = computed<UserRole>(() => {
    const p = this.userProfile() as any;
    return p?.role ?? 'staff';
  });

  readonly isOwner = computed(() => this.role() === 'owner' || this.role() === 'manager');
  readonly isAuthenticated = computed(() => this.user() !== null);

  async login(email: string, password: string): Promise<void> {
    await signInWithEmailAndPassword(this.auth, email, password);

    await firstValueFrom(
      runInInjectionContext(this.injector, () =>
        authState(this.auth).pipe(
          filter((user) => !!user),
          map(() => true),
          // wait until Firebase emits the authenticated user state
        )
      )
    );
  }

  async logout(): Promise<void> {
    await signOut(this.auth);
  }
}