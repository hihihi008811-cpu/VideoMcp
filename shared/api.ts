import type { AspectRatio } from './validation';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
}

export interface Project {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface Feature {
  label: string;
  phase: number;
  available: boolean;
}

export interface Status {
  configured: boolean;
  inviteRequired: boolean;
  features: Feature[];
  /** False until a render server has been approved and provisioned. */
  renderingEnabled: boolean;
}

export const FEATURES: Feature[] = [
  { label: 'Accounts and sign-in', phase: 1, available: true },
  { label: 'Projects', phase: 1, available: true },
  { label: 'Credit wallet, daily reset and price estimates', phase: 2, available: true },
  { label: 'Top-up by bank transfer, checked by an admin', phase: 3, available: true },
  { label: 'Claude connection (Remote MCP)', phase: 4, available: true },
  { label: 'Voice library and voice generator', phase: 5, available: true },
  { label: 'Video upload, transcripts and analysis', phase: 6, available: false },
  { label: 'Timeline editing and rendering', phase: 7, available: false },
  { label: 'AI video director', phase: 8, available: false },
];
