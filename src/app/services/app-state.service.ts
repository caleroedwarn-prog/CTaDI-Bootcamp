import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ApiService, Participant, RegisterResponse, TOKEN_KEY } from './api.service';
import { Step, Track, TrackOption } from '../models/participant.model';

const FEE = 3000;

/**
 * Central signal-based store for the registration flow.
 * Components read state and call actions; all API calls live here.
 */
@Injectable({ providedIn: 'root' })
export class AppState {
  private api = inject(ApiService);
  private destroyRef = inject(DestroyRef);

  readonly fee = FEE;
  readonly tracks: TrackOption[] = [
    { value: 'C/C++', name: 'C / C++', badge: 'C++', desc: 'C and C++ programming' },
    { value: 'Python', name: 'Python', badge: 'Py', desc: 'Python programming' },
    { value: 'Python/C++', name: 'Python / C++', badge: 'Py·C++', desc: 'Combined programming track' },
  ];

  // Registration form
  fullName = '';
  username = '';
  email = '';
  phone = '';

  // Session / navigation
  step = signal<Step>('register');
  participant = signal<Participant | null>(null);
  loading = signal(false);
  error = signal('');

  // Payment
  selectedTrack = signal<Track>('C/C++');
  paymentOpen = signal(false);
  paymentRef = signal('');
  paymentCheckoutUrl = signal<string | null>(null);
  paymentInstructions = signal('');
  paymentError = signal('');
  paymentPolling = signal(false);
  providerName = signal('mock');
  isMockProvider = signal(false);
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  // Photo / flyer
  photoOpen = signal(false);
  photoFile: File | null = null;
  photoPreview = signal('');
  photoError = signal('');
  photoUploading = signal(false);
  flyerPhotoUrl = signal('');
  flyerVisible = signal(false);

  constructor() {
    this.destroyRef.onDestroy(() => this.stopPolling());
  }

  /** Called once by the root component on startup. */
  init() {
    this.api.config.subscribe({
      next: (config) => {
        this.isMockProvider.set(config.isMock);
        this.providerName.set(config.provider);
      },
      error: () => {},
    });

    if (this.api.token) {
      this.api.me().subscribe({
        next: (res) => {
          this.participant.set(res.participant);
          if (res.participant?.registration?.track) {
            this.selectedTrack.set(res.participant.registration.track);
          }
          this.step.set('home');
          if (res.participant?.payment?.status === 'PENDING' && res.participant.payment.reference) {
            this.resumePayment(res.participant.payment.reference);
          }
          this.loadExistingFlyer();
        },
        error: () => localStorage.removeItem(TOKEN_KEY),
      });
    }
  }

  private loadExistingFlyer() {
    this.api.myFlyer().subscribe({
      next: (res) => {
        if (res.photoUrl) {
          this.flyerPhotoUrl.set(ApiService.asset(res.photoUrl));
          this.flyerVisible.set(true);
        }
      },
      error: () => {},
    });
  }

  // ---------------------------------------------------------- register ---
  submitRegistration() {
    this.error.set('');
    if (!this.fullName.trim() || !this.username.trim() || !this.email.trim() || !this.phone.trim()) {
      this.error.set('Please complete all four fields.');
      return;
    }
    this.loading.set(true);
    this.api
      .register({
        fullName: this.fullName.trim(),
        username: this.username.trim(),
        email: this.email.trim(),
        phone: this.phone.trim(),
      })
      .subscribe({
        next: (res: RegisterResponse) => {
          localStorage.setItem(TOKEN_KEY, res.token);
          this.participant.set(res.participant);
          if (res.participant?.registration?.track) {
            this.selectedTrack.set(res.participant.registration.track);
          }
          this.step.set('home');
          this.loading.set(false);
          window.scrollTo({ top: 0 });
        },
        error: (err) => {
          this.error.set(
            err.error?.error ||
              (err.status === 0
                ? 'Cannot reach the server. Make sure the backend is running on port 4000.'
                : 'Registration failed. Please try again.'),
          );
          this.loading.set(false);
        },
      });
  }

