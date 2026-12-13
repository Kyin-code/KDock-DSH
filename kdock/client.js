/**
 * KDock for DeepSeek Harness — Client half.
 *
 * One sidebar entry (`sidebar.panellist`) and one main panel (`main`), both
 * keyed `kdock`. The panel hosts the real KDock application served by the Host
 * half at `/kdock/`; the bridge shim inside that document talks to the Host
 * over the same origin.
 */
window.__ModuleLoader__.load({
  id: '@local/kdock',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'kdock'
    const PANEL = 'kdock'

    const ZH = {
      panel: 'KDock 工作台',
      loading: '正在启动 KDock…',
      slow: '启动时间较长，KDock 仍在加载',
      failed: 'KDock 页面未能加载',
      retry: '重新加载',
      hint: '串口 / 网络 / SSH 传输、设备烧录、固件分析与仪器',
    }
    const EN = {
      panel: 'KDock workbench',
      loading: 'Starting KDock…',
      slow: 'KDock is taking longer to start',
      failed: 'KDock failed to load',
      retry: 'Reload',
      hint: 'Serial / network / SSH transfer, flashing, firmware analysis and instruments',
    }

    const ICON = h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: 20,
        height: 20,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 3.2, y: 3.2, width: 17.6, height: 17.6, rx: 5 }),
      h('path', { d: 'M8 8v8M8 12.2l4.3-4.2M9.2 11.1 13 16' }),
      h('path', { d: 'M16 7.5h1.8M16 11.2h1.8M16 14.9h1.8' }),
    )

    function PanelIcon({ size }) {
      return h(
        'span',
        {
          style: {
            width: size || 20,
            height: size || 20,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'inherit',
          },
        },
        ICON,
      )
    }

    function useInjectedStyles() {
      return h(
        'style',
        null,
        `
        .kd-panel { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: #0b1115; }
        .kd-panel-frame { flex: 1 1 auto; width: 100%; height: 100%; min-height: 0; border: 0; display: block; background: #0b1115; }
        .kd-panel-splash { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: radial-gradient(circle at 50% 35%, rgba(46,196,182,.16), transparent 55%), #0b1115; color: #d8e6e4; font: 500 13px/1.5 system-ui, "Segoe UI", sans-serif; z-index: 2; transition: opacity .18s ease; }
        .kd-panel-splash[data-hidden="true"] { opacity: 0; pointer-events: none; }
        .kd-panel-mark { width: 54px; height: 54px; display: flex; align-items: center; justify-content: center; border-radius: 15px; color: #38e0cd; background: linear-gradient(160deg, rgba(56,224,205,.22), rgba(56,224,205,.04)); box-shadow: inset 0 1px 0 rgba(255,255,255,.09), 0 18px 40px -24px rgba(56,224,205,.7); }
        .kd-panel-title { font-size: 15px; letter-spacing: .02em; color: #e7f4f2; }
        .kd-panel-hint { font-size: 12px; color: #7b9694; max-width: 360px; text-align: center; }
        .kd-panel-error { display: flex; flex-direction: column; align-items: center; gap: 10px; color: #f0a3a3; }
        .kd-panel-retry { border: 1px solid rgba(240,163,163,.35); background: rgba(240,163,163,.08); color: inherit; border-radius: 8px; padding: 6px 14px; font: inherit; cursor: pointer; }
        `,
      )
    }

    function KDockPanel({ t }) {
      const tr = (key) => (typeof t === 'function' ? t(key) : key)
      const frameRef = React.useRef(null)
      const lang = React.useMemo(() => {
        const value = (document.documentElement.lang || navigator.language || 'zh').toLowerCase()
        return value.startsWith('zh') ? 'zh' : 'en'
      }, [])
      const [status, setStatus] = React.useState('loading')
      const [nonce, setNonce] = React.useState(0)
      const [bridge, setBridge] = React.useState('connecting')

      React.useEffect(() => {
        const timer = setInterval(() => {
          const win = frameRef.current && frameRef.current.contentWindow
          const api = win && win.__KDOCK_DSH__
          if (api) setBridge(api.state())
        }, 1500)
        return () => clearInterval(timer)
      }, [])

      React.useEffect(() => {
        const timer = setTimeout(() => setStatus((current) => (current === 'loading' ? 'slow' : current)), 12000)
        return () => clearTimeout(timer)
      }, [nonce])

      const onLoad = React.useCallback(() => {
        setStatus('ready')
        const win = frameRef.current && frameRef.current.contentWindow
        try {
          if (win) win.postMessage({ __kdockDsh: true, type: 'theme', dark: true }, window.location.origin)
        } catch (_) {
          /* the frame can be gone during teardown */
        }
      }, [])

      const reload = React.useCallback(() => {
        setStatus('loading')
        setNonce((value) => value + 1)
      }, [])

      return h(
        'div',
        { className: 'kd-panel' },
        useInjectedStyles(),
        h('iframe', {
          key: nonce,
          ref: frameRef,
          className: 'kd-panel-frame',
          src: `/kdock/?lang=${lang}`,
          title: 'KDock',
          allow: 'clipboard-read; clipboard-write; serial; usb; fullscreen',
          onLoad,
        }),
        h(
          'div',
          { className: 'kd-panel-splash', 'data-hidden': status === 'ready' ? 'true' : 'false' },
          h('div', { className: 'kd-panel-mark' }, h('div', { style: { transform: 'scale(2.1)' } }, ICON)),
          h('div', { className: 'kd-panel-title' }, 'KDock'),
          status === 'loading'
            ? h('div', { className: 'kd-panel-hint' }, tr('loading'))
            : status === 'slow'
              ? h(
                  'div',
                  { className: 'kd-panel-error' },
                  h('div', null, tr('slow')),
                  h('button', { type: 'button', className: 'kd-panel-retry', onClick: reload }, tr('retry')),
                )
              : null,
          h('div', { className: 'kd-panel-hint' }, tr('hint')),
        ),
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'kdock: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.effect(
        () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register(
              {
                name: 'main',
                key: PANEL,
                order: 30,
                locale: NS,
                inject: () => ({ t }),
              },
              KDockPanel,
            ),
          ),
        'kdock: main panel',
      )
      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL,
                order: 30,
                locale: NS,
                label: () => t('panel'),
              },
              PanelIcon,
            ),
          ),
        'kdock: sidebar entry',
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
