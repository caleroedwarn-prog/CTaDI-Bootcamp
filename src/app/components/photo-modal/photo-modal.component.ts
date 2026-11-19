import { Component, inject } from '@angular/core';
import { AppState } from '../../services/app-state.service';

@Component({
  selector: 'app-photo-modal',
  templateUrl: './photo-modal.component.html',
  styleUrl: './photo-modal.component.css',
})
export class PhotoModalComponent {
  protected readonly state = inject(AppState);
}