  // ------------------------------------------------------------- track ---
  chooseTrack(track: Track) {
    this.selectedTrack.set(track);
    if (this.participant()?.registration?.status === 'PENDING') {
      this.api.setTrack(track).subscribe({
        next: (res) => this.participant.set(res.participant),
        error: () => {},
      });
    }
  }

  // ------------------------------------------------------------ payment --
  pay() {
    this.paymentError.set('');
    this.paymentOpen.set(true);
    this.paymentCheckoutUrl.set(null);
    this.paymentInstructions.set('Initiating secure payment…');
    this.loading.set(true);
    this.api.initiatePayment().subscribe({
      next: (res) => {
        this.loading.set(false);
        this.paymentRef.set(res.reference);
        this.paymentInstructions.set(res.instructions || '');
        if (res.checkoutUrl) {
          this.paymentCheckoutUrl.set(res.checkoutUrl);
          window.open(res.checkoutUrl, '_blank', 'noopener');
        }
        this.startPolling(res.reference);
      },
      error: (err) => {
        this.loading.set(false);
        this.paymentError.set(err.error?.error || 'Could not initiate payment.');
      },
    });
  }

  private resumePayment(reference: string) {
    this.paymentRef.set(reference);
    this.paymentOpen.set(true);
    this.startPolling(reference);
  }

  private startPolling(reference: string) {
    this.stopPolling();
    this.paymentPolling.set(true);
    // Fapshi allows max 6 status requests/minute per transaction — poll slower.
    const interval = this.providerName() === 'fapshi' ? 12000 : 4000;
    let attempts = 0;
    this.pollTimer = setInterval(() => {
      attempts++;
      this.api.paymentStatus(reference).subscribe({
        next: (res) => {
          if (res.status === 'SUCCESS') {
            this.onPaymentSuccess();
          } else if (res.status === 'FAILED') {
            this.stopPolling();
            this.paymentError.set('Payment failed or expired. Please try again.');
          }
        },
        error: () => {},
      });
      if (attempts > 60) {
        this.stopPolling();
        this.paymentInstructions.set('Still waiting for confirmation. The payment may take a moment — check again shortly.');
      }
    }, interval);
  }

