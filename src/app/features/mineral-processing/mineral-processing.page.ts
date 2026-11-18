import { Component, computed, inject, signal, OnInit, OnDestroy } from '@angular/core';
import { IonContent } from '@ionic/angular/standalone';
import { FormsModule } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { toSignal } from '@angular/core/rxjs-interop';
import { DecimalPipe, DatePipe, CommonModule } from '@angular/common';
import { MineralProcessingService } from './mineral-processing-service';
import { MineralProcessingFormComponent } from './mineral-processing-form/mineral-processing-form.component';
import { MineralProcessing } from './mineral-processing.model';
import { AuthService } from '../../core/services/auth.service';
import { Router, ActivatedRoute } from '@angular/router';
import { ToastService} from "../../core/services/toast";
import { MaterialIntakeService} from "../material-intake/material-intake.service";
import {Subscription} from "rxjs";


@Component({
  selector: 'app-mineral-processing-list',
  standalone: true,
  imports: [IonContent, FormsModule, DecimalPipe, DatePipe, CommonModule],
  templateUrl: './mineral-processing.page.html',
})
export class MineralProcessingPage implements  OnInit, OnDestroy {
  private readonly service = inject(MineralProcessingService);
  private readonly dialog = inject(MatDialog);
  private readonly authService = inject(AuthService); //
  private readonly router = inject(Router); //
  private readonly toast = inject(ToastService); //
  private readonly route = inject(ActivatedRoute)
  private readonly materialIntakeService = inject(MaterialIntakeService);

  private querySub?: Subscription;
  private modalOpen = false;
  private handledId: string | null = null;

  readonly records = toSignal(this.service.getAll(), { initialValue: [] as MineralProcessing[] });
  readonly searchTerm = signal('');
  readonly isOwner = this.authService.isOwner; // <-- ADD, expose to template

  readonly filteredRecords = computed(() => {
    const search = this.searchTerm().trim().toLowerCase();
    if (!search) return this.records();
    return this.records().filter((record) =>
      record.customerName.toLowerCase().includes(search) ||
      (record.locationName || '').toLowerCase().includes(search) ||
      (record.outputs || []).some((o: any) => o.mineralName.toLowerCase().includes(search))
    );
  });

  ngOnInit() {
    this.querySub = this.route.queryParamMap.subscribe(paramas => {
      const intakeId = paramas.get('intakeId');
      if (!intakeId || intakeId === this.handledId || this.modalOpen) return;
      this.handledId = intakeId;
      this.openProcessingForIntake(intakeId);

    })
  }

  ngOnDestroy(): void { this.querySub?.unsubscribe(); }

  private clearParam(): void {
    this.handledId = null;
    this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
  }

  private async openProcessingForIntake(intakeId: string): Promise<void> {
    try {
      const intake = await this.materialIntakeService.getById(intakeId);
      if (!intake) { this.toast.error('Intake not found.'); this.clearParam(); return; }
      if ((intake as any).status !== 'pending') {
        this.toast.error('This intake has already been processed.');
        this.clearParam(); return;
      }
      this.modalOpen = true;
      const ref = this.dialog.open(MineralProcessingFormComponent, {
        width: '750px', maxWidth: '95vw',
        data: { intakeId: intake.id, intake }
      });
      ref.afterClosed().subscribe((result: any) => {
        this.modalOpen = false;
        //this.clearParam();
        const processingId = result?.processingId?.id || result.id;
        if (result?.saved && !result.isEdit && processingId) {
          this.toast.success('Processing completed. Opening settlement form...');
          this.router.navigate(['/app/customer-settlement'], {
            queryParams: {
              processingId,
            },
          });
        }
      });
    } catch (e) {
      this.toast.error('Unable to load intake.');
      this.clearParam();
    }
  }


  // openAddProcessing(): void {
  //   this.dialog.open(MineralProcessingFormComponent, {
  //     width: '750px',
  //     maxWidth: '95vw',
  //     data: null
  //   });
  // }
  openMineralProcessingForm(): void {
    const dialogRef = this.dialog.open(MineralProcessingFormComponent, {
      width: '750px', maxWidth: '95vw', disableClose: true,
    });

    dialogRef.afterClosed().subscribe(result => {
      if (!result?.saved || result.isEdit || !result.id) {
        return;
      }

      this.router.navigate(['/app/customer-settlement'], {
        queryParams: {
          processingId: result.id,
        },
      });
    });
  }

  openEditProcessing(record: MineralProcessing): void {
    // extra guard: double-check owner in TS too
    if (!this.isOwner()) return;
    this.dialog.open(MineralProcessingFormComponent, {
      width: '750px',
      maxWidth: '95vw',
      data: { record }
    });
  }
}
