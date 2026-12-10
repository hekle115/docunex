# DocuOrd — Document Management Platform

Gestor documental para despachos y empresas de cualquier sector en España, en dos ediciones con el mismo código:

- **Nube** (`server` + `web`): varias organizaciones, usuarios y roles, archivos cifrados e IA opcional.
- **Personal para Windows** (`desktop`): un solo usuario, sin cuentas ni nube ni IA. Base de datos integrada (PGlite),
  OCR de PDF escaneados y **carpeta caliente** (`Documentos\DocuOrd\Entrada`) para la copiadora, con copias de seguridad diarias.
  Una copia de la edición personal contiene la base de datos y los archivos: es la vía para pasar después a la nube.

Los documentos se clasifican solos en archivadores.

## Qué hace esta versión (MVP, fase 1)

- **Organizaciones** independientes (cada una solo ve lo suyo), con usuarios y roles: administrador, editor y solo lectura.
- **Archivadores** con plazo de conservación, palabras clave y opción «excluido de la IA». Admiten subcarpetas (hasta 4 niveles) y vienen creados según el tipo de organización: despacho de abogados, asesoría o gestoría, empresa general, inmobiliaria, administración de fincas, construcción, clínica, residencia de mayores, colegio, academia, taller mecánico, transporte, hostelería, comercio o asociación/ONG. Los archivadores que deben guardarse siempre (actas, expedientes académicos…) vienen con conservación indefinida. Al borrar uno con documentos, se mueven a otro archivador.
- **Asuntos o expedientes** (su nombre cambia según el tipo: obras, inmuebles, proyectos… y se puede personalizar), con acceso restringido a sus miembros. Un documento se asigna solo a un asunto si contiene su referencia o el nombre del cliente.
- **Subida** de varios archivos a la vez, con detección de duplicados. Los archivos se guardan **cifrados** (AES-256-GCM).
- **Clasificación mixta**:
  1. Lo aprendido de correcciones: si archivas a mano una factura de un emisor, las siguientes de ese NIF van solas al mismo sitio.
  2. Palabras clave de cada archivador.
  3. Solo si las reglas dudan, y la organización lo activa: Claude, con DNI, NIE, IBAN, teléfonos, correos y nombres ocultos. Nunca recibe lo que parezca de un archivador o asunto excluido.
  4. Si la seguridad es baja, el documento va a «Por confirmar» con su sugerencia.
- **Extracción de datos**: fecha, importe, número de factura y NIF/CIF.
- **Búsqueda** en el texto completo (PDF con texto y archivos de texto), con fragmento resaltado.
- **Aprobación**: borrador, revisión, aprobado o rechazado (con motivo). Todo queda en el historial.
- **Versiones** de cada documento.
- **Conservación**: fecha de conservación por archivador; no se puede borrar antes de esa fecha sin confirmarlo.
- **Registro de auditoría**: accesos, consultas, descargas, cambios y cada envío a la IA (modelo, caracteres y qué se ocultó).

Pendiente para las fases siguientes: lector de correo (IMAP / Microsoft 365 / Gmail), doble factor, almacenamiento S3 en la UE, plazos judiciales y exportación de datos.

## Puesta en marcha (desarrollo)

Requisitos: Node.js 22 y PostgreSQL 16.

```bash
npm install
createdb docuord                     # o usa la DATABASE_URL de .env.example
cp .env.example .env                # y rellena DOCUORD_STORAGE_KEY
npm run migrate
npm run dev:server                  # API en http://localhost:3000
npm run dev:web                     # web en http://localhost:5173
```

Abre la web, pulsa «Crea una cuenta» y elige despacho o empresa.

Para activar Claude, pon `ANTHROPIC_API_KEY` en `.env` y elige «Mixta» en Ajustes → Organización.

## Pruebas

```bash
createdb docuord_test
npm test
```

Las pruebas cubren la clasificación, el enmascarado, los permisos, el aislamiento entre organizaciones, el flujo de aprobación, las versiones y la conservación. La IA se sustituye por una falsa en las pruebas.

## Edición personal para Windows

```bash
npm run build:win    # desktop/release/DocuOrd-Setup-<versión>.exe
```

Se compila desde Linux sin Wine: electron-builder prepara la carpeta del programa, `resedit` pone el icono en el .exe
y `makensis` (paquete `nsis`) crea el instalador con `desktop/build/installer.nsi`. Se instala para el usuario, sin
permisos de administrador. El instalador no está firmado: Windows SmartScreen avisará la primera vez.

Para probarla en Linux: `node desktop/scripts/build.mjs --bundle-only` y luego `npx electron desktop/stage`.

## Producción

```bash
npm run build
NODE_ENV=production node server/dist/main.js
```

El servidor sirve la web ya compilada (`web/dist`). En producción `DOCUORD_STORAGE_KEY` es obligatoria y la cookie de sesión solo viaja por HTTPS.

## Estructura

- `server/`: API (Fastify, PostgreSQL)
  - `src/classify/`: reglas, enmascarado, campos y Claude
  - `src/ingest.ts`: entrada y clasificación de un documento
  - `src/routes/`: rutas
  - `migrations/`: esquema de la base de datos
- `web/`: aplicación React (Vite)
