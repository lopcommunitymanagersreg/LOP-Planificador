# Traslado de Video Downloader — 6 de noviembre de 2026

Destino independiente: `F:\07 LOP Video Downloader`.

Copia original conservada: `E:\Rayn\17 LOP Planificador\backups\VideoDownloader-original-2026-11-06`. Se verificaron por SHA256 los 46 archivos al copiar, antes de modificar el destino. La carpeta preexistente `00 Descargas` del destino se conservó intacta. No se borró el respaldo.

## Cambios

- Se separó el código fuente de Video Downloader sin modificar su host, lógica de descarga, interfaz ni identidad pública de la extensión.
- Instalador con rutas relativas a su archivo y detección configurable de yt-dlp, FFmpeg y FFprobe. Documentación sin rutas de otro usuario.
- Pruebas locales independientes de una instalación anterior; pruebas de integración separadas, con instalación seleccionable mediante `PALITO_INSTALL_DIR` y sin fijar una versión única de FFmpeg.
- Repositorio Git propio con rama `main`, README, exclusiones de medios, herramientas, configuración e historial, y un workflow de pruebas locales en Windows. Sin remoto ni publicación.
- Planificador ejecuta explícitamente sus ocho suites, evitando incluir pruebas de respaldos u otros proyectos. Su prueba de interfaz usa el modo headless actual, limpieza asíncrona de temporales y muestra stderr cuando falla el navegador.

## Verificaciones finales

| Proyecto | Verificación | Resultado |
| --- | --- | --- |
| Video Downloader | `npm test` | Cinco suites aprobadas: URL, background, progreso, manifiesto y ciclo de trabajos |
| Video Downloader | Manifiesto de la extensión instalada | Aprobado, ID `ibefehhdmpmeoapnbgoclelopjddiebg` conservado |
| Video Downloader | `npm run test:integration` | Protocolo Native Messaging real y 15 perfiles offline aprobados |
| Video Downloader | Herramientas definitivas | yt-dlp 2026.10.26; FFmpeg/FFprobe 9.0.2 essentials |
| Planificador | `npm test` | Ocho suites aprobadas, cero fallos y cero omisiones |
| Planificador | `npm run build` | Compilación Vite aprobada |

Chrome y Edge instalados finalizaron sin devolver el DOM en modo headless. La prueba final de interfaz se completó con Chrome Headless Shell oficial, descargado en `tmp\browser` (excluido de Git). Para repetirla:

```powershell
$env:LOP_TEST_BROWSER = Join-Path $PWD 'tmp\browser\chrome-headless-shell-win64\chrome-headless-shell.exe'
npm.cmd test
```

El entorno actual tiene Node 18.12.1; las pruebas y la compilación indicadas aprobaron con esa versión. Planificador declara Node >=20; se conserva ese requisito del proyecto.

El auxiliar se instaló para el usuario actual en `%LOCALAPPDATA%\Programs\LaOficinaDePalitoVideoDownloader`, con registro HKCU para Chrome y Brave. Historial en `%LOCALAPPDATA%\LaOficinaDePalitoVideoDownloader`. Las herramientas portátiles están en `F:\07 LOP Video Downloader\tools\bin` y no se incluyen en Git. No se modificaron datos de Planificador ni se publicaron contenidos.

Queda sin verificar la interacción manual del popup y el selector de carpetas en perfiles reales de Chrome/Brave, y una descarga completa de un video real. Las pruebas de ciclo usan archivos TXT y procesos simulados; las de yt-dlp usan metadatos sintéticos sin transferir medios. No se afirma haber realizado esas comprobaciones manuales.
