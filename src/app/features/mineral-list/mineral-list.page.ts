import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonContent } from '@ionic/angular/standalone';
import { MatDialog } from '@angular/material/dialog';
import { MineralListService, Minerals } from './mineral-list.service';
import { MineralFormComponent } from './mineral-list-form/mineral-list-form.component';
import { ToastService } from 'src/app/core/services/toast';
import { AlertService } from 'src/app/core/services/alert';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-mineral-list',
  templateUrl: './mineral-list.page.html',
  styleUrls: ['./mineral-list.page.scss'],
  standalone: true,
  imports: [IonContent, CommonModule, FormsModule]
})
export class MineralListPage implements OnInit {
  private service = inject(MineralListService);
  private dialog = inject(MatDialog);
  private readonly toast = inject(ToastService);
  private readonly alert = inject(AlertService);
  private readonly sync = inject(SyncService);


  minerals: Minerals[] = [];
  filteredMinerals: Minerals[] = [];
  searchTerm = '';
  loading = true;

  async ngOnInit() {
    // FIX: Sync first, then load from local. Was only loading local, so new tab was empty.
    if (navigator.onLine) {
      await this.sync.syncCollection('minerals').catch(() => {});
      await this.sync.syncCollection('mineralList').catch(() => {});
    }
    await this.getAll();
  }

  async getAll() {
    this.loading = true;
    try {
      this.minerals = await this.service.getAll();
      this.filteredMinerals = [...this.minerals];
    } catch (e) {
      console.error(e);
    }
    this.loading = false;
  }

  filterMinerals() {
    const term = this.searchTerm.toLowerCase().trim();
    if (!term) {
      this.filteredMinerals = [...this.minerals];
      return;
    }
    this.filteredMinerals = this.minerals.filter(m =>
      m.name.toLowerCase().includes(term)
    );
  }

  openMineralForm() {
    const dialogRef = this.dialog.open(MineralFormComponent, {
      width: '450px',
      data: null
    });
    dialogRef.afterClosed().subscribe((result) => {
      if (result?.reload) this.getAll();
    });
  }

  editMineralForm(mineral: Minerals) {
    const dialogRef = this.dialog.open(MineralFormComponent, {
      width: '450px',
      data: { mineral }
    });
    dialogRef.afterClosed().subscribe((result) => {
      if (result?.reload) this.getAll();
    });
  }

  async toggleActive(mineral: Minerals) {
    try {
      const newStatus = !(mineral.isActive !== false);
      await this.service.toggleActive(mineral.id!, newStatus);
      this.toast.success('Mineral status updated successfully');
      await this.getAll();
    } catch (e: any) {
      await this.alert.info(e?.message ?? 'Unable to update mineral status.');
    }
  }

  async deleteMineral(id: string) {
  const confirmed = await this.alert.confirm(
    'Are you sure you want to delete this mineral? This cannot be undone.',
    'Delete mineral?',
    'Delete',
    'Cancel',
    'danger'
  );
  if (!confirmed) return;

  try {
    await this.service.deleteMineral(id);
    this.toast.danger('Mineral deleted successfully');
    await this.getAll();
  } catch (e: any) {
    await this.alert.info(e?.message ?? 'Unable to delete mineral.', 'Error');
  }
}
}
