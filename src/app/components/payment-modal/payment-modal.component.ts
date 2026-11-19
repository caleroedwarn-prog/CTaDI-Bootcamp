import { Component, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { AppState } from '../../services/app-state.service';

@Component({
  selector: 'app-payment-modal',
  imports: [DecimalPipe],
  templateUrl: './payment-modal.component.html',
  styleUrl: './payment-modal.component.css',
})
export class PaymentModalComponent {
  protected readonly state = inject(AppState);
}
