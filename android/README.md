# NowPlaying Island (Android)

Primera base Android independiente de la aplicación de Windows.

## Objetivo de producto
- Mini barra compacta y persistente en la parte superior.
- Portada pequeña a la izquierda.
- Un único renglón de texto (preferentemente título corto).
- Fondo teñido con el color dominante de la portada, manteniendo contraste legible.
- Sin RGB de periféricos, integración OBS, iluminación de Windows ni funciones de escritorio.

## Estado
- [x] Proyecto Android nativo con Kotlin.
- [x] Pantalla inicial y permiso de superposición.
- [x] Servicio de barra flotante compacto.
- [x] GitHub Actions para generar APK debug.
- [ ] OAuth de Spotify con Authorization Code + PKCE.
- [ ] Lectura de reproducción actual, incluyendo Spotify Connect.
- [ ] Portada real y extracción de color.
- [ ] Actualización de título y portada en la barra.
- [ ] Ajustes de batería, pausa y reinicio.

## Compilar localmente
Requiere JDK 17 y Android SDK:
`gradle assembleDebug`

El workflow de GitHub Actions compila el APK en cada push a `android-island`.
