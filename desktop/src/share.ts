// Compartir la carpeta caliente en la red de la oficina para que la copiadora escanee a ella (SMB).
// Necesita permisos de administrador: se pide con el aviso de Windows (UAC) y se hace con PowerShell.
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';

export interface ShareNames { share: string; user: string }
export const SHARE_NAMES: ShareNames = { share: 'DocuOrd', user: 'docuord-escaner' };
/** Nombres de cuando el programa se llamaba Docunex: las copiadoras ya configuradas siguen usándolos. */
export const LEGACY_SHARE_NAMES: ShareNames = { share: 'Docunex', user: 'docunex-escaner' };

export interface ShareState { enabled: boolean; folder: string; password: string; at: string; warnings: string[]; share?: string; user?: string }

/** Con qué nombres está (o estará) compartida: los guardados; un estado antiguo sin nombres es de Docunex. */
export function shareNames(st: ShareState | null): ShareNames {
  if (!st) return SHARE_NAMES;
  if (st.share && st.user) return { share: st.share, user: st.user };
  return LEGACY_SHARE_NAMES;
}
export interface ShareInfo {
  supported: boolean;
  enabled: boolean;
  active: boolean;          // la carpeta compartida existe ahora mismo en Windows
  computer: string;
  ips: string[];
  share: string;
  user: string;
  password: string | null;  // solo si la ventana tiene la sesión abierta
  folder: string | null;
  at: string | null;
  warnings: string[];
}

/** Contraseña que las copiadoras aceptan sin problemas: letras y números, sin caracteres que se confunden. */
export function scannerPassword(len = 14): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789'];
  const all = sets.join('');
  const chars = sets.map(s => s[randomInt(s.length)]);
  while (chars.length < len) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

export function lanIps(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      out.push(a.address);
    }
  }
  return out;
}

export function computerName(): string {
  return (process.env.COMPUTERNAME || hostname()).toUpperCase();
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Script que se ejecuta como administrador. Escribe el resultado en un JSON. */
export function shareScript(action: 'on' | 'off', folder: string, password: string, resultFile: string, names: ShareNames = SHARE_NAMES): string {
  return `
$ErrorActionPreference = 'Stop'
$Folder = ${psQuote(folder)}
$Password = ${psQuote(password)}
$ResultFile = ${psQuote(resultFile)}
$User = ${psQuote(names.user)}
$Share = ${psQuote(names.share)}
$Account = "$env:COMPUTERNAME\\$User"
$result = [ordered]@{ ok = $false; error = $null; warnings = @() }
try {
  if (${action === 'on' ? '$true' : '$false'}) {
    if (-not (Test-Path -LiteralPath $Folder)) { New-Item -ItemType Directory -Path $Folder -Force | Out-Null }
    $pw = ConvertTo-SecureString $Password -AsPlainText -Force
    if (Get-LocalUser -Name $User -ErrorAction SilentlyContinue) {
      Set-LocalUser -Name $User -Password $pw -PasswordNeverExpires $true -AccountNeverExpires
      Enable-LocalUser -Name $User
    } else {
      New-LocalUser -Name $User -Password $pw -PasswordNeverExpires -AccountNeverExpires -UserMayNotChangePassword -Description 'DocuOrd: escaneo desde la copiadora' | Out-Null
    }
    # Que no aparezca en la pantalla de inicio de Windows.
    $hide = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList'
    if (-not (Test-Path $hide)) { New-Item -Path $hide -Force | Out-Null }
    New-ItemProperty -Path $hide -Name $User -Value 0 -PropertyType DWord -Force | Out-Null

    $svc = Get-Service -Name LanmanServer
    if ($svc.StartType -eq 'Disabled') { Set-Service -Name LanmanServer -StartupType Automatic }
    if ($svc.Status -ne 'Running') { Start-Service -Name LanmanServer }

    $existing = Get-SmbShare -Name $Share -ErrorAction SilentlyContinue
    if ($existing -and $existing.Path.TrimEnd('\\') -ne $Folder.TrimEnd('\\')) { Remove-SmbShare -Name $Share -Force; $existing = $null }
    if ($existing) {
      Grant-SmbShareAccess -Name $Share -AccountName $Account -AccessRight Change -Force | Out-Null
    } else {
      New-SmbShare -Name $Share -Path $Folder -ChangeAccess $Account -Description 'DocuOrd: carpeta caliente para escanear' | Out-Null
    }
    & icacls.exe $Folder /grant "\${Account}:(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls no pudo dar permisos sobre la carpeta (código $LASTEXITCODE)" }

    # Compartir archivos e impresoras en el cortafuegos, solo para redes privadas y de dominio.
    Get-NetFirewallRule -Group '@FirewallAPI.dll,-28502' -ErrorAction SilentlyContinue |
      Where-Object { $_.Profile.ToString() -match 'Private|Domain|Any' } |
      Enable-NetFirewallRule

    $public = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory.ToString() -eq 'Public' })
    foreach ($p in $public) { $result.warnings += "La red «$($p.Name)» ($($p.InterfaceAlias)) está como pública: la copiadora no podrá entrar. Cámbiala a privada en Configuración → Red e Internet." }
  } else {
    if (Get-SmbShare -Name $Share -ErrorAction SilentlyContinue) { Remove-SmbShare -Name $Share -Force }
    if (Get-LocalUser -Name $User -ErrorAction SilentlyContinue) { Disable-LocalUser -Name $User }
    if (Test-Path -LiteralPath $Folder) { & icacls.exe $Folder /remove:g $Account | Out-Null }
  }
  $result.ok = $true
} catch {
  $result.error = $_.Exception.Message
}
$result | ConvertTo-Json | Set-Content -LiteralPath $ResultFile -Encoding UTF8
`;
}

function run(file: string, args: string[]): Promise<number> {
  return new Promise(resolve => {
    execFile(file, args, { windowsHide: true, timeout: 5 * 60_000 }, (err) => {
      resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0);
    });
  });
}

