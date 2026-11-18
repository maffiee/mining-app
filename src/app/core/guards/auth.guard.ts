import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Auth, authState } from '@angular/fire/auth';
import { map, take } from 'rxjs/operators';

export const authGuard: CanActivateFn = () => {
  const auth = inject(Auth);
  const router = inject(Router);

  // Wait for Firebase to finish restoring session
  return authState(auth).pipe(
    take(1), // take first emit after restore
    map(user => {
      if (user) {
        return true; // logged in, allow
      }
      return router.createUrlTree(['/login']); // not logged in
    })
  );
};