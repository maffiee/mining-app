
import { Injectable, inject } from '@angular/core';
import { ToastController } from '@ionic/angular/standalone';

@Injectable({
  providedIn: 'root',
})
export class ToastService {
  private toastController = inject(ToastController);

  async success(message: string): Promise<void> {
    await this.show(message, 'success');
  }

  async error(message: string): Promise<void> {
    await this.show(message, 'danger');
  }

  async danger(message: string): Promise<void> {
    await this.show(message, 'danger');
  }

  async warning(message: string): Promise<void> {
    await this.show(message, 'warning');
  }

  async info(message: string): Promise<void> {
    await this.show(message, 'primary');
  }

  private async show(
    message: string,
    color: 'success' | 'danger' | 'warning' | 'primary'
  ): Promise<void> {
    const toast = await this.toastController.create({
      message,
      color,
      duration: 2500,
      position: 'bottom',
      buttons: [
        {
          icon: 'close-outline',
          role: 'cancel',
        },
      ],
    });

    await toast.present();
  }
}
