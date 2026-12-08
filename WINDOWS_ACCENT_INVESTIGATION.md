# Investigación: sincronización del color de acento de Windows

Fecha: 2026-12-08  
Repositorio: https://github.com/aranita093/nowplaying  
Rama de referencia: `main`  
Commit base inspeccionado antes de añadir este documento: `c68e3fa8ceede08530326fc02e007c73823ca2f2`

## Objetivo

La aplicación extrae un color de la portada de la canción que se está reproduciendo y lo aplica al RGB del Logitech G203 y al color de acento de Windows. El problema pendiente es que el color de la barra de tareas y, en ocasiones, otros consumidores del color de acento (por ejemplo Edge configurado para usar el color de Windows) quedan atrasados, aunque la extracción de la portada y algunas partes de Windows sí reciben el color nuevo.

## Arquitectura relevante

- `nowplaying.html`: interfaz/renderer; detecta cambios de canción, extrae el color de la portada y solicita los cambios.
- `overlay/main.js`: proceso principal Electron; gestiona el worker PowerShell persistente, cambios del Registro, notificaciones de Windows y escritura del color RGB.
- `overlay/preload.js`: puente IPC entre renderer y proceso principal.
- `overlay/rgb-sync.js`: sincronización RGB del dispositivo.
- `.github/workflows/build-overlay.yml`: genera el instalador de Windows cuando cambian archivos de `overlay/**`. Cambios solo en `nowplaying.html` no disparan ese build de Electron.

## Comportamiento y cambios que ya están aplicados

1. **Extracción de color de portada**
   - La lógica de extracción de `nowplaying.html` fue integrada en el proyecto.
   - Se hicieron pruebas sintéticas de 12 casos (cian, azul/violeta, casi blanco, azul, negro/rojo, gris, verde/naranja, rosa/magenta/violeta, wrap de hue y azul sutil); todas pasaron.
   - El tiempo promedio reportado para extraer el color de una portada de 32×32 fue aproximadamente 0,101 ms.
   - Se añadió caché de colores de portada y precarga de la siguiente canción cuando hay datos de la cola disponibles.
   - Se protege la actualización para no aplicar resultados viejos si ya cambió la canción o la URL de portada.

2. **Worker de Windows**
   - Se usa un worker PowerShell persistente para evitar iniciar PowerShell desde cero en cada cambio.
   - Se agregó precalentamiento del worker al iniciar la aplicación cuando la opción de acento de Windows está habilitada.
   - El primer arranque puede tardar más que las solicitudes posteriores; se amplió el timeout de arranque en frío a 40 segundos y se mantiene 15 segundos cuando el worker ya está caliente.
   - Los logs registran duración, color, resultado de la notificación, intentos y errores.

3. **Registro de Windows**
   - Se escriben valores de acento relacionados con DWM, Explorer y Personalize, incluyendo `DWM\\AccentColor`, `DWM\\AccentColorMenu`, `DWM\\ColorPrevalence`, `Explorer\\Accent\\AccentPalette`, `StartColorMenu`, `AccentColorMenu` y `Themes\\Personalize\\ColorPrevalence`.
   - Se corrigió el orden de canales de `Explorer\\Accent\\AccentPalette` a RGBA (R,G,B,255 repetido), en vez del orden BGR anterior.
   - Se mantiene el formato ABGR que corresponde a los DWORD usados por DWM; no confundirlo con el orden RGBA del array AccentPalette.

4. **Notificaciones a Windows**
   - Se envía `WM_SETTINGCHANGE (0x001A)` con `ImmersiveColorSet` directamente a `Shell_TrayWnd` y también a `HWND_BROADCAST`.
   - Se añadieron reintentos de notificación directa a la barra de tareas, con pausas y timeout.
   - Se registran resultados y errores por separado. Si falla la notificación de taskbar, la operación informa fallo para permitir reintentos desde el renderer.
   - Importante: un resultado exitoso de `SendMessageTimeout` confirma que el mensaje recibió respuesta; **no demuestra que la barra de tareas o Edge hayan repintado visualmente el color**.