/** Ejecuta el script con el aviso de administrador. Devuelve null si el usuario dijo que no. */
export async function runElevated(action: 'on' | 'off', folder: string, password: string, names: ShareNames = SHARE_NAMES): Promise<{ ok: boolean; error: string | null; warnings: string[] } | null> {
  const id = `docuord-compartir-${process.pid}-${Date.now()}`;
  const script = path.join(tmpdir(), `${id}.ps1`);
  const resultFile = path.join(tmpdir(), `${id}.json`);
  // Con BOM, para que Windows PowerShell lea bien las rutas con acentos.
  writeFileSync(script, '﻿' + shareScript(action, folder, password, resultFile, names), 'utf8');
  try {
    const outer = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${psQuote(`-NoProfile -ExecutionPolicy Bypass -File "${script}"`)}`;
    const encoded = Buffer.from(outer, 'utf16le').toString('base64');
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]);
    if (!existsSync(resultFile)) return null;
    const r = JSON.parse(readFileSync(resultFile, 'utf8').replace(/^﻿/, '')) as { ok: boolean; error: string | null; warnings: string[] | string | null };
    const warnings = r.warnings == null ? [] : Array.isArray(r.warnings) ? r.warnings : [r.warnings];
    return { ok: !!r.ok, error: r.error ?? null, warnings };
  } finally {
    rmSync(script, { force: true });
    rmSync(resultFile, { force: true });
  }
}

/** ¿Existe ahora la carpeta compartida? `net share` no necesita permisos de administrador. */
export async function shareExists(name: string = SHARE_NAMES.share): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  return (await run('net.exe', ['share', name])) === 0;
}

export class ShareStore {
  constructor(private file: string) {}
  read(): ShareState | null {
    try { return JSON.parse(readFileSync(this.file, 'utf8')) as ShareState; } catch { return null; }
  }
  write(s: ShareState): void { writeFileSync(this.file, JSON.stringify(s, null, 2)); }
}
