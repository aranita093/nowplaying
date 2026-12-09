# NowPlaying RGB v3 — prueba de Windows

Esta rama reúne la versión RGB v3 que corrige la sincronización del Logitech G203 LIGHTSYNC, junto con el diagnóstico del color de acento de Windows.

## Compilación

La workflow de GitHub Actions compila en Windows x64:
- El puente nativo de Windows Dynamic Lighting.
- El paquete MSIX firmado con un certificado temporal de prueba.
- Un instalador EXE que importa el certificado de prueba en el almacén Trusted People del equipo y luego instala el MSIX.

El EXE solicita elevación de administrador porque Windows requiere confiar en el certificado de firma del paquete de prueba. El certificado es específico de esa compilación y se entrega como archivo separado en el artefacto de Actions.

## Instalación de prueba

1. Descargá el artefacto `NowPlaying-RGB-v3-Installer` de la ejecución de GitHub Actions.
2. Ejecutá `NowPlaying-RGB-v3-Setup-*.exe` y aceptá el aviso de UAC.
3. Al abrir la ventana RGB Sync, seguí el aviso de prioridad: Configuración > Personalización > Iluminación dinámica > Control de iluminación en segundo plano; colocá NowPlaying primero.

La firma es de prueba, no un certificado comercial. Esta compilación está destinada a pruebas controladas y no es un instalador de distribución pública.