5. **Protección contra carreras**
   - El renderer usa identificadores de solicitud para impedir que una respuesta vieja sobrescriba el color de una canción más nueva.
   - La solicitud IPC lleva un identificador monotónico para evitar colisiones con solicitudes previas tras recargas.

6. **RGB**
   - El G203 recibe el color detectado mediante el mecanismo de sincronización existente.
   - No confundir un fallo de color de acento de Windows con el canal RGB: en las pruebas recientes el RGB confirmó el color correcto.

## Diagnóstico observado en la PC

Sistema observado: Windows 11, build 22631. El archivo `uxtheme.dll` consultado informó versión `10.0.22621.818`.

### Síntoma principal

- Los bordes de ventanas a veces cambian al color correcto.
- La barra de tareas puede conservar el color de la canción anterior y ponerse al día recién después de otro cambio de canción.
- Edge, configurado para usar el color de acento de Windows, también llegó a mostrar el color anterior. Esto sugiere que no es solamente un problema de repintado de la barra de tareas.
- Se han visto cambios atrasados incluso cuando el Registro ya contiene el color de la canción actual.
- El usuario confirmó finalmente que, tras cambiar de canción, el color volvió a mostrarse correctamente. Esto es una observación útil, pero no demuestra que el problema esté resuelto de forma permanente.

### Caso medido: Night Dancer

La extracción fue correcta:

- Canción: `NIGHT DANCER`
- Color detectado: `#FDD902`
- RGB enviado al G203: `#FDD902`
- Log de extracción: `kind: tono`, RGB `253,217,2`
- Log de escritura RGB: `storedDword: 0xFF02D9FD`
- Log de Windows Accent: `hex: #fdd902`, notificación taskbar y broadcast reportadas como exitosas.

En la lectura posterior del Registro se observó:

| Valor | Dato leído | Interpretación |
|---|---:|---|
| Explorer AccentPalette | `253,217,2,255` repetido | Amarillo `#FDD902`, correcto |
| Explorer StartColorMenu | `4278376957` = `0xFF02D9FD` | Amarillo `#FDD902`, correcto |
| Explorer AccentColorMenu | `4278376957` = `0xFF02D9FD` | Amarillo `#FDD902`, correcto |
| DWM AccentColorMenu | `4278376957` = `0xFF02D9FD` | Amarillo `#FDD902`, correcto |
| DWM AccentColor | `4292311040` = `0xFFD77800` | Azul predeterminado `#0078D7`, desactualizado |
| DWM ColorPrevalence | `1` | Activado |
| Personalize ColorPrevalence | `1` | Activado |

Esto muestra que, en esa lectura, las claves de Explorer y el valor DWM `AccentColorMenu` ya tenían amarillo, mientras que DWM `AccentColor` todavía contenía el azul predeterminado. No asumir que esta divergencia explica por sí sola todos los síntomas: hace falta determinar qué valores consume cada componente de Windows y en qué momento.

## Pruebas realizadas y resultados

### A. Escritura de Registro + WM_SETTINGCHANGE

- Se probó varias veces.
- Los logs registraron resultados de notificación exitosos (`taskbarResult: "1"`, `broadcastResult: "1"`).
- En varios casos la barra/Edge siguieron mostrando un color anterior.
- Conclusión: el éxito de la notificación no equivale a confirmación visual.

### B. Reintentos a Shell_TrayWnd

- Se implementaron reintentos directos a la ventana de la barra de tareas.
- Se mejoró el registro de errores y el estado de retorno.
- No hay evidencia suficiente de que los reintentos por sí solos resuelvan el problema.

### C. SHChangeNotify

- Se probó `SHChangeNotify(SHCNE_ASSOCCHANGED)`.
- No se observó que la barra ni Edge actualizaran inmediatamente el color.
- No repetirlo como solución principal sin una hipótesis nueva.

### D. AutoColorization

- El valor `HKCU\\Control Panel\\Desktop\\AutoColorization` estaba en `1`.
- Se cambió temporalmente a `0` y se envió `WM_SETTINGCHANGE`.
- El usuario confirmó que el problema seguía.
- Se restauró a `1`, su valor original.
- Conclusión: esta modificación no resolvió el problema; mantener el valor original.

