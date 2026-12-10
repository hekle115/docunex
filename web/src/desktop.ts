/** Funciones que la ventana de escritorio (Electron) ofrece a la web. En el navegador no existen. */
export interface DesktopBridge {
  pickFolder(current?: string): Promise<string | null>;
  openPath(path: string): Promise<void>;
  getAutoStart(): Promise<boolean>;
  setAutoStart(on: boolean): Promise<void>;
  getShare?(): Promise<ShareInfo | null>;
  setShare?(action: 'on' | 'off' | 'rotate'): Promise<{ info?: ShareInfo; error?: string }>;
}
export interface ShareInfo {
  supported: boolean; enabled: boolean; active: boolean;
  computer: string; ips: string[]; share: string; user: string;
  password: string | null; folder: string | null; at: string | null; warnings: string[];
}
declare global { interface Window { docuord?: DesktopBridge } }
export const desktop = (): DesktopBridge | undefined => window.docuord;
