# NowPlaying Island (Android)

Aplicación Android independiente de la versión de Windows.

## Fuentes de reproducción
- **Multimedia de Android**: activada por defecto. Lee las sesiones multimedia publicadas por otras apps (por ejemplo, YouTube Music y Apple Music), incluyendo título, estado y portada cuando la app la expone.
- **Spotify Connect**: opcional y desactivada por defecto. Consulta la reproducción de Spotify en otros dispositivos, como una TV, mediante Spotify Web API.

## Primer inicio
1. Concedé el permiso de superposición para mostrar la isla.
2. En la app, dejá activada **Multimedia de Android**.
3. Tocá **Habilitar acceso multimedia de Android** y habilitá NowPlaying Island en el ajuste de acceso a notificaciones.
4. Activá la mini barra.

Para consultar Spotify Connect, activá su opción y autorizá la cuenta de Spotify. En Spotify Developer Dashboard, la app debe tener esta Redirect URI: `nowplayingisland://callback`.

## Privacidad y batería
- El acceso multimedia de Android se usa para leer sesiones de reproducción activas; la app no almacena ni reenvía el contenido de las notificaciones.
- Spotify Connect permanece apagado hasta que el usuario lo habilite.
- La consulta se realiza cada 5 segundos mientras la isla está activa.
- La portada se procesa solo cuando cambia la canción/fuente.

## Compilación
JDK 17 + Android SDK; ejecutar `gradle assembleDebug` desde esta carpeta.
GitHub Actions compila automáticamente en la rama `android-island`.

La versión Windows y sus archivos no se modifican.
