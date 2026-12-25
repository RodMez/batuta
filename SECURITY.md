# Política de seguridad

## Versiones soportadas

Batuta está en desarrollo activo (Fase 1, MVP). Solo la rama `main` recibe correcciones de seguridad.

## Cómo reportar una vulnerabilidad

No abras un *issue* público para reportes de seguridad.

Utiliza **Private Vulnerability Reporting** en GitHub:

1. Ve a la pestaña **Security** del repositorio: `https://github.com/RodMez/batuta/security`.
2. Selecciona **Report a vulnerability** y describe el problema, los pasos de reproducción y el impacto esperado.

## Alcance y riesgos residuales conocidos

Antes de reportar o desplegar Batuta, ten en cuenta las limitaciones documentadas en los ADRs:

- **`AntigravityRunner` y `--sandbox` (ADR 021):** `--sandbox` restringe la ejecución de comandos de terminal en pruebas observadas, pero **no confina el sistema de archivos**. No ejecutes Batuta sobre repositorios cuyo árbol o entorno de usuario exponga secretos de producción legibles.
- **Uso personal de `agy` (ADR 021, enmienda 2026-12-24):** el runner invoca únicamente el binario oficial `agy` sin modificar para uso personal monousuario. No compartas sesiones ni extraigas tokens OAuth; para despliegues multiusuario o en VPS usa claves de API.
- **Redacción de salidas (ADR 023):** `salidaSegura` redacta patrones conocidos de secretos y trunca salidas persistidas como defensa *best-effort*; no sustituye el aislamiento de credenciales.
- **Rutas protegidas por defecto (ADR 024):** `.git*`, `.github/`, `batuta.yaml` y `.env*` se protegen por defecto y el diff se revalida antes y después de los gates.
- **Gates:** los comandos configurados en `gates` se ejecutan con entorno limpio más `entorno_gates`, y deben ser de solo lectura (`--check`, sin `--fix` ni `--write`).

## Qué incluir en un reporte

- Commit o versión afectada y sistema operativo (Windows/Linux).
- Configuración mínima (`batuta.yaml` sin secretos) y pasos para reproducir.
- Evidencia del impacto (salida saneada, sin claves, tokens ni archivos `.env`).
