<p align="center">
  <img src="./logo.jpg" width="112" alt="AETHERIS logo">
</p>

<h1 align="center">AETHERIS</h1>

<p align="center">
  <strong>Medical imaging, connected from acquisition to reviewed report.</strong><br>
  Self-hosted PACS · Native desktop viewer · Clinical workflow · Local AI
</p>

<p align="center">
  <a href="https://github.com/LQ-1123/AETHERIS/releases">Download</a>
  ·
  <a href="doc/releases/v1.0.0.md">Release notes</a>
  ·
  <a href="doc/api-reference.md">API reference</a>
  ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">

![Release](https://img.shields.io/badge/Release-v1.0.0-58b8c7)
![Rust](https://img.shields.io/badge/Rust-1.97%2B-e7e9eb?logo=rust&logoColor=white)
![Tauri](https://img.shields.io/badge/Tauri-2-58b8c7?logo=tauri&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-14%2B-336791?logo=postgresql&logoColor=white)
![DICOM](https://img.shields.io/badge/DICOM-DIMSE%20%7C%20DICOMweb-58b8c7)
![Platform](https://img.shields.io/badge/Desktop-Windows%20%7C%20macOS-e7e9eb)
![License](https://img.shields.io/badge/License-MIT-58b8c7)

</p>

[English](README.md) · [简体中文](README.zh-CN.md)

---

## Product at a glance

**AETHERIS** is a self-hosted medical imaging platform built around a Rust PACS core and shared Tauri/Web Viewer clients. It brings DICOM ingestion, durable storage, patient worklists, diagnostic visualization, exam requests, reporting, independent review, administration, and local AI into one institution-scoped system.

| Product surface | Delivered workflow |
| --- | --- |
| **PACS core** | DIMSE and DICOMweb ingestion, metadata indexing, durable object storage, authentication, audit, routing, lifecycle jobs, and clinical APIs |
| **Desktop viewer** | Patient worklist, local DICOM open, 2D reading, multi-series layouts, GPU oblique MPR, MIP/MinIP, volume rendering, measurement, annotation, masks, and local AI segmentation |
| **Clinical workspace** | Exam requests, study matching, separate QC and report windows, draft submission, returned-report review, and immutable signed versions |
| **Administration workspace** | A separate left-navigation workspace for devices, external PACS retrieval, observed peers, Router destinations and monitoring, transformation jobs, lifecycle governance, accounts, permissions, password-reset review, workload, and institution settings |

The platform keeps the Viewer focused on imaging while workflow state and permissions remain server-owned, auditable, and institution-scoped.

The distribution is split into three products. **AETHERIS Service** is the only owner of PostgreSQL, DICOM storage, accounts, permissions, reports, annotations, and audit data. **AETHERIS Viewer Remote** is the Tauri desktop client for Windows and macOS; it connects to the Service over HTTPS and does not include `pacsd`, PostgreSQL, `local-stack`, or database credentials. **AETHERIS Web Viewer** is the browser build deployed separately behind Nginx or another static web server and uses the same Service APIs. A separate **Local Edition** is retained for single-machine demos, offline review, and development; its local data is not automatically migrated to a Service deployment.

## Release v1.0.0

v1.0.0 is a controlled single-institution stable release. It includes the v0.6 clinical/reporting baseline, explicit production configuration checks, health/readiness probes, reproducible DCMTK interoperability acceptance, migration coverage through `0045`, Viewer keyboard preferences and PNG capture, and documented backup/recovery/rollback procedures. The release gate uses synthetic data and DCMTK; it does not claim real-hospital device, regulatory, clinical, signed-package, or notarization acceptance.

| Deliverable | Status |
| --- | --- | --- |
| Source, migrations, APIs, permissions, engineering checks, and DCMTK simulation | Complete; see [v1.0.0 release notes](doc/releases/v1.0.0.md) |
| Linux Docker Service-only stack | Configuration and deployment runbook are present; build and site-specific TLS/backup validation remain deployment gates |
| macOS Apple Silicon Remote Viewer DMG | `1.0.0` DMG generated locally and verified with `hdiutil`/SHA-256 (`78e458da7b1e592c9e92a2478689a73fc035da1080c289dc0fcd2aa2262c021d`); not signed, notarized, or uploaded as a Release asset |
| Windows x64 Remote Viewer | Manual [GitHub Actions workflow](.github/workflows/build-windows-remote.yml) is configured; it has not yet been run in GitHub Actions |
| Windows Local Edition all-in-one installer | Legacy/manual workflow remains available, but it is not the Remote product |
| Target-platform signatures, notarization, clean-machine install/upgrade, and clinical/device acceptance | Must be completed by the release/deployment environment before formal distribution |

Phase 1 must still run alongside the hospital core PACS; it is not a replacement or the sole formal diagnostic system.

## Clinical workflow

<p align="center">
  <img src="doc/diagrams/readme/clinical-workflow.svg" width="100%" alt="AETHERIS clinical workflow from exam request to reviewed report">
</p>

The same study identity follows the workflow end to end: request creation, image receipt or matching, diagnostic review, report drafting, submission, review, signing, request completion, and workload accounting.

### Worklist and exam requests

The patient worklist is the desktop entry point. It provides server-side pagination and sorting plus combined filters for patient, date, modality, body part, report state, and source institution. Double-clicking a study opens its complete study/series context in the Viewer.

Exam requests support both operational sequences:

- Create the request first, receive the images later, then manually match the study.
- Create a request directly from an existing study; patient and Study data are resolved by the server.

Requests carry modality, body part, exam type, clinical indication, appointment information, linked study, and a traceable state from pending execution through completion.

<table>
  <tr>
    <td width="50%"><img src="doc/screenshots/queue-page-desktop.png" alt="Patient study worklist with filters and report states"></td>
    <td width="50%"><img src="doc/screenshots/03-new-request-form.png" alt="Exam request creation form"></td>
  </tr>
  <tr>
    <td align="center"><sub>Patient study worklist · filtering, sorting, report status, source institution</sub></td>
    <td align="center"><sub>Exam request · patient, modality, body part, exam type, and clinical indication</sub></td>
  </tr>
</table>

### Diagnostic viewing

The native Viewer supports local files and remote PACS studies with a shared reading toolset:

- Window/level, presets, zoom, pan, cine navigation, inversion, flip, and rotation.
- Up to 3×3 multi-series layouts with independent pane state.
- Patient-space GPU oblique MPR with linked axial, coronal, and sagittal planes.
- MIP, MinIP, GPU volume rendering, and physical-space measurements.
- Length, angle, arrow, rectangle, ellipse, ROI statistics, and synchronized annotations.
- 3D sparse masks and local AI segmentation with no cloud image upload requirement.

<table>
  <tr>
    <td width="50%"><img src="doc/img/多窗口图像.png" alt="AETHERIS multi-series split-screen viewer"></td>
    <td width="50%"><img src="doc/img/多角度MPR重建.png" alt="AETHERIS GPU oblique MPR"></td>
  </tr>
  <tr>
    <td align="center"><sub>Multi-series comparison · independent panes and shared study context</sub></td>
    <td align="center"><sub>GPU oblique MPR · rotatable reference lines and linked patient-space planes</sub></td>
  </tr>
</table>

### Reporting and independent review

Reports open in a separate desktop window so image interaction stays uninterrupted. A report is attached to one study and includes structured findings, impression, recommendation, positive-result marking, templates, linked request information, and a complete review timeline.

When institution review is enabled, the author can **Save draft** or **Submit for review**. A user with `review_report` permission can start review and either sign the submitted report unchanged or modify it before signing. The system preserves author identity, reviewer identity, review comments, audit events, and immutable signed-version snapshots; authors cannot review their own reports.

Reviewers can return a report to its author with a required reason. Only the original author can edit a returned report, and it must be resubmitted; the legacy author-sign endpoint cannot bypass review. Image QC lives in a separate technician window, and explicit abnormal Study visibility never grants claim, report-writing, or signing authority.

<table>
  <tr>
    <td width="50%" align="center"><img src="doc/screenshots/standalone-author-report.png" width="300" alt="Separate author report window with Save draft and Submit for review actions"></td>
    <td width="50%" align="center"><img src="doc/screenshots/standalone-reviewer-report.png" width="300" alt="Separate reviewer report window with review and sign actions"></td>
  </tr>
  <tr>
    <td align="center"><sub>Radiologist workspace · Save draft / Submit for review</sub></td>
    <td align="center"><sub>Reviewer workspace · Sign unchanged / Modify and sign</sub></td>
  </tr>
</table>

### Separate administration workspace

The administration workspace opens separately from the Viewer. A persistent left-side function area selects a right-side detail surface for devices, external PACS retrieval, observed peers, Router destinations and monitoring, transformation jobs, lifecycle governance, accounts, password-reset review, device grants, workload, and institution settings. There is no modal close cross inside the workspace; the native window owns its lifecycle.

- Create, activate, deactivate, and revoke sessions for institution accounts.
- Require a password change at first sign-in.
- Let users submit a username and new password from the login screen; administrators approve or reject the request without seeing the password.
- Register and approve DICOM devices, review only historical/conflicting source attribution, and grant device visibility to users.
- Adopt observed DIMSE peers as pending devices and optionally link approved devices to Router destinations without collapsing their different inbound/outbound roles.
- Keep navigation responsive when Router health checks are slow; requests use bounded timeouts and stale responses cannot overwrite the current section.
- Grant report-review permission and enable the institution review workflow.
- Aggregate drafts, pending review, active reviews, signed versions, completed reviews, reviewer modifications, and exam requests by user and date range; export results as CSV.

<table>
  <tr>
    <td width="50%"><img src="doc/screenshots/11-admin-workload-report.png" alt="AETHERIS administrator workload report"></td>
    <td width="50%"><img src="doc/screenshots/admin-password-reset-review.png" alt="AETHERIS password reset approval queue"></td>
  </tr>
  <tr>
    <td align="center"><sub>Workload report · reporting, review, version, and request counts</sub></td>
    <td align="center"><sub>Password reset review · administrator approves or rejects without reading the new password</sub></td>
  </tr>
</table>

## System architecture

<p align="center">
  <img src="doc/diagrams/readme/system-architecture.svg" width="100%" alt="AETHERIS system architecture">
</p>

The Rust service terminates DIMSE, DICOMweb, authentication, and clinical APIs. PostgreSQL stores indexed and workflow metadata; the object store preserves DICOM datasets; background workers execute routing, lifecycle, transfer, revision, and AI jobs. The desktop application reaches this boundary through authenticated HTTPS and never owns database credentials.

## Imaging data flow

<p align="center">
  <img src="doc/diagrams/readme/imaging-data-flow.svg" width="100%" alt="AETHERIS DICOM imaging data flow">
</p>

Incoming Part 10 objects are persisted durably and indexed into the patient/study/series/instance hierarchy. QIDO-RS serves searchable metadata; WADO-RS returns objects and frames to the Viewer. Visualization, reporting, annotation, and local AI consume those server-resolved study identities while the original DICOM object remains the durable source.

## Security and permissions

<p align="center">
  <img src="doc/diagrams/readme/security-boundary.svg" width="100%" alt="AETHERIS permission and security boundaries">
</p>

Security decisions are enforced at the service boundary:

- TLS-protected HTTP endpoints and signed user sessions.
- Argon2id password hashing and server-reviewed password-reset requests.
- Fixed roles plus explicit permission grants for sensitive operations.
- Institution filtering on worklists, DICOMweb retrieval, reports, requests, devices, jobs, and administrative APIs.
- Device identity and source-ownership checks before images enter an institution scope.
- Audit events for authentication, data access, report review, password reset, device, permission, routing, revision, and lifecycle actions.

## Standards and interoperability

Only implemented protocol surfaces are listed here.

| Family | Service | Delivered behavior |
| --- | --- | --- |
| DIMSE | C-ECHO SCP | Connectivity verification |
| DIMSE | C-STORE SCP | Durable DICOM object receipt with transfer-syntax negotiation, including RLE Lossless |
| DIMSE | C-FIND SCP | Patient, study, series, and instance hierarchy queries |
| DIMSE | C-MOVE SCP / SCU | Study Root retrieval with destination allowlisting and C-STORE ingestion |
| DIMSE | C-GET SCP | Same-association Study Root retrieval with sub-operation counters |
| DICOMweb | QIDO-RS | Authenticated, institution-scoped metadata search |
| DICOMweb | WADO-RS | Authenticated object, instance, metadata, and frame retrieval |
| DICOMweb | STOW-RS | Multipart DICOM Part 10 ingestion |

The server preserves original DICOM bytes, handles common character-set variations, performs idempotent indexing, and acknowledges a C-STORE object only after the durable storage path succeeds.

## Install and run

### Desktop packages

The formal desktop distribution is the **Remote Viewer**. It connects to an already deployed AETHERIS Service and does not initialize a local database, start `pacsd`, or listen on the local Service ports. Check the [GitHub Releases](https://github.com/LQ-1123/AETHERIS/releases) page only for assets that have actually been uploaded; a locally generated file or a GitHub Actions artifact is not automatically a Release asset.

| Edition | macOS | Windows |
| --- | --- | --- |
| Remote Viewer | Apple Silicon DMG can be built with `npm run tauri:build:remote`; the current local `1.0.0` DMG is unsigned/notarized and is not published | x64 installer is built by the manually triggered [Build Windows Remote Viewer](.github/workflows/build-windows-remote.yml) workflow and uploaded as an Actions artifact |
| Local Edition | `npm run tauri:build:local`; bundles the local stack for demos/offline development | The manually triggered [Build Windows Installer](.github/workflows/build-windows.yml) workflow or `packaging/windows/build.ps1`; bundles `pacsd`, PostgreSQL, and the launcher |

Remote Viewer packages contain only the desktop client and its Viewer resources. Local Edition data is stored on the local machine and is not automatically merged into the central Service database.

### Docker stacks

Use the root Compose file for local development and DCMTK acceptance. It includes the simulator and binds endpoints to loopback by default:

```bash
cp .env.example .env
# Set strong POSTGRES_PASSWORD, PACS_ADMIN_PASSWORD, and PACS_JWT_SECRET values.
# For a local-only DCMTK simulation, set PACS_TLS_ALLOW_SELF_SIGNED=true;
# production deployments must provide PACS_TLS_CERT_PATH/PACS_TLS_KEY_PATH.
docker compose up -d --build
docker compose logs -f pacsd
```

Local acceptance endpoints:

- PACS API and DICOMweb: `https://127.0.0.1:8443`
- DIMSE SCP: `127.0.0.1:11112` with AE Title `REMOTE_PACS`
- API inspection page: `https://127.0.0.1:8443/api-checker`
- DCMTK simulator: `http://127.0.0.1:8787`

Use the Service-only Compose file for a deployable Linux backend. It does not include the Viewer frontend; the simulator is disabled unless the `simulator` profile is selected:

```bash
cp .env.service.example .env.service
# Replace every CHANGE_ME value and set PACS_WEB_ORIGINS/TLS paths.
docker compose --env-file .env.service -f docker-compose.service.yml up -d --build
docker compose --env-file .env.service -f docker-compose.service.yml logs -f pacsd
```

For DCMTK acceptance, explicitly enable the simulator:

```bash
docker compose --env-file .env.service -f docker-compose.service.yml --profile simulator up -d --build
```

Service-only defaults are HTTPS `:8443`, DIMSE `:11112`, and AE Title `AETHERIS_SERVICE` (override with `PACS_AE_TITLE`). PostgreSQL has no host port mapping and is reachable only from the internal Compose network. See the [Viewer/Service deployment runbook](doc/deployment/viewer-service-separation.md) and the [Nginx reverse-proxy example](deploy/nginx/aetheris-web.conf.example).

### Development

Requirements: Rust 1.97+, Node.js 20+, PostgreSQL 14+, `libarchive`, and platform dependencies for Tauri 2.

Start the service:

```bash
cp .env.example .env
# Configure DATABASE_URL, PACS_JWT_SECRET, and storage paths in .env.
cargo run -p pacsd
```

Start the desktop application in another terminal:

```bash
cd apps/viewer
npm ci
npm run tauri:dev:remote
```

Start the browser Viewer (the same UI and hotkey registry):

```bash
cd apps/viewer
npm ci
npm run dev -- --host 0.0.0.0
```

The browser login requires the actual HTTPS PACS Service address, or a build-time `AETHERIS_SERVICE_URL`; it no longer treats a Vite/static page origin as the Service. The server uses Bearer-JWT authentication and restricts browser origins with `PACS_WEB_ORIGINS`; production deployments should serve the static Viewer and PACS API behind a trusted HTTPS reverse proxy. The browser build supports the worklist, remote 2D viewing, basic orthogonal MPR/MIP/MinIP and WebGL2 volume rendering, annotations, ROI statistics, reports, QC, administration, hotkey sync, and PNG screenshots. Uncompressed DICOM files can be opened for temporary local review. Oblique MPR editing, local AI plugins, and native file-save dialogs remain desktop-only capabilities of the Tauri build.

Build and deploy the separated products:

```bash
# Linux Docker Service (no Viewer frontend)
cp .env.service.example .env.service
docker compose --env-file .env.service -f docker-compose.service.yml up -d --build

# Tauri Remote Viewer (no pacsd/PostgreSQL/local-stack)
cd apps/viewer
AETHERIS_SERVICE_URL=https://pacs.example.com:8443 npm run tauri:build:remote
```

See [`doc/deployment/viewer-service-separation.md`](doc/deployment/viewer-service-separation.md) for network, TLS, reverse-proxy, backup/restore, and acceptance guidance.

Build the separate Web Viewer static bundle:

```bash
cd apps/viewer
npm ci
AETHERIS_SERVICE_URL=https://pacs.example.com:8443 npm run build:remote
```

Build the Local Edition only when a bundled single-machine stack is required:

```bash
cd apps/viewer
npm ci
npm run tauri:build:local
```

The Windows all-in-one installer is built with the manually triggered [Build Windows Installer](.github/workflows/build-windows.yml) workflow or `packaging/windows/build.ps1` on a prepared Windows host. The Service-free Windows Remote Viewer is built with the manually triggered [Build Windows Remote Viewer](.github/workflows/build-windows-remote.yml) workflow; it optionally accepts a preconfigured AETHERIS Service HTTPS URL and outputs only `AETHERIS-Viewer-Remote-<version>-x64.exe` as an Actions artifact.

## Engineering validation

The repository CI runs formatting, linting, unit/integration tests, PostgreSQL-backed database tests, Viewer tests/build, and DCMTK interoperability traffic. Run `tools/dcmtk-v1-acceptance.sh` with an isolated `PACS_TEST_DATABASE_URL` to retain per-test logs and exit codes. Browser visual acceptance scripts fail on any page error. The Remote frontend and artifact checks can be run with `npm run build:remote` and `npm run check:remote-artifact`; Windows package integrity still requires the platform release workflow, and the macOS package requires a macOS build host.

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

cd apps/viewer
npm ci
npm run build
npm run build:remote
npm test
npm run check:remote-artifact
```

## Documentation

- [v0.5.0 release notes](doc/releases/v0.5.0.md)
- [v1.0.0 release notes](doc/releases/v1.0.0.md)
- [v1.0.0 stability gate](doc/releases/v1.0-stability-release-readiness.md)
- [Backup and recovery runbook](doc/operations/v1.0-backup-recovery.md)
- [Remote Viewer and Service deployment](doc/deployment/viewer-service-separation.md)
- [Clinical and administrative API reference](doc/api-reference.md)
- [System introduction and engineering design](doc/remote-pacs-system-introduction.md)
- [Implemented function summary](doc/system-function-summary.md)
- [DCMTK test-platform integration](doc/dcmtk-test-platform-integration.md)
- Live API inspection page at `/api-checker`

## Use boundary

AETHERIS is distributed for medical-imaging research, engineering evaluation, and controlled institutional deployment. Clinical use requires institution-specific validation, security configuration, operating procedures, and regulatory review. Protect credentials, TLS keys, databases, DICOM storage, exports, and screenshots according to applicable healthcare data policies.

## License

[MIT](LICENSE)
