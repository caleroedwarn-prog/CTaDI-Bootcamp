export type Step = 'register' | 'home';
export type Track = 'C/C++' | 'Python' | 'Python/C++';

export interface TrackOption {
  value: Track;
  name: string;
  badge: string;
  desc: string;
}
