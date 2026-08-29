import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';

/**
 * Minimal IPC/event surface for browser-only visual acceptance.
 * It deliberately returns empty data so the scripts can populate the DOM
 * fixtures themselves without pretending that a browser is a Tauri runtime.
 */
export function installBrowserAcceptanceMock(): void {
  // Acceptance fixtures are explicitly opt-in.  In a real browser deployment
  // report/admin/QC windows must use the authenticated HTTP API rather than a
  // Tauri mock that returns empty values.
  if (new URLSearchParams(window.location.search).get('acceptance') !== 'browser') return;
  mockWindows('main');
  const handler = async <T>(command: string): Promise<T> => {
    let value: unknown = null;
    if (command === 'plugin:event|listen') value = 1;
    else if (command === 'plugin:event|unlisten') value = null;
    else if (command === 'discover_ca_certificate') value = null;
    else if (command === 'auto_login_local') value = null;
    else if (command === 'get_report_context') value = null;
    else if (command === 'list_reports' || command === 'list_report_templates') value = [];
    else if (command === 'exam_request_for_study') value = null;
    else if (command === 'list_report_review_events' || command === 'list_report_versions') value = [];
    else if (command === 'list_window_presets' || command === 'list_shared_annotations') value = [];
    else if (command === 'list_patients' || command === 'list_queue_studies') value = [];
    return value as T;
  };
  mockIPC(handler);
}
