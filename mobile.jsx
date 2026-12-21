// Adapter for ErythroME/herdr-mobile 55dd014. See vendor/herdr-mobile/LICENSE.
import { createRoot } from 'react-dom/client';
import { QuickSwitcherModal } from './vendor/herdr-mobile/components/QuickSwitcherModal';
import { SessionActionSheet } from './vendor/herdr-mobile/components/SessionActionSheet';
import { useVisualViewport } from './vendor/herdr-mobile/hooks/useVisualViewport';
import { formatRelativeTime } from './vendor/herdr-mobile/utils/format';

export { formatRelativeTime };

// The upstream UI indexes by pane_id. Never pass a session-local ID as a global key.
function adapt(p) {
  return {
    pane_id: p.key, tab_id: p.key, workspace_id: `${p.session}:${p.workspaceId}`,
    agent: p.agent, agent_status: p.status, focused: p.focused,
    terminal_title: `${p.workspace} · ${p.session} / ${p.id}`,
    cwd: p.label
  };
}

function Overlay({ view }) {
  useVisualViewport();
  return view;
}

export function mobileUI(manage, archive, openPane) {
  const dialog = document.querySelector('#mobile');
  const root = createRoot(dialog);
  let targets = [];
  function close() {
    targets = [];
    dialog.close();
    root.render(<Overlay view={null}/>);
  }
  function open(list, view) {
    targets = list.map(p => p.key);
    dialog.showModal();
    root.render(<Overlay view={view}/>);
  }
  dialog.oncancel = event => event.preventDefault();
  close();
  return {
    reconcile(panes) {
      if (dialog.open && targets.some(key => !panes.some(p => p.key === key))) close();
    },
    switcher(panes, selected) {
      const snapshot = {
        panes: panes.map(adapt),
        tabs: panes.map(p => ({ tab_id: p.key, label: `${p.workspace} · ${p.session} / ${p.id}` })),
        workspaces: []
      };
      open(panes, <QuickSwitcherModal open snapshot={snapshot} selectedPaneId={selected}
        previews={Object.fromEntries(panes.map(p => [p.key, p.preview]))}
        onSelect={openPane} onClose={close}/>);
    },
    actions(pane) {
      open([pane], <SessionActionSheet open pane={{ ...adapt(pane), cwd: undefined }}
        tab={{label: /^\d+$/.test(pane.label) ? pane.workspace : pane.label || pane.workspace}}
        workspaceLabel={`${pane.workspace} · ${pane.session} / ${pane.id}`} isArchived={false}
        onClose={close} onToggleArchive={() => archive(pane.key)}
        onRename={(_, label) => manage('rename', pane.key, label)}
        onFocusDesktop={() => manage('focus', pane.key)}
        onClosePane={() => manage('close', pane.key)}/>);
    }
  };
}

// SessionList.tsx: preserve recency tie-breaks and cancel long-press during a scroll.
export function byRecent(a, b) {
  return (b.activity ?? 0) - (a.activity ?? 0) ||
    a.session.localeCompare(b.session) || (b.sequence ?? 0) - (a.sequence ?? 0) ||
    Number(Boolean(b.focused)) - Number(Boolean(a.focused));
}

export function longPress(item, show) {
  let timer, start, triggered = false;
  function cancel() {
    clearTimeout(timer);
    start = null;
  }
  item.oncontextmenu = event => {
    event.preventDefault();
    cancel();
    if (!triggered && !document.querySelector('dialog[open]')) show();
  };
  item.ontouchstart = event => {
    cancel();
    triggered = false;
    if (event.touches.length !== 1) return;
    start = event.touches[0];
    timer = setTimeout(() => {
      if (!item.isConnected) return;
      triggered = true;
      show();
    }, 480);
  };
  item.ontouchmove = event => {
    const touch = event.touches[0];
    if (start && touch && Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 10) cancel();
  };
  item.ontouchcancel = cancel;
  item.addEventListener('click', event => {
    if (!triggered) return;
    triggered = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  item.addEventListener('touchend', event => {
    if (triggered && event.cancelable) event.preventDefault();
    if (triggered) setTimeout(() => { triggered = false; }, 450);
    cancel();
  }, { passive: false });
}
