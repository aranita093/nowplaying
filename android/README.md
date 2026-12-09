# NowPlaying Island (Android)

Aplicación Android independiente de la versión de Windows.

## Funciones
- Mini barra flotante compacta.
- Portada del tema y título.
- Fondo teñido con el color dominante de la portada.
- Consulta Spotify Web API para reflejar reproducción de otros dispositivos Spotify Connect, como una TV.
- OAuth Authorization Code + PKCE; no contiene Client Secret.

## Primer inicio
1. En Spotify Developer Dashboard, abrí la app existente de NowPlaying.
2. En Redirect URIs agregá exactamente: `nowplayingisland://callback`
3. Guardá los cambios.
4. Instalá la app, concedé el permiso de superposición, tocá **Conectar Spotify** y autorizá el acceso.
5. Tocá **Activar mini barra**.

La app solicita únicamente `user-read-playback-state`. No controla la reproducción.

## Compilación
JDK 17 + Android SDK; ejecutar `gradle assembleDebug` desde esta carpeta.
GitHub Actions compila automáticamente en la rama `android-island`.

## Notas
- Consulta el estado cada 5 segundos mientras el servicio está activo.
- Descarga la portada solo cuando cambia su URL.
- La versión Windows y sus archivos no se modifican.
