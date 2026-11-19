import { Component, inject } from '@angular/core';
import { AppState } from '../../services/app-state.service';

@Component({
  selector: 'app-flyer',
  templateUrl: './flyer.component.html',
  styleUrl: './flyer.component.css',
})
export class FlyerComponent {
  protected readonly state = inject(AppState);
}
