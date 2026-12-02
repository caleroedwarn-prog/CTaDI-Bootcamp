import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { Track } from '../models/participant.model';

export interface MeResponse {
  participant: Participant;
}

export interface FlyerUploadResponse {
  photoUrl: string;
}

export interface PaymentStatusResponse {
  reference: string;
  status: string;
  amount: number;
  currency: string;
}

export interface Participant {
  id: string;
  fullName: string;
  username: string;
  email: string;
  phone: string;
  registration: {
    id: string;
    track: Track;
    status: 'PENDING' | 'COMPLETED';
    completedAt: string | null;
  } | null;
  payment: {
    id: string;
    reference: string;
    amount: number;
    currency: string;
    status: 'PENDING' | 'SUCCESS' | 'FAILED';
    providerTxId: string | null;
    createdAt: string;
    confirmedAt: string | null;
  } | null;
  verified: boolean;
}

export interface RegisterResponse {
  token: string;
  participant: Participant;
}

const api = environment.apiUrl;
export const TOKEN_KEY = 'ctadi_token';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);

  get token(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  }

  private headers(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  get config() {
    return this.http.get<{ provider: string; isMock: boolean }>(`${api}/config`);
  }

  register(body: { fullName: string; username: string; email: string; phone: string }): Observable<RegisterResponse> {
    return this.http.post<RegisterResponse>(`${api}/auth/register`, body);
  }

  me(): Observable<MeResponse> {
    return this.http.get<MeResponse>(`${api}/me`, { headers: this.headers() });
  }

  setTrack(track: Track): Observable<{ participant: Participant }> {
    return this.http.put<{ participant: Participant }>(`${api}/me/track`, { track }, { headers: this.headers() });
  }

  initiatePayment() {
    return this.http.post<{
      reference: string;
      amount: number;
      currency: string;
      status: string;
      checkoutUrl: string | null;
      instructions: string;
    }>(`${api}/payments/initiate`, {}, { headers: this.headers() });
  }

  paymentStatus(reference: string): Observable<PaymentStatusResponse> {
    return this.http.get<PaymentStatusResponse>(`${api}/payments/${reference}`, {
      headers: this.headers(),
    });
  }

  devConfirm() {
    return this.http.post<{ status: string }>(`${api}/payments/dev-confirm`, {}, { headers: this.headers() });
  }

  uploadFlyerPhoto(file: File): Observable<FlyerUploadResponse> {
    const form = new FormData();
    form.append('photo', file);
    return this.http.post<FlyerUploadResponse>(`${api}/flyers/upload`, form, { headers: this.headers() });
  }

  myFlyer() {
    return this.http.get<{ photoUrl: string | null }>(`${api}/flyers/mine`, { headers: this.headers() });
  }

  /** Turn a backend-relative /uploads/... path into an absolute URL. */
  static asset(path: string | null | undefined): string {
    if (!path) return '';
    if (path.startsWith('http')) return path;
    const origin = environment.apiUrl.replace(/\/api\/?$/, '');
    return `${origin}${path}`;
  }
}