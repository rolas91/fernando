#!/usr/bin/env node

/**
 * Genera el AAB de Android para subirlo a Google Play.
 *
 * Pasos:
 *   1. Regenera el proyecto nativo (`expo prebuild --platform android --clean`),
 *      que aplica app.json (versionCode, google-services.json) y los plugins.
 *   2. Compila `bundleRelease` con Gradle.
 *   3. Copia el `.aab` a `dist/` y muestra su ruta.
 *
 * La llave de firma se lee de `~/.gradle/gradle.properties` (MYAPP_UPLOAD_*).
 * Sin esa configuracion el AAB sale firmado con la llave de debug, que Play no
 * acepta como release: por defecto el script se detiene y explica como
 * configurarla. `--allow-debug-signing` fuerza la compilacion igual.
 *
 * Uso: node scripts/build-aab.cjs [--no-prebuild] [--allow-debug-signing]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const skipPrebuild = args.includes('--no-prebuild');
const allowDebugSigning = args.includes('--allow-debug-signing');

function fail(message) {
  console.error(`\n[build:aab] ${message}\n`);
  process.exit(1);
}

function run(command, commandArgs, cwd) {
  const result = spawnSync(command, commandArgs, {
    cwd,
    stdio: 'inherit',
  });
  if (result.error) fail(`No se pudo ejecutar ${command}: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} ${commandArgs.join(' ')} termino con codigo ${result.status}`);
}

/** Propiedades de Gradle del usuario: ahi se define la llave de upload. */
function gradleProperties() {
  const home = process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle');
  const file = path.join(home, 'gradle.properties');
  if (!fs.existsSync(file)) return {};
  const properties = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (match) properties[match[1]] = match[2].trim();
  }
  return properties;
}

function checkSigning() {
  const properties = gradleProperties();
  const storeFile = properties.MYAPP_UPLOAD_STORE_FILE;
  if (!storeFile) {
    if (allowDebugSigning) {
      console.warn('[build:aab] Sin llave de release: el AAB sale firmado con la llave de debug. No sirve para Google Play.');
      return;
    }
    fail([
      'Falta la llave de firma de release.',
      '',
      '1) Genera el keystore de upload:',
      '   keytool -genkeypair -v -keystore upload-keystore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload',
      '',
      '2) Define la llave en ' + path.join(process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle'), 'gradle.properties'),
      '   (fuera del repositorio):',
      '   MYAPP_UPLOAD_STORE_FILE=<ruta absoluta al .jks>',
      '   MYAPP_UPLOAD_STORE_PASSWORD=<contrasena>',
      '   MYAPP_UPLOAD_KEY_ALIAS=upload',
      '   MYAPP_UPLOAD_KEY_PASSWORD=<contrasena>',
      '',
      'Usa --allow-debug-signing solo para pruebas locales.',
    ].join('\n'));
  }
  const resolved = path.isAbsolute(storeFile) ? storeFile : path.resolve(process.cwd(), storeFile);
  if (!fs.existsSync(resolved)) fail(`El keystore configurado no existe: ${resolved}`);
  console.log(`[build:aab] Llave de release: ${resolved}`);
}

function prebuild() {
  if (skipPrebuild) {
    console.log('[build:aab] Se omite el prebuild (--no-prebuild).');
    return;
  }
  console.log('[build:aab] Regenerando el proyecto nativo...');
  stopGradleDaemons();
  run(process.execPath, [path.join(root, 'node_modules', 'expo', 'bin', 'cli'), 'prebuild', '--platform', 'android', '--clean'], root);
}

/**
 * Detiene los daemons de Gradle antes de borrar `android/`.
 *
 * En Windows el daemon mantiene abiertos los ficheros de `android/app/build`
 * (por ejemplo la cache de lint), y `expo prebuild --clean` falla entonces con
 * EBUSY y deja el proyecto nativo a medias.
 */
function stopGradleDaemons() {
  const androidDir = path.join(root, 'android');
  const wrapper = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  if (!fs.existsSync(path.join(androidDir, wrapper))) return;
  const result = spawnSync(process.platform === 'win32' ? 'cmd.exe' : wrapper, process.platform === 'win32' ? ['/d', '/s', '/c', 'gradlew.bat', '--stop'] : ['--stop'], {
    cwd: androidDir,
    stdio: 'ignore',
  });
  if (result.status === 0) console.log('[build:aab] Daemons de Gradle detenidos.');
}

function gradle() {
  const androidDir = path.join(root, 'android');
  if (!fs.existsSync(androidDir)) fail('No existe la carpeta android/. Ejecuta primero: npm run android:prebuild');
  if (process.platform === 'win32') {
    run('cmd.exe', ['/d', '/s', '/c', 'gradlew.bat', 'bundleRelease'], androidDir);
  } else {
    run('./gradlew', ['bundleRelease'], androidDir);
  }
}

function collect() {
  const source = path.join(root, 'android', 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab');
  if (!fs.existsSync(source)) fail(`No se encontro el AAB en ${source}`);
  const targetDir = path.join(root, 'dist');
  fs.mkdirSync(targetDir, { recursive: true });
  const target = path.join(targetDir, 'app-release.aab');
  fs.copyFileSync(source, target);
  const size = (fs.statSync(target).size / (1024 * 1024)).toFixed(1);
  console.log(`\n[build:aab] AAB listo: ${target} (${size} MB)`);
  verifySignature(target);
  console.log('[build:aab] Subelo en Google Play Console > Produccion > Crear version nueva.');
}

/** Confirma con que llave quedo firmado el paquete (upload vs debug). */
function verifySignature(aab) {
  const result = spawnSync('keytool', ['-printcert', '-jarfile', aab], { encoding: 'utf8' });
  if (result.error) {
    console.warn('[build:aab] No se pudo verificar la firma (keytool no disponible).');
    return;
  }
  const out = result.stdout || '';
  const owner = out.match(/Owner:\s*(.+)/)?.[1]?.trim();
  const sha1 = out.match(/SHA1:\s*([0-9A-F:]+)/)?.[1];
  if (!owner) {
    console.warn('[build:aab] No se pudo leer el firmante del AAB.');
    return;
  }
  console.log(`[build:aab] Firmante: ${owner}`);
  if (sha1) console.log(`[build:aab] SHA-1: ${sha1}`);
  if (/CN=Android Debug/i.test(owner)) {
    console.warn('[build:aab] OJO: el paquete esta firmado con la llave de DEBUG. Google Play lo va a rechazar.');
    console.warn('[build:aab] Configura MYAPP_UPLOAD_* en ~/.gradle/gradle.properties y vuelve a compilar.');
  }
}

checkSigning();
prebuild();
gradle();
collect();
