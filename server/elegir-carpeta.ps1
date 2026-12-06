# Descarga - dialogo moderno de Windows para elegir carpeta (el del Explorador),
# encima de Chrome. Lee TALARIA_INICIAL y TALARIA_TITULO; escribe la ruta elegida
# o nada si se cancela.
$ErrorActionPreference = 'Stop'
$codigo = @'
using System;
using System.Runtime.InteropServices;

public static class SelectorCarpeta {
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogRCW { }

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOpenDialog {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
        void SetOptions(uint fos); void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem item); void SetFolder(IShellItem item);
        void GetFolder(); void GetCurrentSelection();
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name); void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel(); void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(); void GetParent();
        void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem item);

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    public static string Elegir(string inicial, string titulo) {
        var dlg = (IFileOpenDialog)new FileOpenDialogRCW();
        dlg.SetOptions(0x20 | 0x40 | 0x800);       // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
        dlg.SetTitle(titulo);
        dlg.SetOkButtonLabel("Elegir esta carpeta");
        if (!String.IsNullOrEmpty(inicial) && System.IO.Directory.Exists(inicial)) {
            try { IShellItem it; SHCreateItemFromParsingName(inicial, IntPtr.Zero, typeof(IShellItem).GUID, out it); dlg.SetFolder(it); } catch { }
        }
        if (dlg.Show(GetForegroundWindow()) != 0) return "";
        IShellItem res; dlg.GetResult(out res);
        string ruta; res.GetDisplayName(0x80058000, out ruta);   // SIGDN_FILESYSPATH
        return ruta;
    }
}
'@
Add-Type -TypeDefinition $codigo -Language CSharp
$titulo = if ($env:TALARIA_TITULO) { $env:TALARIA_TITULO } else { 'Elegir carpeta' }
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[SelectorCarpeta]::Elegir($env:TALARIA_INICIAL, $titulo)
