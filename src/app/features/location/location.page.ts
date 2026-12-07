import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonContent, IonHeader } from '@ionic/angular/standalone';
import { MatDialog } from '@angular/material/dialog';
import { LocationService, LocationModel } from './location.service';
import { LocationFormComponent } from './location-form/location-form.component';
import { ToastService } from 'src/app/core/services/toast';
import { AlertService } from 'src/app/core/services/alert';
import { SyncService } from 'src/app/core/services/sync.service';

@Component({
  selector: 'app-location',
  templateUrl: './location.page.html',
  standalone: true,
  imports: [IonHeader, IonContent, CommonModule, FormsModule]
})
export class LocationPage implements OnInit {
  private service = inject(LocationService);
  private dialog = inject(MatDialog);
  private readonly toast = inject(ToastService);
  private readonly alert = inject(AlertService);
  private readonly sync = inject(SyncService);

  locations: LocationModel[] = [];
  filteredLocations: LocationModel[] = [];
  searchTerm = '';
  loading = true;

  async ngOnInit() {
    // FIX: Sync first, then load from local. Was only loading local, so new tab was empty.
    if (navigator.onLine) {
      await this.sync.syncCollection('locations').catch(() => {});
    }
    await this.getAll();
  }

  async getAll() {
    this.loading = true;
    try {
      this.locations = await this.service.getAll();
      this.filteredLocations = [...this.locations];
    } catch (e) { console.error(e); }
    this.loading = false;
  }

  filterLocations() {
    const term = this.searchTerm.toLowerCase().trim();
    if (!term) { this.filteredLocations = [...this.locations]; return; }
    this.filteredLocations = this.locations.filter(l => l.name.toLowerCase().includes(term));
  }

  openForm() {
    const ref = this.dialog.open(LocationFormComponent, { width: '450px', data: null });
    ref.afterClosed().subscribe(r => { if(r?.reload) this.getAll(); });
  }

  editForm(loc: LocationModel) {
    const ref = this.dialog.open(LocationFormComponent, { width: '450px', data: { location: loc } });
    ref.afterClosed().subscribe(r => { if(r?.reload) this.getAll(); });
  }

  async toggleActive(loc: LocationModel) {
    try {
      await this.service.toggleActive(loc.id!, !(loc.isActive!==false));
      this.toast.success('Location status updated successfully');
      await this.getAll();
    } catch(e:any){
      await this.alert.info(e?.message ?? 'Unable to update location status.');
     }
  }

  async deleteLocation(id: string) {
  const confirmed = await this.alert.confirm(
    'Are you sure you want to delete this location? This cannot be undone.',
    'Delete location?',
    'Delete',
    'Cancel',
    'danger' // <- makes button red
  );
  if (!confirmed) return;

  try {
    await this.service.delete(id);
    this.toast.danger('Location deleted successfully');
    await this.getAll();
  } catch (e: any) {
    await this.alert.info(e?.message ?? 'Unable to delete location.', 'Error');
  }
}
}
