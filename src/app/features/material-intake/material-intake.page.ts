import { Component, computed, inject, signal } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { MaterialIntakeFormComponent } from './material-intake-form/material-intake-form.component';
import { MaterialIntakeService } from './material-intake.service';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from '../../core/services/auth.service';
import { Router} from "@angular/router";

@Component({
  selector: 'app-material-intake',
  standalone: true,
  imports: [IonContent, FormsModule],
  templateUrl: './material-intake.page.html',
})
export class MaterialIntakePage {
  private readonly materialIntakeService = inject(MaterialIntakeService);
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);


  readonly materialIntakes = toSignal(this.materialIntakeService.getMaterialIntakes(), { initialValue: [] as any[] });
  readonly searchTerm = signal('');

  readonly filteredMaterialIntakes = computed(() => {
    const search = this.searchTerm().trim().toLowerCase();
    if (!search) return this.materialIntakes();
    return this.materialIntakes().filter((intake: any) =>
      intake.customerName.toLowerCase().includes(search) ||
      (intake.locationName || '').toLowerCase().includes(search)
    );
  });

  // openMaterialIntakeForm() {
  //   this.dialog.open(MaterialIntakeFormComponent, { width: '500px', maxWidth: '95vw', panelClass: 'material-intake-dialog' });
  // }

  openMaterialIntakeForm(): void {
    const dialogRef = this.dialog.open(MaterialIntakeFormComponent, {
      width: '600px',
      disableClose: true,
    });

    dialogRef.afterClosed().subscribe(result => {
      if (!result?.saved || result.isEdit || !result.id) {
        return;
      }

      this.router.navigate(['/app/mineral-processing'], {
        queryParams: {
          intakeId: result.id,
        },
      });
    });
  }

  openProcessingForm(intake: any) {
    if (!intake?.id) return;
    this.router.navigate(['/app/mineral-processing'], { queryParams: { intakeId: intake.id } });
  }

  editMaterialIntakeForm(materialIntake: any) {
    this.dialog.open(MaterialIntakeFormComponent, { width: '500px', maxWidth: '95vw', panelClass: 'material-intake-dialog', data: materialIntake });
  }

  canEditMaterialIntake(): boolean {
    return this.auth.isOwner();
  }
}
