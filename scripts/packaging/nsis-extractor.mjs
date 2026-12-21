import fs from 'node:fs';
import path from 'node:path';

const NSIS_SIGNATURE = Buffer.from([
  0xef, 0xbe, 0xad, 0xde,
  0x4e, 0x75, 0x6c, 0x6c, 0x73, 0x6f, 0x66, 0x74, 0x49, 0x6e, 0x73, 0x74,
]);

function computeCrc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function extractVerifiedUninstaller(UninstallerReader, installerStubPath, uninstallerOutPath) {
  await UninstallerReader.exec(installerStubPath, uninstallerOutPath);
  const data = fs.readFileSync(uninstallerOutPath);
  const sigIndex = data.indexOf(NSIS_SIGNATURE);
  const cleanupAndThrow = reason => {
    fs.rmSync(uninstallerOutPath, { force: true });
    throw new Error(`Verified NSIS uninstaller extraction failed: ${reason}`);
  };
  if (data.length < 520 || data[0] !== 0x4d || data[1] !== 0x5a) {
    cleanupAndThrow('invalid PE header');
  }
  if (sigIndex < 516 || sigIndex + 24 > data.length) {
    cleanupAndThrow('missing NSIS overlay signature');
  }
  const flags = data.readUInt32LE(sigIndex - 4);
  if ((flags & 1) === 0) {
    cleanupAndThrow(`unexpected NSIS flags 0x${flags.toString(16)}`);
  }
  const archiveLength = data.readUInt32LE(sigIndex + 20);
  const overlayLength = data.length - (sigIndex - 4);
  if (overlayLength !== archiveLength) {
    cleanupAndThrow(`overlay length ${overlayLength} !== header archive length ${archiveLength}`);
  }
  const storedCrc = data.readUInt32LE(data.length - 4);
  const computedCrc = computeCrc32(data.subarray(512, data.length - 4));
  if (storedCrc !== computedCrc) {
    cleanupAndThrow(`CRC32 mismatch (stored=0x${storedCrc.toString(16)}, computed=0x${computedCrc.toString(16)})`);
  }
}

// Extract the uninstaller payload directly from the compiled NSIS stub using
// electron-builder's built-in UninstallerReader (with CRC32 verification)
// instead of executing an unsigned temporary stub .exe, which desktop AV
// software (e.g. QQPCRTP / Defender heuristic scanning) can stall or abort.
export function enableDirectUninstallerExtraction(requireTool, expectedStubPath, expectedUninstallerPath) {
  const nsisRuntime = requireTool('app-builder-lib/out/targets/nsis/nsisUtil.js');
  const wineRuntime = requireTool('app-builder-lib/out/wine.js');
  if (typeof nsisRuntime?.UninstallerReader?.exec !== 'function' || typeof wineRuntime?.execWine !== 'function') {
    throw new Error('Unsupported electron-builder NSIS uninstaller extraction layout');
  }
  const resolvedStub = path.resolve(expectedStubPath);
  const originalExecWine = wineRuntime.execWine;
  wineRuntime.execWine = async (file, file64 = null, appArgs = [], options = {}) => {
    if (
      process.platform === 'win32' &&
      file64 == null &&
      Array.isArray(appArgs) &&
      appArgs.length === 0 &&
      path.resolve(file) === resolvedStub
    ) {
      await extractVerifiedUninstaller(nsisRuntime.UninstallerReader, file, expectedUninstallerPath);
      return '';
    }
    return originalExecWine(file, file64, appArgs, options);
  };
}

export function prepareExtractor(root, toolRoot, sevenZipExe) {
  const source = path.join(toolRoot, 'node_modules/app-builder-lib/templates/nsis');
  const destination = path.join(root, 'artifacts/installer-nsis');
  if (path.dirname(destination) !== path.join(root, 'artifacts') || (fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink())) throw new Error('Invalid NSIS staging directory');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  const quote = file => '"' + file.replaceAll('$', '$$') + '"';
  let extractor = fs.readFileSync(path.join(source, 'include/extractAppPackage.nsh'), 'utf8');
  const start = extractor.indexOf('!macro decompress');
  const end = extractor.indexOf('!macroend', start) + '!macroend'.length;
  if (start < 0 || end < start) throw new Error('NSIS decompression macro missing');
  // Run the modern standalone extractor directly into the installation folder.
  // Avoid the legacy unzip DLL and the 7z plugin's temporary-directory copy.
  extractor = extractor.slice(0, start) + `!macro decompress
  File /oname=$PLUGINSDIR\\7za.exe ${quote(sevenZipExe)}
  DetailPrint "Extracting the independent runtime and application…"
  nsExec::ExecToLog '"$PLUGINSDIR\\7za.exe" x "$PLUGINSDIR\\app-$packageArch.\${COMPRESSION_METHOD}" -o"$INSTDIR" -y -bd -bb0'
  Pop $R0
  StrCmp $R0 "0" extractor_success
    MessageBox MB_OK|MB_ICONSTOP "Extraction failed (code $R0)." /SD IDOK
    SetErrorLevel 1
    Quit
  extractor_success:
!macroend` + extractor.slice(end);
  fs.writeFileSync(path.join(destination, 'include/extractAppPackage.nsh'), extractor);
  return destination;
}