  private stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.paymentPolling.set(false);
  }

  checkPaymentNow() {
    const ref = this.paymentRef();
    if (!ref) return;
    this.api.paymentStatus(ref).subscribe({
      next: (res) => {
        if (res.status === 'SUCCESS') this.onPaymentSuccess();
        else if (res.status === 'FAILED') this.paymentError.set('Payment failed or expired.');
        else this.paymentInstructions.set('Payment is still pending confirmation from your mobile money provider.');
      },
    });
  }

  // Dev-mode only: simulate provider approval (PAYMENT_PROVIDER=mock)
  devConfirmPayment() {
    this.api.devConfirm().subscribe({
      next: (res) => {
        if (res.status === 'SUCCESS') this.onPaymentSuccess();
      },
      error: () => this.paymentError.set('Dev confirmation unavailable.'),
    });
  }

  private onPaymentSuccess() {
    this.stopPolling();
    this.paymentOpen.set(false);
    this.api.me().subscribe((res) => this.participant.set(res.participant));
    this.photoOpen.set(true);
  }

  closePayment() {
    this.paymentOpen.set(false);
    this.stopPolling();
  }

  // --------------------------------------------------------- photo/flyer -
  onPhotoSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] || null;
    this.photoError.set('');
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.photoError.set('Please choose an image file.');
      return;
    }
    this.photoFile = file;
    const reader = new FileReader();
    reader.onload = () => this.photoPreview.set(String(reader.result));
    reader.readAsDataURL(file);
  }

  createFlyer() {
    if (!this.photoFile) {
      this.photoError.set('Please upload your picture first.');
      return;
    }
    this.photoUploading.set(true);
    this.photoError.set('');
    this.api.uploadFlyerPhoto(this.photoFile).subscribe({
      next: (res) => {
        this.photoUploading.set(false);
        this.photoOpen.set(false);
        this.flyerPhotoUrl.set(ApiService.asset(res.photoUrl));
        this.flyerVisible.set(true);
        setTimeout(() => document.getElementById('flyerSection')?.scrollIntoView({ behavior: 'smooth' }), 100);
      },
      error: (err) => {
        this.photoUploading.set(false);
        this.photoError.set(err.error?.error || 'Upload failed. Please try again.');
      },
    });
  }

  openPhotoModal() {
    this.photoError.set('');
    this.photoOpen.set(true);
  }

  downloadFlyer() {
    const photoUrl = this.flyerPhotoUrl();
    const name = this.participant()?.fullName || 'Participant';
    if (!photoUrl) return;

    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1350;
    const c = canvas.getContext('2d')!;

    const grad = c.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, '#0a0a0a');
    grad.addColorStop(0.55, '#1a1a1a');
    grad.addColorStop(1, '#3a1500');
    c.fillStyle = grad;
    c.fillRect(0, 0, 1080, 1350);

    c.fillStyle = '#ff6a00';
    c.fillRect(0, 0, 1080, 14);

    c.textAlign = 'center';
    c.fillStyle = '#ffb066';
    c.font = 'bold 30px Arial';
    c.fillText('CTaDI • EXTRAORDINARY YOUTHS INITIATIVE', 540, 90);

    c.fillStyle = '#ffffff';
    c.font = 'bold 112px Arial';
    c.fillText('SoftSkills', 540, 235);
    c.font = 'bold 38px Arial';
    c.fillText('CTaDI SOFTSKILL BOOTCAMP', 540, 310);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      c.save();
      c.beginPath();
      c.arc(540, 545, 155, 0, Math.PI * 2);
      c.clip();
      const scale = Math.max(310 / img.width, 310 / img.height);
      c.drawImage(img, 540 - (img.width * scale) / 2, 545 - (img.height * scale) / 2, img.width * scale, img.height * scale);
      c.restore();
      c.strokeStyle = '#ff6a00';
      c.lineWidth = 6;
      c.beginPath();
      c.arc(540, 545, 158, 0, Math.PI * 2);
      c.stroke();

      c.fillStyle = '#ffb066';
      c.font = 'bold 30px Arial';
      c.fillText('PARTICIPANT', 540, 790);
      c.fillStyle = '#ffffff';
      c.font = 'bold 62px Arial';
      const text = name.toUpperCase();
      while (c.measureText(text).width > 900 && parseInt(c.font.match(/\d+/)?.[0] || '62', 10) > 34) {
        c.font = `bold ${parseInt(c.font.match(/\d+/)?.[0] || '62', 10) - 2}px Arial`;
      }
      c.fillText(text, 540, 885);

      c.font = 'bold 51px Arial';
      c.fillText("I'LL BE ATTENDING!", 540, 1010);
      c.font = '36px Arial';
      c.fillText('CTaDI SOFTSKILL BOOTCAMP', 540, 1075);
      c.fillStyle = '#ffd9b8';
      c.font = '28px Arial';
      c.fillText('6 WEEKS • 100+ CHALLENGES • HACKATHONS', 540, 1150);
      c.fillStyle = '#ff6a00';
      c.font = 'bold 30px Arial';
      c.fillText('✓ REGISTRATION VERIFIED', 540, 1260);

      const a = document.createElement('a');
      a.download = 'CTaDI-SoftSkill-Bootcamp-Flyer.png';
      a.href = canvas.toDataURL('image/png');
      a.click();
    };
    img.onerror = () => this.photoError.set('Could not prepare the flyer image. Please try another photo.');
    img.src = photoUrl;
  }

  signOut() {
    this.stopPolling();
    localStorage.removeItem(TOKEN_KEY);
    this.participant.set(null);
    this.step.set('register');
    this.flyerVisible.set(false);
    this.flyerPhotoUrl.set('');
  }
}