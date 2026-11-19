import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface Participant {
  id: string;
  fullName: string;
  username: string;
  email: string;
  phone: string;
  registration: {
    id: string;
    track: 'C/C++' | 'Python' | 'Python/C++';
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

const API = environment.apiUrl;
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
    return this.http.get<{ provider: string; isMock: boolean }>(`${API}/config`);
  }

  register(body: { fullName: string; username: string; email: string; phone: string }) {
    return this.http.post<RegisterResponse>(`${API}/auth/register`, body);
  }

  me() {
    return this.http.get<{ participant: Participant }>(`${API}/me`, { headers: this.headers() });
  }

  setTrack(track: string) {
    return this.http.put<{ participant: Participant }>(`${API}/me/track`, { track }, { headers: this.headers() });
  }

  initiatePayment() {
    return this.http.post<{
      reference: string;
      amount: number;
      currency: string;
      status: string;
      checkoutUrl: string | null;
      instructions: string;
    }>(`${API}/payments/initiate`, {}, { headers: this.headers() });
  }

  paymentStatus(reference: string) {
    return this.http.get<{ reference: string; status: string; amount: number; currency: string }>(
      `${API}/payments/${reference}`,
      { headers: this.headers() },
    );
  }

  devConfirm() {
    return this.http.post<{ status: string }>(`${API}/payments/dev-confirm`, {}, { headers: this.headers() });
  }

  uploadFlyerPhoto(file: File) {
    const form = new FormData();
    form.append('photo', file);
    return this.http.post<{ photoUrl: string }>(`${API}/flyers`, form, { headers: this.headers() });
  }

  myFlyer() {
    return this.http.get<{ photoUrl: string | null }>(`${API}/flyers/mine`, { headers: this.headers() });
  }

  /** Turn a backend-relative /uploads/... path into an absolute URL. */
  static asset(path: string | null | undefined): string {
    if (!path) return '';
    if (path.startsWith('http')) return path;
    const origin = environment.apiUrl.replace(/\/api\/?$/, '');
    return `${origin}${path}`;
  }
}
