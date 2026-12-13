// Only the server address is embedded. Prompt for the credential on every launch.
export function launcherUrl(endpoint: string) {
  if (!/^https?:\/\/[a-z0-9.\-\[\]:]+\/api\/orgs\/[0-9a-f]{24}\/connections\/sync$/i.test(endpoint)) return undefined;
  const lines = [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    'cd /d "%~dp0"',
    'if not exist "visitspan-sync.mjs" (echo Save visitspan-sync.mjs beside this launcher. & pause & exit /b 1)',
    'node -e "process.exit(Number(process.versions.node.split(\'.\')[0]) >= 22 ? 0 : 1)"',
    "if errorlevel 1 (echo Please install Node.js 22 or newer. & pause & exit /b 1)",
    "echo Visitspan folder sync. Keep this window open while uploading.",
    'powershell.exe -NoProfile -STA -Command "' + [
      "$ErrorActionPreference='Stop'",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$token=Read-Host 'Paste private connection token' -AsSecureString",
      "$picker=New-Object System.Windows.Forms.FolderBrowserDialog",
      "$picker.Description='Choose a dedicated export folder. All MP4 and MOV clips in it will be sent to Visitspan.'",
      "if ($picker.ShowDialog() -ne 'OK') {exit 1}",
      "$env:VISITSPAN_TOKEN=[System.Net.NetworkCredential]::new('', $token).Password.Trim()",
      "node ./visitspan-sync.mjs '" + endpoint + "' $picker.SelectedPath",
      "exit $LASTEXITCODE",
    ].join("; ") + '"',
    "pause",
  ];
  return "data:application/octet-stream;charset=utf-8," + encodeURIComponent(lines.join("\r\n") + "\r\n");
}
