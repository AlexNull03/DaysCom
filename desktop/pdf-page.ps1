param([Parameter(Mandatory=$true)][string]$InputPdf,[Parameter(Mandatory=$true)][string]$OutputPng)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null=[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapEncoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$methods=[System.WindowsRuntimeSystemExtensions].GetMethods()
$asTask=$methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$action=$methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Resolve-Operation($op,$type) {
  $asTask.MakeGenericMethod($type).Invoke($null,@($op)).GetAwaiter().GetResult()
}
$file=Resolve-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($InputPdf)) ([Windows.Storage.StorageFile])
$pdf=Resolve-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
if ($pdf.PageCount -ne 1) {throw 'Expected a single PDF page'}
$page=$pdf.GetPage(0)
$media=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
try {
  $opts=[Windows.Data.Pdf.PdfPageRenderOptions]::new()
  $opts.BitmapEncoderId=[Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId
  $ratio=1400/[Math]::Max(1,[Math]::Max($page.Size.Width,$page.Size.Height))
  $opts.DestinationWidth=[uint32][Math]::Max(1,[Math]::Round($page.Size.Width*$ratio))
  $opts.DestinationHeight=[uint32][Math]::Max(1,[Math]::Round($page.Size.Height*$ratio))
  $action.Invoke($null,@($page.RenderToStreamAsync($media,$opts))).GetAwaiter().GetResult()
  $media.Seek(0)
  $source=[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($media)
  $out=[IO.File]::Open($OutputPng,[IO.FileMode]::CreateNew)
  try { $source.CopyTo($out) } finally { $out.Dispose() }
} finally { $media.Dispose();$page.Dispose() }
