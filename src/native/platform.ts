/* ── Native Platform Detection & Android Player Intent Plugin Bridge ── */

import { Capacitor, registerPlugin } from '@capacitor/core';

export interface OpenAceStreamOptions {
  cid: string;
}

export interface OpenExternalPlayerOptions {
  url: string;
  title?: string;
  mimeType?: string;
  preferredPlayer?: string;
}

export interface NativePlayerLaunchResult {
  ok: boolean;
  launched?: string;
  error?: string;
}

export interface InstalledPlayersInfo {
  aceStream: boolean;
  vlc: boolean;
  mxPlayer: boolean;
}

export interface SaveTextFileOptions {
  filename: string;
  content: string;
  mimeType?: string;
}

export interface SaveTextFileResult {
  ok: boolean;
  filename?: string;
  location?: string;
  error?: string;
}

export interface AceDeckPlayerPlugin {
  openAceStream(options: OpenAceStreamOptions): Promise<NativePlayerLaunchResult>;
  openExternalPlayer(options: OpenExternalPlayerOptions): Promise<NativePlayerLaunchResult>;
  checkInstalledPlayers(): Promise<InstalledPlayersInfo>;
  launchAceStreamApp(): Promise<NativePlayerLaunchResult>;
  saveTextFile(options: SaveTextFileOptions): Promise<SaveTextFileResult>;
}

export const AceDeckPlayer = registerPlugin<AceDeckPlayerPlugin>('AceDeckPlayer');

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}