### E. SetUserColorPreference (API interna)

- Se investigó una implementación de terceros que usa `GetUserColorPreference` y `SetUserColorPreference` de `uxtheme.dll` (en esa implementación, SetUserColorPreference se resuelve por ordinal 122).
- En una prueba, la función devolvió HRESULT 0, pero no se observó una actualización visual del taskbar.
- Una prueba previa con el color `#221C20` usó un valor COLORREF incorrecto (`0x00221C20` en vez de `0x00201C22`), por lo que no sirve como validación de esa ruta.
- Hubo otra prueba con `#73BAD3` usando el COLORREF correcto `0x00D3BA73`, sin que eso demostrara una actualización visual.
- Es una API interna/no documentada, dependiente de versión. No integrarla sin validar ABI, semántica, efectos y rollback.

### F. RefreshImmersiveColorPolicyState / RefreshImmersiveColorState

- Una búsqueda inicial hizo pensar que ambas funciones estaban disponibles en `uxtheme.dll`.
- La comprobación posterior con `GetProcAddress` por nombre devolvió puntero nulo para ambos nombres.
- La prueba de invocación falló antes de llamar a la función por recibir un puntero nulo.
- Se comprobó que existen exports en los ordinales 104 y 122, pero **no se estableció que esos ordinales correspondan a las funciones Refresh mencionadas**.
- **Ninguna de las dos funciones Refresh fue ejecutada.**
- No llamar a ordinales por suposición: identificar export, firma, calling convention y versión exacta primero.

### G. Último intento de alinear DWM AccentColor

- Se preparó un comando para cambiar DWM `AccentColor` al DWORD amarillo.
- La ejecución remota fue bloqueada porque PowerShell no respondió a tiempo; el sistema indicó que no se ejecutó nada.
- Por tanto, no afirmar que ese valor fue modificado por ese intento.

## Hipótesis abiertas para investigar

1. Windows mantiene estado/caché de color separado entre DWM, Explorer, el sistema de temas inmersivos y aplicaciones como Edge.
2. Algunas notificaciones llegan y son reconocidas, pero no provocan que todos los consumidores actualicen su estado.
3. El proceso equivalente a cambiar el color desde Configuración de Windows puede hacer más que escribir las claves y enviar `WM_SETTINGCHANGE`.
4. Puede haber diferencias entre el color usado para bordes DWM, el color de menús/inicio/taskbar y el color de acento consumido por aplicaciones.
5. Hay que revisar si la aplicación escribe todos los valores requeridos de forma coherente, y si el orden/timing de escritura y notificación es correcto.

Estas son hipótesis, no conclusiones demostradas.

## Instrucciones de seguridad y calidad para continuar

- No modificar ni publicar código hasta presentar una explicación técnica verificable y un plan de prueba.
- No invocar ordinales de `uxtheme.dll` sin demostrar que corresponden a la función exacta y conocer su firma para esta versión.
- No llamar funciones internas por nombre si `GetProcAddress` devuelve null.
- No reiniciar Explorer, cerrar sesión, reiniciar Windows ni cambiar configuraciones persistentes sin autorización explícita del usuario.
- No dejar cambios temporales en el Registro: guardar los valores originales y restaurarlos si una prueba controlada no funciona.
- Separar en logs: valor extraído, valor enviado, valores escritos, notificación recibida y evidencia visual. No etiquetar una notificación como éxito visual.
- Validar tanto taskbar como bordes de ventana y Edge; no dar por resuelto el problema si solo uno se actualiza.
- Verificar el build de Windows y la versión exacta de `uxtheme.dll` antes de usar referencias de ingeniería inversa.
- Mantener intacta la sincronización RGB del G203, que en los casos recientes sí recibió el color correcto.
- No tocar la extracción de color salvo que se encuentre evidencia reproducible de un error ahí.

---

# Prompt para Claude: investigar y resolver el color de acento atrasado

Actuá como ingeniero senior de Windows internals, Electron y PowerShell. Necesito que investigues a fondo un bug de mi proyecto NowPlaying, pero **no modifiques código todavía**.

