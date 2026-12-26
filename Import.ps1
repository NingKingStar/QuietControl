Add-Type -TypeDefinition @"
using System;
using System.Reflection;
using System.Runtime.InteropServices;
public class ImportUia : ITypeLibImporterNotifySink {
    public void ReportEvent(ImporterEventKind k,int n,string m) {}
    public Assembly ResolveRef(object lib) { return null; }
    [DllImport("oleaut32.dll",CharSet=CharSet.Unicode,PreserveSig=false)]
    static extern void LoadTypeLibEx(string file,int kind,[MarshalAs(UnmanagedType.Interface)] out object lib);
    public static void Build(string input,string output) {
        object lib;
        LoadTypeLibEx(input,2,out lib);
        var assembly = new TypeLibConverter().ConvertTypeLibToAssembly(lib,output,TypeLibImporterFlags.None,new ImportUia(),null,null,"NativeUIA",null);
        assembly.Save(System.IO.Path.GetFileName(output));
    }
}
"@
[ImportUia]::Build("$env:windir\System32\UIAutomationCore.dll","$PSScriptRoot\Interop.UIA.dll")
