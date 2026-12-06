# Descarga - muestra un archivo en el Explorador, abre una carpeta o reproduce un
# archivo con su programa, y trae esa ventana al frente.
# El motor corre en segundo plano (lo arranca Chrome) y Windows no deja que un
# proceso de fondo ponga ventanas delante: sin esto el Explorador se abria detras
# de Chrome y parecia que el boton no hacia nada. Una pulsacion de Alt libera ese
# bloqueo y AllowSetForegroundWindow cede el permiso a la ventana que se abre.
# Lee TALARIA_ACCION (seleccionar | carpeta | reproducir) y TALARIA_RUTA.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Primerplano {
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    public static void Ceder() {
        keybd_event(0x12, 0, 0, UIntPtr.Zero);     // Alt abajo
        keybd_event(0x12, 0, 2, UIntPtr.Zero);     // Alt arriba
        AllowSetForegroundWindow(-1);              // ASFW_ANY
    }
    // Lo mismo que "Mostrar en carpeta" de Chrome: reutiliza la ventana si ya esta
    // abierta y, a diferencia de explorer /select, no pierde la seleccion al abrir en frio.
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHParseDisplayName(string name, IntPtr bc, out IntPtr pidl, uint sfgao, out uint psfgao);
    [DllImport("shell32.dll")] static extern int SHOpenFolderAndSelectItems(IntPtr pidl, uint cidl, IntPtr apidl, uint flags);
    [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);
    public static bool Seleccionar(string ruta) {
        IntPtr pidl; uint o;
        if (SHParseDisplayName(ruta, IntPtr.Zero, out pidl, 0, out o) != 0) return false;
        int r = SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0);
        CoTaskMemFree(pidl);
        return r == 0;
    }
}
'@
$ruta = $env:TALARIA_RUTA
if (-not $ruta) { exit 1 }
[Primerplano]::Ceder()
switch ($env:TALARIA_ACCION) {
  'seleccionar' { if (-not [Primerplano]::Seleccionar($ruta)) { Start-Process -FilePath 'explorer.exe' -ArgumentList "/select,`"$ruta`"" } }
  'carpeta'     { Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$ruta`"" }
  'reproducir'  { Invoke-Item -LiteralPath $ruta }
}
