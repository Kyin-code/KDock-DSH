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

    const STYLE_ID = 'kdock-dsh-panel-style'
    const PANEL_CSS = `
      .kd-panel { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: #f3f6fa; }
      .kd-panel[data-theme="dark"] { background: #0e1116; }
      .kd-panel-frame { flex: 1 1 auto; width: 100%; height: 100%; min-height: 0; border: 0; display: block; background: transparent; }
      .kd-panel-splash {
        position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px;
        background: radial-gradient(circle at 50% 34%, rgba(37, 99, 235, .10), transparent 55%), #f3f6fa;
        color: #1e293b; font: 500 13px/1.5 system-ui, "Segoe UI", sans-serif; z-index: 2; transition: opacity .22s ease;
      }
      .kd-panel[data-theme="dark"] .kd-panel-splash {
        background: radial-gradient(circle at 50% 34%, rgba(56, 189, 248, .15), transparent 55%), #0e1116;
        color: #d8e6f0;
      }
      .kd-panel-splash[data-hidden="true"] { opacity: 0; pointer-events: none; }
      .kd-panel-mark {
        width: 54px; height: 54px; display: flex; align-items: center; justify-content: center; border-radius: 15px;
        color: #2563eb; background: linear-gradient(160deg, rgba(37, 99, 235, .16), rgba(37, 99, 235, .04));
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, .65), 0 14px 32px -20px rgba(37, 99, 235, .45);
      }
      .kd-panel[data-theme="dark"] .kd-panel-mark {
        color: #38bdf8; background: linear-gradient(160deg, rgba(56, 189, 248, .22), rgba(56, 189, 248, .05));
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, .09), 0 18px 40px -24px rgba(56, 189, 248, .65);
      }
      .kd-panel-title { font-size: 15px; font-weight: 600; letter-spacing: .02em; }
      .kd-panel-hint { font-size: 12px; color: #64748b; max-width: 360px; text-align: center; }
      .kd-panel[data-theme="dark"] .kd-panel-hint { color: #8da2b8; }
      .kd-panel-error { display: flex; flex-direction: column; align-items: center; gap: 10px; color: #dc2626; }
      .kd-panel[data-theme="dark"] .kd-panel-error { color: #f87171; }
      .kd-panel-retry {
        border: 1px solid currentColor; background: transparent; color: inherit;
        border-radius: 8px; padding: 6px 14px; font: inherit; cursor: pointer;
      }
    `

    function ensureStyles() {
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = PANEL_CSS
      document.head.appendChild(style)
    }

    function detectHostDark() {
      const root = document.documentElement
      const themeAttr = (root.getAttribute('data-theme') || root.getAttribute('data-color-scheme') || '').toLowerCase()
      if (themeAttr === 'dark') return true
      if (themeAttr === 'light') return false
      if (root.classList.contains('dark')) return true
      if (root.classList.contains('light')) return false
      try {
        const bg = window.getComputedStyle(document.body).backgroundColor
        const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg || '')
        if (match) {
          const lum = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000
          return lum < 128
        }
      } catch (_) {}
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
    }

    function KDockPanel({ t }) {
      const tr = (key) => (typeof t === 'function' ? t(key) : key)
      const frameRef = React.useRef(null)
      const lang = React.useMemo(() => {
        const value = (document.documentElement.lang || navigator.language || 'zh').toLowerCase()
        return value.startsWith('zh') ? 'zh' : 'en'
      }, [])
      const [dark, setDark] = React.useState(detectHostDark)
      const [initialTheme] = React.useState(() => (detectHostDark() ? 'dark' : 'light'))
      const [status, setStatus] = React.useState('loading')
      const [nonce, setNonce] = React.useState(0)

      React.useEffect(() => {
        ensureStyles()
        const sync = () => setDark(detectHostDark())
        const observer = new MutationObserver(sync)
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style'],
        })
        if (document.body) {
          observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
        }
        const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
        if (mq && mq.addEventListener) mq.addEventListener('change', sync)
        return () => {
          observer.disconnect()
          if (mq && mq.removeEventListener) mq.removeEventListener('change', sync)
        }
      }, [])

      React.useEffect(() => {
        const win = frameRef.current && frameRef.current.contentWindow
        try {
          if (win) win.postMessage({ __kdockDsh: true, type: 'theme', dark }, window.location.origin)
        } catch (_) {}
      }, [dark])

      React.useEffect(() => {
        const timer = setTimeout(() => setStatus((current) => (current === 'loading' ? 'slow' : current)), 12000)
        return () => clearTimeout(timer)
      }, [nonce])

      const onLoad = React.useCallback(() => {
        setStatus('ready')
        const win = frameRef.current && frameRef.current.contentWindow
        try {
          if (win) win.postMessage({ __kdockDsh: true, type: 'theme', dark: detectHostDark() }, window.location.origin)
        } catch (_) {
          /* the frame can be gone during teardown */
        }
      }, [])

      const onError = React.useCallback(() => {
        setStatus('failed')
      }, [])

      const reload = React.useCallback(() => {
        setStatus('loading')
        setNonce((value) => value + 1)
      }, [])

      return h(
        'div',
        { className: 'kd-panel', 'data-theme': dark ? 'dark' : 'light' },
        h('iframe', {
          key: nonce,
          ref: frameRef,
          className: 'kd-panel-frame',
          src: `/kdock/?lang=${lang}&theme=${initialTheme}`,
          title: 'KDock',
          allow: 'clipboard-read; clipboard-write; serial; usb; fullscreen',
          onLoad,
          onError,
        }),
        h(
          'div',
          { className: 'kd-panel-splash', 'data-hidden': status === 'ready' ? 'true' : 'false' },
          h('div', { className: 'kd-panel-mark' }, h('div', { style: { transform: 'scale(2.1)' } }, ICON)),
          h('div', { className: 'kd-panel-title' }, 'KDock'),
          status === 'loading'
            ? h('div', { className: 'kd-panel-hint' }, tr('loading'))
            : status === 'slow' || status === 'failed'
              ? h(
                  'div',
                  { className: 'kd-panel-error' },
                  h('div', null, tr(status === 'failed' ? 'failed' : 'slow')),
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
