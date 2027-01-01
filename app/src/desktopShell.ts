import { effect, Notifications } from 'nsh';
import {
  Application,
  GlobalShortcut,
  isAvailable as desktopAvailable,
  Menu,
  Tray,
  Window,
  type MenuItem,
  type TrayTitleRun,
} from 'nsh/desktop';
import trayIcon from '../assets/icon-256.png';
import { t } from './i18n';
import type { Workspace } from './workspace';

function focusMainWindow() {
  if (!desktopAvailable) return;
  try {
    const main = Window.get('main');
    if (main) {
      main.show();
      main.focus();
    }
  } catch {
    /* ignore in headless or unsupported runtimes */
  }
}

export function initDesktopShell(w: Workspace): () => void {
  const cleanups: (() => void)[] = [];

  // Reactive OS badge sync (Dock / taskbar / home screen)
  effect(() => {
    const pending = w.pendingApprovalsCount();
    try {
      void Notifications.setBadge(Math.max(0, Math.floor(pending))).catch(() => {});
    } catch {
      /* notifications capability may be unavailable in headless/web */
    }
  });

  if (!desktopAvailable) {
    return () => {
      for (const fn of cleanups) fn();
    };
  }

  // Global Alt+Space shortcut for Quake Dropdown Terminal
  try {
    void GlobalShortcut.register('alt+space', () => {
      focusMainWindow();
      w.toggleQuakeTerminal();
    }).catch(() => {});
    cleanups.push(() => {
      try {
        GlobalShortcut.unregister('alt+space');
      } catch {
        /* ignore */
      }
    });
  } catch {
    /* ignore */
  }

  // Reactive Application Menu, Dock Menu & System Tray
  effect(() => {
    const keepAwake = w.v7Settings().general.keep_awake;
    const running = w.runningAgentsCount();
    const savedTokens = w.tokenSavings()?.saved_tool_tokens ?? 0;

    const appMenu: MenuItem[] = [
      {
        label: 'Negiko',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          {
            label: t('desktop.menu.settings'),
            shortcut: 'mod+,',
            onSelect: () => {
              focusMainWindow();
              if (w.settings()) w.settings.set(null);
              else w.openSettings(w.appMode() === 'terminal' ? 'Terminal' : undefined);
            },
          },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'showAll' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: t('desktop.menu.file'),
        submenu: [
          {
            label: t('desktop.menu.newBot'),
            shortcut: 'mod+n',
            onSelect: () => {
              focusMainWindow();
              if (w.appMode() === 'terminal') {
                w.dispatchCommand('open-launcher');
              } else {
                w.view.set('Bot');
                w.dispatchCommand('new-bot');
              }
            },
          },
          {
            label: t('desktop.menu.newTerminal'),
            shortcut: 'mod+t',
            onSelect: () => {
              focusMainWindow();
              if (w.appMode() === 'terminal') {
                void w.terminalPool.openNewLocalTab().catch(w.studio.fail);
              } else {
                w.view.set('Studio');
                w.dispatchCommand('new-pty');
              }
            },
          },
          { type: 'separator' },
          {
            label: t('quake.title'),
            shortcut: 'alt+space',
            onSelect: () => {
              focusMainWindow();
              w.toggleQuakeTerminal();
            },
          },
          {
            label: t('desktop.menu.quickChat'),
            onSelect: () => w.toggleQuickChat(),
          },
          { type: 'separator' },
          { role: 'close' },
        ],
      },
      {
        label: t('desktop.menu.edit'),
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
          { type: 'separator' },
          {
            label: t('desktop.menu.globalSearch'),
            shortcut: 'mod+shift+f',
            onSelect: () => {
              focusMainWindow();
              w.globalSearchOpen.set(true);
            },
          },
        ],
      },
      {
        label: t('desktop.menu.view'),
        submenu: [
          {
            label: t('palette.cmd.toggleSidebar'),
            shortcut: 'mod+b',
            onSelect: () => w.sidebarVisible.set(!w.sidebarVisible()),
          },
          {
            label: t('palette.cmd.toggleInspector'),
            shortcut: 'mod+j',
            onSelect: () => {
              w.view.set('Studio');
              w.toggleInspector();
            },
          },
          { type: 'separator' },
          { role: 'toggleFullScreen' },
        ],
      },
      {
        label: t('desktop.menu.studio'),
        submenu: [
          {
            label: t('desktop.menu.missionBoard'),
            shortcut: 'mod+shift+m',
            onSelect: () => {
              focusMainWindow();
              w.toggleMissionBoard();
            },
          },
          {
            label: t('palette.cmd.newHarness'),
            onSelect: () => {
              focusMainWindow();
              w.view.set('Studio');
              w.dispatchCommand('new-acp');
            },
          },
          {
            label: t('desktop.menu.keepAwake'),
            checked: keepAwake,
            onSelect: () => {
              void w.patchV7Settings({ general: { keep_awake: !keepAwake } });
            },
          },
        ],
      },
      {
        label: t('desktop.menu.window'),
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          {
            label: t('desktop.menu.openMain'),
            onSelect: () => focusMainWindow(),
          },
        ],
      },
      {
        label: t('desktop.menu.help'),
        submenu: [
          {
            label: t('settings.tab.about'),
            onSelect: () => {
              focusMainWindow();
              w.openSettings('About');
            },
          },
        ],
      },
    ];

    const dockMenu: MenuItem[] = [
      {
        label: t('desktop.menu.quickChat'),
        onSelect: () => w.toggleQuickChat(),
      },
      {
        label: t('desktop.menu.newTerminal'),
        onSelect: () => {
          focusMainWindow();
          w.view.set('Studio');
          w.dispatchCommand('new-pty');
        },
      },
      {
        label: t('desktop.menu.newBot'),
        onSelect: () => {
          focusMainWindow();
          w.view.set('Bot');
          w.dispatchCommand('new-bot');
        },
      },
      { type: 'separator' },
      {
        label: t('desktop.menu.keepAwake'),
        checked: keepAwake,
        onSelect: () => {
          void w.patchV7Settings({ general: { keep_awake: !keepAwake } });
        },
      },
    ];

    const trayRuns: TrayTitleRun[] =
      running > 0
        ? [{ text: t('desktop.tray.busy', { count: running }), color: '#10B981' }]
        : savedTokens >= 1000
          ? [{ text: `${t('desktop.tray.idle')} · ${(savedTokens / 1000).toFixed(1)}k` }]
          : [{ text: t('desktop.tray.idle') }];

    const trayMenu: MenuItem[] = [
      {
        label: t('desktop.menu.quickChat'),
        shortcut: 'alt+space',
        onSelect: () => w.toggleQuickChat(),
      },
      {
        label: t('desktop.menu.missionBoard'),
        shortcut: 'mod+shift+m',
        onSelect: () => {
          focusMainWindow();
          w.view.set('Studio');
          w.studioMissionMode.set(true);
        },
      },
      {
        label: t('desktop.menu.keepAwake'),
        checked: keepAwake,
        onSelect: () => {
          void w.patchV7Settings({ general: { keep_awake: !keepAwake } });
        },
      },
      { type: 'separator' },
      {
        label: t('desktop.menu.openMain'),
        onSelect: () => focusMainWindow(),
      },
      {
        label: t('desktop.menu.quit'),
        onSelect: () => {
          try {
            Application.quit();
          } catch {
            /* ignore */
          }
        },
      },
    ];

    try {
      Menu.setApplicationMenu(appMenu);
    } catch {
      /* ignore */
    }
    try {
      Menu.setDockMenu(dockMenu);
    } catch {
      /* ignore */
    }
    try {
      Tray.set({
        icon: trayIcon,
        tooltip: 'Negiko',
        title: trayRuns,
        menu: trayMenu,
      });
    } catch {
      /* ignore */
    }
  });

  cleanups.push(() => {
    try {
      Tray.set(null);
    } catch {
      /* ignore */
    }
  });

  return () => {
    for (const fn of cleanups) fn();
  };
}