Leé primero todo el repositorio y este documento. El problema es que la app extrae correctamente el color de la portada y lo escribe en varias claves del Registro, pero la barra de tareas y Edge a veces conservan el color de la canción anterior. Los bordes de las ventanas en ocasiones sí se actualizan. En algunos casos todo se pone al día recién después de cambiar otra vez de canción.

Datos clave:
- Windows 11 build 22631.
- `uxtheme.dll` versión `10.0.22621.818`.
- Caso reproducible observado: Night Dancer extrajo `#FDD902` correctamente. Explorer AccentPalette, StartColorMenu, Explorer AccentColorMenu y DWM AccentColorMenu tenían el amarillo correcto. Sin embargo, DWM AccentColor todavía tenía `0xFFD77800` (azul `#0078D7`).
- `WM_SETTINGCHANGE (ImmersiveColorSet)` a Shell_TrayWnd y HWND_BROADCAST devuelve respuesta, pero eso no garantiza repintado.
- AutoColorization se probó desactivándolo; no cambió nada y ya fue restaurado a 1.
- SHChangeNotify tampoco resolvió el problema.
- SetUserColorPreference interno fue investigado/probado parcialmente; no demostró resolverlo y es una API no documentada.
- Se mencionaron RefreshImmersiveColorPolicyState y RefreshImmersiveColorState, pero GetProcAddress por nombre devolvió null. No fueron ejecutadas. No asumir que ordinal 104 o 122 corresponde a ellas.
- El G203 recibe correctamente el color, así que no romper ni modificar el subsistema RGB.
- La documentación del proyecto detalla otras pruebas, logs y valores.

Tu trabajo:
1. Inspeccioná `nowplaying.html`, `overlay/main.js`, `overlay/preload.js`, `overlay/rgb-sync.js` y el workflow. Entendé exactamente qué escribe la app, en qué orden, qué notificaciones envía y cómo maneja reintentos/solicitudes obsoletas.
2. Buscá fuentes técnicas confiables y código de referencia verificable: documentación Microsoft, símbolos/exports, proyectos open source reconocidos, análisis de Windows internals y reportes reproducibles. Citá enlaces concretos y separá documentación oficial de ingeniería inversa.
3. Investigá el mecanismo real que usa Windows Settings al cambiar manualmente el color de acento. ¿Qué API, servicio, COM interface, evento o secuencia usa además de escribir el Registro? ¿Hay una forma soportada de invocar ese mismo mecanismo desde una app de escritorio?
4. Determiná qué claves consume cada subsistema: DWM/bordes, Explorer/taskbar/start, aplicaciones Win32 y apps Chromium/Electron. Explicá la divergencia observada entre DWM AccentColor y AccentColorMenu.
5. Verificá exactamente los exports de `uxtheme.dll` para build 22631 y versión 10.0.22621.818. No deduzcas nombres por ordinales. Si una función es interna, obtené firma, calling convention, parámetros, retorno y riesgos; explicá cómo se valida de manera reproducible.
6. Evaluá alternativas en orden de seguridad: API pública documentada, mecanismo soportado de Windows, notificación correcta, y solo al final APIs internas. Evitá soluciones que dependan de reiniciar Explorer o cerrar sesión.
7. Proponé un plan de pruebas mínimo, reversible y medible para confirmar la hipótesis. Debe probar colores distintos (amarillo, celeste, violeta y oscuro), y comprobar taskbar, bordes y Edge por separado.
8. Entregá un informe con: causa más probable, evidencia a favor/en contra, fuentes, alternativas descartadas, propuesta concreta, riesgos, y criterios de éxito/rollback.

Restricciones:
- No hagas commits, no edites archivos, no publiques releases ni ejecutes cambios en Windows.
- No uses ordinales sin verificar el mapeo exacto para esta build.
- No declares éxito por HRESULT, retorno de SendMessageTimeout o escritura de Registro: hace falta comprobar el color visual en cada consumidor.
- Si no encontrás una solución segura, decilo claramente y explicá qué evidencia faltaría.
- No inventes funciones, firmas ni resultados. Prefiero una investigación honesta y profunda a un parche especulativo.

Devolveme primero el informe de investigación y esperá aprobación antes de implementar.
