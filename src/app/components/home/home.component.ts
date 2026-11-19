import { Component, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { AppState } from '../../services/app-state.service';

@Component({
  selector: 'app-home',
  imports: [DecimalPipe],
  templateUrl: './home.component.html',
  styleUrl: './home.component.css',
})
export class HomeComponent {
  protected readonly state = inject(AppState);
}
