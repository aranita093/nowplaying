# Now Playing

Aplicación nativa de Windows para mostrar el estado de reproducción de Spotify.

## RGB Sync — Logitech G203 LIGHTSYNC

La sincronización RGB usa los valores locales de Windows Dynamic Lighting en:

`HKCU\Software\Microsoft\Lighting\Devices`

La app detecta la entrada del G203 en tiempo de ejecución mediante sus identificadores de modelo y las relaciones Plug and Play. No guarda identificadores únicos del equipo.

- Canciones normales: color dominante de la portada.
- “You're Under Arrest”: alternancia rojo/azul.
- Pausa: rojo fijo.
- Al cerrar la app: Windows recupera su configuración habitual de iluminación.

El controlador mantiene una única sesión de PowerShell durante la ejecución para evitar crear un proceso por cada cambio de color.

## Desarrollo

Desde `overlay/`:

```powershell
npm install
npm start
npm run dist
```

La prueba de RGB se puede abrir desde el menú de la bandeja: **RGB Sync — prueba de color**.

[executed on device: LaMaleducada (42bacefe-17ab-4d76-a394-8d120db4259d)]