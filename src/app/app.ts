import { Component, OnInit, inject } from '@angular/core';
import { AppState } from './services/app-state.service';
import { RegistrationComponent } from './components/registration/registration.component';
import { HomeComponent } from './components/home/home.component';
import { PaymentModalComponent } from './components/payment-modal/payment-modal.component';
import { PhotoModalComponent } from './components/photo-modal/photo-modal.component';
import { FlyerComponent } from './components/flyer/flyer.component';

@Component({
  selector: 'app-root',
  imports: [RegistrationComponent, HomeComponent, PaymentModalComponent, PhotoModalComponent, FlyerComponent],
  templateUrl: './app.html',
})
export class App implements OnInit {
  protected readonly state = inject(AppState);

  ngOnInit() {
    this.state.init();
  }
}
