# Desarrollo con Nx y compilaciones de CI

Los comandos originales npm start, npm run android, npm run ios y npm run web siguen disponibles en este repositorio. Desde el workspace con las carpetas hermanas frontend/backend/mobile, usa npm run dev:mobile, mobile:android, mobile:ios o mobile:web. Consulta backend/workspace/WORKSPACE.md para reconstruir esa carpeta de coordinación en otra máquina.

- npm run typecheck comprueba los tipos.
- npm run test:ci ejecuta las pruebas locales en serie, incluyendo las reglas de timesheets.
- npm run build:android y npm run build:ios usan EAS CLI 27.5.0 con el perfil production existente.
- npm run build:web exporta la variante web de Expo; no reemplaza la aplicación frontend principal y depende de que los módulos nativos utilizados tengan soporte web.
- npm run build:aab genera en local el AAB de Android para subirlo a Google Play (ver la sección siguiente).

## AAB de Android para Google Play (build local)

El build de Play se hace en local, sin EAS: Expo no interviene en la firma cuando se compila con Gradle directamente, por eso el proyecto nativo generado firma el release con la llave de debug y Play lo rechaza. El plugin `plugins/with-android-release-signing.cjs` resuelve esa parte y sobrevive a `expo prebuild --clean`.

1) Consigue la llave de upload. Importante: si la app ya está publicada en Google Play, **no** puedes generar una llave nueva con `keytool`: Play rechazaría el paquete porque la firma no coincide con la de la app publicada. Usa la misma llave con la que se publicó.

   - App publicada con EAS (caso normal, la llave la guarda Expo en la nube): descárgala con `eas credentials -p android` (opción *Download keystore*). Se guarda como `@cuenta__proyecto.jks` con su alias y contraseñas.
   - App nunca publicada: genera una con `keytool -genkeypair -v -keystore upload-keystore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload`.

   La llave nunca se versiona: guárdala en un gestor de contraseñas, junto con su SHA-1 y SHA-256, por si hay que reinscribirla en Play.

2) Configura la llave en `~/.gradle/gradle.properties` (fuera del repositorio):

```
MYAPP_UPLOAD_STORE_FILE=C:/ruta/absoluta/upload-keystore.jks
MYAPP_UPLOAD_STORE_PASSWORD=<contrasena>
MYAPP_UPLOAD_KEY_ALIAS=upload
MYAPP_UPLOAD_KEY_PASSWORD=<contrasena>
```

3) Genera el AAB:

```
npm run build:aab
```

El script regenera el proyecto nativo (`expo prebuild --platform android --clean`), compila `bundleRelease` y deja el paquete en `dist/app-release.aab`, listo para Google Play Console. Con `--no-prebuild` conserva el proyecto nativo actual y con `--allow-debug-signing` fuerza la compilación sin llave de release (solo pruebas locales).

Play exige un `versionCode` mayor en cada subida: está en `app.json` (`android.versionCode`) y debe incrementarse antes de cada release. El `versionName` sale de `version`.

El workflow Mobile CI valida main y sus PR sin acceder a cuentas de tiendas. EAS native build es un workflow manual de main. Selecciona android/ios/all y preview/production; genera compilaciones y espera su resultado, sin envío automático a las tiendas.

Crea el Environment mobile-release en GitHub y configura EXPO_TOKEN como Secret. Configura EAS_PROJECT_ID (UUID del proyecto) y EXPO_PUBLIC_API_URL como variables de ese Environment. Inicializa y prepara una vez el proyecto EAS y sus credenciales de firma con tu cuenta autorizada. El EAS_PROJECT_ID de CI se incorpora a la configuración sin reescribir app.json ni sus identificadores actuales.

Para Android, el archivo google-services.json indicado en app.json debe estar disponible para el build. Si lo administras como variable de archivo de EAS, utiliza GOOGLE_SERVICES_JSON en el entorno correspondiente; app.config.js acepta esa ruta y conserva la original cuando la variable no está definida. Los perfiles existentes de eas.json se mantienen. No subas tokens ni claves de firma a Git.

Un teléfono físico necesita una API accesible desde su red: localhost dentro del teléfono es el propio teléfono. Para desarrollo configura EXPO_PUBLIC_API_URL con la IP LAN del equipo, y para producción usa la URL HTTPS de tu API. Expo/EAS se gestiona separado del despliegue web/API con Docker Compose.
