import { Injectable, inject } from '@angular/core';
import { AlertController } from '@ionic/angular/standalone';

@Injectable({ providedIn: 'root' })
export class AlertService {
  private alertController = inject(AlertController);

  async confirm(
    message: string,
    header = 'Confirm Action',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    variant: 'default' | 'danger' = 'default'
  ): Promise<boolean> {
    const alert = await this.alertController.create({
      header,
      message,
      backdropDismiss: false,
      cssClass: variant === 'danger' ? 'custom-alert danger-alert' : 'custom-alert',
      buttons: [
        {
          text: cancelText,
          role: 'cancel',
          cssClass: 'alert-button-cancel',
        },
        {
          text: confirmText,
          role: 'confirm',
          cssClass: variant === 'danger' ? 'alert-button-delete' : 'alert-button-confirm',
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'confirm';
  }

  async info(message: string, header = 'Information'): Promise<void> {
    const alert = await this.alertController.create({
      header,
      message,
      cssClass: 'custom-alert info-alert',
      buttons: [
        { text: 'OK', role: 'confirm', cssClass: 'alert-button-confirm' },
      ],
    });
    await alert.present();
  }
}