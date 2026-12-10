/** Funciones que la ventana de escritorio (Electron) ofrece a la web. En el navegador no existen. */
export interface DesktopBridge {
  pickFolder(current?: string): Promise<string | null>;
  openPath(path: string): Promise<void>;
  getAutoStart(): Promise<boolean>;
  setAutoStart(on: boolean): Promise<void>;
}
declare global { interface Window { legajo?: DesktopBridge } }
export const desktop = (): DesktopBridge | undefined => window.legajo;
