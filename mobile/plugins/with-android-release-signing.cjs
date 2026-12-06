const { withAppBuildGradle } = require('expo/config-plugins');

/**
 * Firma de release para Android.
 *
 * El proyecto nativo generado por Expo firma el release con la llave de debug
 * (`signingConfig signingConfigs.debug`), que Play no acepta como release real.
 * Este plugin agrega un `signingConfig release` que lee de las propiedades de
 * Gradle (`~/.gradle/gradle.properties`):
 *
 *   MYAPP_UPLOAD_STORE_FILE=C:/ruta/upload-keystore.jks
 *   MYAPP_UPLOAD_STORE_PASSWORD=...
 *   MYAPP_UPLOAD_KEY_ALIAS=upload
 *   MYAPP_UPLOAD_KEY_PASSWORD=...
 *
 * La llave nunca entra al repositorio y el plugin sobrevive a
 * `expo prebuild --clean`, a diferencia de editar `android/app/build.gradle` a mano.
 */

const releaseSigningConfig = `
        release {
            // Llave de upload de Play. Se define en ~/.gradle/gradle.properties
            // (fuera del repositorio) con el prefijo MYAPP_UPLOAD_*.
            if (project.hasProperty('MYAPP_UPLOAD_STORE_FILE')) {
                storeFile file(MYAPP_UPLOAD_STORE_FILE)
                storePassword MYAPP_UPLOAD_STORE_PASSWORD
                keyAlias MYAPP_UPLOAD_KEY_ALIAS
                keyPassword MYAPP_UPLOAD_KEY_PASSWORD
            }
        }`;

const uploadConfigured = "project.hasProperty('MYAPP_UPLOAD_STORE_FILE')";

/** Inserta el bloque `release` dentro de `signingConfigs { }`. */
function addReleaseSigningConfig(contents) {
  if (contents.includes('MYAPP_UPLOAD_STORE_FILE')) return contents;
  const anchor = contents.indexOf('signingConfigs {');
  if (anchor === -1) throw new Error('No se encontro el bloque signingConfigs en app/build.gradle');
  const insertAt = anchor + 'signingConfigs {'.length;
  return `${contents.slice(0, insertAt)}${releaseSigningConfig}${contents.slice(insertAt)}`;
}

/** El buildType `release` usa la llave de upload cuando esta configurada. */
function useReleaseSigningConfig(contents) {
  const buildTypes = contents.indexOf('buildTypes {');
  if (buildTypes === -1) throw new Error('No se encontro el bloque buildTypes en app/build.gradle');
  const release = contents.indexOf('release {', buildTypes);
  if (release === -1) throw new Error('No se encontro el buildType release en app/build.gradle');
  const current = 'signingConfig signingConfigs.debug';
  const at = contents.indexOf(current, release);
  if (at === -1) return contents;
  const replacement = `signingConfig ${uploadConfigured} ? signingConfigs.release : signingConfigs.debug`;
  return `${contents.slice(0, at)}${replacement}${contents.slice(at + current.length)}`;
}

module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (config) => {
    const gradle = config.modResults;
    if (gradle.language !== 'groovy') {
      throw new Error('La firma de release para Android requiere un build.gradle en Groovy');
    }
    gradle.contents = useReleaseSigningConfig(addReleaseSigningConfig(gradle.contents));
    return config;
  });
};
