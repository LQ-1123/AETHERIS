/// <reference types="vite/client" />

import {
  ArchiveRestore,
  BadgeCheck,
  ArrowLeft,
  Ban,
  Blend,
  Bold,
  BookmarkPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Crosshair,
  Circle,
  ChartNoAxesColumnIncreasing,
  Contrast,
  Copy,
  Download,
  DraftingCompass,
  DatabaseZap,
  Ellipsis,
  ExternalLink,
  Eye,
  Eraser,
  FilePenLine,
  Filter,
  FlipHorizontal2,
  FlipVertical2,
  FileText,
  FolderOpen,
  GitMerge,
  History,
  Image,
  Info,
  Inbox,
  Italic,
  Check,
  Edit3,
  Layers3,
  LayoutGrid,
  LayoutDashboard,
  Link,
  List,
  ListOrdered,
  LogIn,
  LogOut,
  ListChecks,
  KeyRound,
  KeySquare,
  Move,
  MousePointer2,
  Network,
  Plus,
  Radar,
  Route,
  PanelRightClose,
  PanelRightOpen,
  Paintbrush,
  PackagePlus,
  Pencil,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Redo2,
  RefreshCw,
  Ruler,
  Search,
  ScanSearch,
  ScanLine,
  Save,
  ScrollText,
  Server,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Settings2,
  Square,
  Sparkles,
  Sun,
  Tags,
  Trash2,
  Underline,
  Undo2,
  Upload,
  Users,
  UserX,
  Wifi,
  X,
  createIcons,
} from 'lucide';
import { App } from './app';
import './styles.css';

window.addEventListener('DOMContentLoaded', () => {
  createIcons({
    icons: {
      ArchiveRestore,
      BadgeCheck,
      ArrowLeft,
      Ban,
      Blend,
      Bold,
      BookmarkPlus,
      ChevronDown,
      ChevronLeft,
      ChevronRight,
      ClipboardList,
      Crosshair,
      Circle,
      ChartNoAxesColumnIncreasing,
      Contrast,
      Copy,
      Download,
      DraftingCompass,
      DatabaseZap,
      Ellipsis,
      ExternalLink,
      Eye,
      Eraser,
      FilePenLine,
      Filter,
      FlipHorizontal2,
      FlipVertical2,
      FileText,
      FolderOpen,
      GitMerge,
      History,
      Image,
      Info,
      Inbox,
      Italic,
      Check,
      Edit3,
      Layers3,
      LayoutGrid,
      LayoutDashboard,
      Link,
      List,
      ListOrdered,
      LogIn,
      LogOut,
      ListChecks,
      KeyRound,
      KeySquare,
      Move,
      MousePointer2,
      Network,
      Plus,
      Radar,
      Route,
      PanelRightClose,
      PanelRightOpen,
      Paintbrush,
      PackagePlus,
      Pencil,
      Pause,
      Play,
      RotateCcw,
      RotateCw,
      Redo2,
      RefreshCw,
      Ruler,
      Search,
      ScanSearch,
      ScanLine,
      Save,
      ScrollText,
      Server,
      Share2,
      ShieldCheck,
      SlidersHorizontal,
      Settings2,
      Square,
      Sparkles,
      Sun,
      Tags,
      Trash2,
      Underline,
      Undo2,
      Upload,
      Users,
      UserX,
      Wifi,
      X,
    },
  });

  const query = new URLSearchParams(window.location.search);
  const installBrowserAcceptanceMock = async (): Promise<void> => {
    if (import.meta.env.DEV && query.get('acceptance') === 'browser') {
      const { installBrowserAcceptanceMock: install } = await import('./browser-acceptance');
      install();
    }
  };

  if (query.get('mode') === 'report') {
    // 报告独立小窗：隐藏登录屏与主阅片器，只初始化报告 UI
    const login = document.getElementById('login-screen');
    const shell = document.getElementById('app-shell');
    if (login) login.hidden = true;
    if (shell) shell.style.display = 'none';
    const root = document.getElementById('report-window-root');
    if (root) root.hidden = false;
    const start = async (): Promise<void> => {
      await installBrowserAcceptanceMock();
      if (import.meta.env.DEV && import.meta.env.VITE_PASSWORD_RESET_ACCEPTANCE === '1') {
        const { installPasswordResetAcceptanceMock } = await import('./password-reset-acceptance');
        installPasswordResetAcceptanceMock();
      }
      const { ReportWindow } = await import('./report-window');
      await new ReportWindow().init();
    };
    void start();
    return;
  }
  if (query.get('mode') === 'admin') {
    // 管理员独立工作台：只保留管理页面，不加载阅片器工具和队列。
    const login = document.getElementById('login-screen');
    const shell = document.getElementById('app-shell');
    if (login) login.hidden = true;
    if (shell) shell.style.display = 'none';
    const dialog = document.getElementById('admin-console-dialog');
    if (dialog) dialog.classList.add('admin-console-standalone');
    document.getElementById('admin-console-close')?.remove();
    const start = async (): Promise<void> => {
      await installBrowserAcceptanceMock();
      if (import.meta.env.DEV && import.meta.env.VITE_PASSWORD_RESET_ACCEPTANCE === '1') {
        const { installPasswordResetAcceptanceMock } = await import('./password-reset-acceptance');
        installPasswordResetAcceptanceMock();
      }
      const { AdminConsole } = await import('./admin-console');
      const consoleWindow = new AdminConsole((message) => console.error(message));
      await consoleWindow.open();
    };
    void start();
    return;
  }
  if (query.get('mode') === 'qc') {
    const login = document.getElementById('login-screen');
    const shell = document.getElementById('app-shell');
    if (login) login.hidden = true;
    if (shell) shell.style.display = 'none';
    void installBrowserAcceptanceMock().then(() => import('./qc-window')).then(({ QcWindow }) => new QcWindow().init());
    return;
  }
  if (import.meta.env.DEV && import.meta.env.VITE_QUEUE_ACCEPTANCE === '1') {
    void import('./queue-acceptance').then(({ installQueueAcceptanceMock }) => {
      installQueueAcceptanceMock();
      new App();
    });
    return;
  }
  if (import.meta.env.DEV && import.meta.env.VITE_PASSWORD_RESET_ACCEPTANCE === '1') {
    void import('./password-reset-acceptance').then(({ installPasswordResetAcceptanceMock }) => {
      installPasswordResetAcceptanceMock();
      new App();
    });
    return;
  }
  if (import.meta.env.DEV && import.meta.env.VITE_EXAM_REQUEST_ACCEPTANCE === '1') {
    void import('./exam-request-acceptance').then(({ installExamRequestAcceptanceMock }) => {
      installExamRequestAcceptanceMock();
      new App();
    });
    return;
  }
  // The acceptance fixture is opt-in.  Installing Tauri's mock IPC in every
  // browser session makes a real web deployment look like a desktop runtime
  // and silently returns empty data instead of calling the PACS HTTP API.
  if (import.meta.env.DEV && query.get('acceptance') === 'browser') {
    void installBrowserAcceptanceMock().then(() => new App());
  } else {
    new App();
  }
});
