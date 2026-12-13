/**
 * KDock ⇄ DeepSeek Harness bridge.
 *
 * The vendored KDock application is a Tauri 2 web front end. This shim runs
 * before its module scripts and supplies the `__TAURI_INTERNALS__` surface they
 * expect, backed by the Host plugin's `/kdock/api` endpoints:
 *
 *   invoke(cmd, args)            POST /kdock/api/invoke  {cmd, args}
 *   emit / listen / unlisten     local listener table fed by /kdock/api/events
 *   metadata                     one logical `main` window and webview
 *
 * Unsupported desktop-only capabilities reject with a readable message instead
 * of hanging, so the rest of the application keeps working.
 */
;(function kdockBridge() {
  'use strict'
  if (window.__TAURI_INTERNALS__) return

  // Follow the DSH locale & theme for the first launch (before the user picks
  // an explicit preference inside KDock). KDock persists its own switches to
  // `kdock_lang` and `kdock_theme` / `kdock_theme_studio`.
  var searchParams
  var hostTheme = ''
  try {
    searchParams = new URLSearchParams(window.location.search)
    var requestedLanguage = searchParams.get('lang')
    if ((requestedLanguage === 'zh' || requestedLanguage === 'en') && !window.localStorage.getItem('kdock_lang')) {
      window.localStorage.setItem('kdock_lang', requestedLanguage)
    }
    var requestedTheme = searchParams.get('theme')
    if (requestedTheme === 'light' || requestedTheme === 'dark') {
      hostTheme = requestedTheme
      if (!window.localStorage.getItem('kdock_dsh_theme_pinned')) {
        applyEmbeddedTheme(requestedTheme === 'dark', false)
      }
    }
  } catch (_) {}

  function applyEmbeddedTheme(isDark, pin) {
    var mode = isDark ? 'dark' : 'light'
    var preset = isDark ? 'obsidian' : 'porcelain'
    try {
      var raw = window.localStorage.getItem('kdock_theme_studio')
      var studio = raw ? JSON.parse(raw) : {}
      if (!studio || typeof studio !== 'object') studio = {}
      studio.mode = mode
      if (!studio.darkPreset) studio.darkPreset = 'obsidian'
      if (!studio.lightPreset) studio.lightPreset = 'porcelain'
      preset = isDark ? studio.darkPreset : studio.lightPreset
      window.localStorage.setItem('kdock_theme_studio', JSON.stringify(studio))
      window.localStorage.setItem('kdock_theme', mode)
      if (pin) window.localStorage.setItem('kdock_dsh_theme_pinned', '1')
    } catch (_) {}
    var root = document.documentElement
    root.dataset.dshTheme = mode
    root.dataset.theme = mode
    root.dataset.resolvedTheme = mode
    root.dataset.preset = preset
    root.style.colorScheme = mode
    updateThemeButton()
    if (pin && typeof invoke === 'function') {
      invoke('ui_prefs_get', {})
        .then(function (prefs) {
          if (!prefs || typeof prefs !== 'object') return
          prefs.theme = mode
          if (prefs.themeStudio && typeof prefs.themeStudio === 'object') {
            prefs.themeStudio.mode = mode
          }
          return invoke('ui_prefs_set', { prefs: prefs })
        })
        .catch(function () {})
    }
  }

  var API = '/kdock/api'
  var callbacks = new Map()
  var listeners = new Map()
  var nextCallbackId = 1
  var connectionState = 'connecting'
  var stateListeners = new Set()
  var source

  function notifyState(state) {
    connectionState = state
    stateListeners.forEach(function (fn) {
      try {
        fn(state)
      } catch (_) {}
    })
  }

  function dispatch(event, payload) {
    if (event === 'adb://frame' && payload && payload.png && typeof payload.data === 'string') {
      convertAndroidFrame(payload)
        .then(function (frame) {
          deliver(event, frame)
        })
        .catch(function () {
          deliver(event, payload)
        })
      return
    }
    deliver(event, payload)
  }

  // Mirror frames arrive as PNG screenshots; the KDock device page renders
  // JPEG data URLs, so transcode one frame at a time in the page.
  function convertAndroidFrame(payload) {
    return fetch('data:image/png;base64,' + payload.data)
      .then(function (response) {
        return response.blob()
      })
      .then(function (blob) {
        return createImageBitmap(blob)
      })
      .then(function (bitmap) {
        var scale = Math.min(1, Math.max(0.1, Number(payload.scale) || 1))
        var width = Math.max(1, Math.round(bitmap.width * scale))
        var height = Math.max(1, Math.round(bitmap.height * scale))
        var canvas = new OffscreenCanvas(width, height)
        var context = canvas.getContext('2d')
        context.drawImage(bitmap, 0, 0, width, height)
        bitmap.close()
        return canvas.convertToBlob({
          type: 'image/jpeg',
          quality: Math.min(0.95, Math.max(0.2, (Number(payload.quality) || 70) / 100)),
        })
      })
      .then(function (jpeg) {
        return jpeg.arrayBuffer().then(function (buffer) {
          var bytes = new Uint8Array(buffer)
          var binary = ''
          var chunk = 0x8000
          for (var index = 0; index < bytes.length; index += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk))
          }
          return {
            session: payload.session,
            w: payload.w,
            h: payload.h,
            srcW: payload.srcW,
            srcH: payload.srcH,
            bytes: bytes.length,
            data: btoa(binary),
          }
        })
      })
  }

  function deliver(event, payload) {
    var ids = listeners.get(event)
    if (!ids || ids.size === 0) return
    Array.from(ids).forEach(function (id) {
      var handler = callbacks.get(id)
      if (!handler) return
      try {
        handler({ event: event, id: id, payload: payload })
      } catch (error) {
        console.error('[KDock] event handler failed for ' + event, error)
      }
    })
  }

  function connectEvents() {
    if (typeof EventSource === 'undefined') return
    try {
      source = new EventSource(API + '/events')
    } catch (_) {
      notifyState('unavailable')
      return
    }
    source.onopen = function () {
      notifyState('online')
    }
    source.onmessage = function (message) {
      var frame
      try {
        frame = JSON.parse(message.data)
      } catch (_) {
        return
      }
      if (!frame || typeof frame.event !== 'string') return
      dispatch(frame.event, frame.payload)
    }
    source.onerror = function () {
      notifyState('connecting')
    }
  }

  function transformCallback(callback, once) {
    var id = nextCallbackId++
    callbacks.set(id, function (payload) {
      try {
        callback(payload)
      } finally {
        if (once) callbacks.delete(id)
      }
    })
    window['_' + id] = callbacks.get(id)
    return id
  }

  function invoke(cmd, args) {
    if (cmd === 'plugin:event|listen') {
      var event = args && args.event
      var handler = args && args.handler
      if (typeof event !== 'string' || typeof handler !== 'number') {
        return Promise.reject('invalid event listen request')
      }
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
      return Promise.resolve(handler)
    }
    if (cmd === 'plugin:event|unlisten') {
      var target = args && args.event
      var eventId = args && args.eventId
      if (typeof target === 'string' && typeof eventId === 'number') {
        var set = listeners.get(target)
        if (set) set.delete(eventId)
        callbacks.delete(eventId)
        delete window['_' + eventId]
      }
      return Promise.resolve(null)
    }
    if (cmd === 'plugin:event|emit') {
      dispatch(args && args.event, args && args.payload)
      return Promise.resolve(null)
    }
    if (cmd === 'plugin:event|emit_to') {
      dispatch(args && args.event, args && args.payload)
      return Promise.resolve(null)
    }
    if (cmd.indexOf('kb_') === 0) {
      try {
        return Promise.resolve(browserCommand(cmd, args || {}))
      } catch (error) {
        return Promise.reject(error && error.message ? error.message : String(error))
      }
    }
    return fetch(API + '/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd: cmd, args: args === undefined ? null : args }),
    })
      .then(function (response) {
        return response.text().then(function (text) {
          var parsed
          try {
            parsed = text ? JSON.parse(text) : null
          } catch (_) {
            throw new Error('KDock bridge returned HTTP ' + response.status)
          }
          if (!response.ok && (!parsed || typeof parsed.error !== 'string')) {
            throw new Error('KDock bridge returned HTTP ' + response.status)
          }
          return parsed
        })
      })
      .then(function (result) {
        if (result && result.ok && cmd === 'env_scan' && result.value) {
          // DSH does not bundle installers: stop the desktop startup check from
          // demanding "required" tools (its bundled Python already covers the
          // analyzer need) while keeping the install buttons visible.
          for (var i = 0; i < (result.value.items || []).length; i += 1) {
            result.value.items[i].required = false
          }
          result.value.missingRequired = []
        }
        if (result && result.ok && cmd === 'ui_prefs_get' && result.value && typeof result.value === 'object') {
          try {
            if (hostTheme && !window.localStorage.getItem('kdock_dsh_theme_pinned')) {
              result.value.theme = hostTheme
              if (result.value.themeStudio && typeof result.value.themeStudio === 'object') {
                result.value.themeStudio.mode = hostTheme
              }
            }
          } catch (_) {}
        }
        if (result && result.ok) return result.value
        throw (result && result.error) || 'KDock bridge request failed'
      })
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: function (event, eventId) {
      var set = listeners.get(event)
      if (set) set.delete(eventId)
      callbacks.delete(eventId)
      delete window['_' + eventId]
    },
  }

  // ---------------------------------------------------------------- browser page
  // The KDock Browser page expects a native WebView2 child window positioned
  // over a DOM placeholder. Inside DSH that becomes a same-document <iframe>
  // layer: navigation, page tabs and same-origin DOM reads are real; reading a
  // cross-origin page is refused by the browser, exactly as it should be.
  var browser = {
    pages: {},
    order: [],
    sequence: 0,
    active: '',
    layer: null,
  }

  function browserLayer() {
    if (browser.layer && browser.layer.isConnected) return browser.layer
    var layer = document.createElement('div')
    layer.id = 'kdock-dsh-browser-layer'
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;'
    document.body.appendChild(layer)
    browser.layer = layer
    return layer
  }

  function normalizeBrowserUrl(input) {
    var raw = String(input || '').trim()
    if (!raw) throw new Error('网址是空的')
    if (raw === 'about:blank') return raw
    var url
    try {
      url = new URL(raw)
    } catch (_) {
      try {
        url = new URL('https://' + raw)
      } catch (_) {
        throw new Error('网址不合法: ' + raw)
      }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只接受 http/https 地址')
    return url.href
  }

  function pageOf(kind) {
    var page = browser.pages[String(kind || '')]
    if (!page) throw new Error('浏览器页不存在: ' + kind)
    return page
  }

  function pageInfo(page) {
    var url = page.url
    var title = page.title
    try {
      if (page.frame && page.frame.contentWindow) {
        var href = page.frame.contentWindow.location.href
        if (href && href !== 'about:blank') url = href
        title = page.frame.contentDocument ? page.frame.contentDocument.title || title : title
      }
    } catch (_) {
      /* cross-origin */
    }
    page.url = url
    page.title = title
    return {
      id: page.kind,
      url: url,
      title: title,
      icon: '',
      loading: !!page.loading,
      active: browser.active === page.kind,
    }
  }

  function emitBrowser(event, payload) {
    dispatch(event, payload)
  }

  function ensureFrame(page) {
    if (page.frame && page.frame.isConnected) return page.frame
    var frame = document.createElement('iframe')
    frame.id = 'kdock-dsh-browser-' + page.kind
    frame.setAttribute('title', 'KDock browser ' + page.kind)
    frame.setAttribute(
      'sandbox',
      'allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads',
    )
    frame.style.cssText =
      'position:absolute;border:0;background:#fff;pointer-events:auto;display:none;box-shadow:0 0 0 1px rgba(0,0,0,.15);'
    frame.addEventListener('load', function () {
      page.loading = false
      try {
        page.title = frame.contentDocument ? frame.contentDocument.title || page.title : page.title
        var href = frame.contentWindow.location.href
        if (href && href !== 'about:blank') page.url = href
      } catch (_) {
        /* cross-origin */
      }
      emitBrowser('kb://page', pageInfo(page))
    })
    if (page.url && page.url !== 'about:blank') {
      page.loading = true
      frame.src = page.url
    }
    browserLayer().appendChild(frame)
    page.frame = frame
    return frame
  }

  function applyBounds(page, x, y, w, h) {
    var frame = ensureFrame(page)
    var left = Number.isFinite(Number(x)) ? Number(x) : 0
    var top = Number.isFinite(Number(y)) ? Number(y) : 0
    var width = Math.max(1, Number(w) || 1)
    var height = Math.max(1, Number(h) || 1)
    frame.style.left = left + 'px'
    frame.style.top = top + 'px'
    frame.style.width = width + 'px'
    frame.style.height = height + 'px'
    page.bounds = { x: left, y: top, w: width, h: height }
  }

  function navigatePage(page, url) {
    var target = normalizeBrowserUrl(url)
    if (target !== 'about:blank') {
      page.history = page.history.slice(0, page.index + 1)
      page.history.push(target)
      page.index = page.history.length - 1
    }
    page.url = target
    page.title = ''
    page.loading = true
    var frame = ensureFrame(page)
    frame.src = target
    emitBrowser('kb://page', pageInfo(page))
    return null
  }

  function createPage(kind, url) {
    var page = {
      kind: kind,
      url: url || 'about:blank',
      title: '',
      history: url && url !== 'about:blank' ? [url] : [],
      index: url && url !== 'about:blank' ? 0 : -1,
      loading: false,
      frame: null,
      bounds: { x: 0, y: 0, w: 1, h: 1 },
    }
    browser.pages[kind] = page
    browser.order.push(kind)
    return page
  }

  function documentOf(page) {
    var frame = ensureFrame(page)
    var doc = null
    try {
      doc = frame.contentDocument
    } catch (_) {
      doc = null
    }
    if (!doc) throw new Error('这是跨域页面，浏览器不允许读取它的 DOM')
    return doc
  }

  function browserCommand(cmd, args) {
    switch (cmd) {
      case 'kb_show': {
        var kind = String(args.kind || 'main')
        var page = browser.pages[kind]
        var normalized = normalizeBrowserUrl(args.url)
        if (!page) page = createPage(kind, normalized)
        else if (args.url && normalizeBrowserUrl(args.url) !== page.url) navigatePage(page, args.url)
        applyBounds(page, args.x, args.y, args.w, args.h)
        ensureFrame(page).style.display = 'block'
        browser.active = kind
        emitBrowser('kb://active', kind)
        emitBrowser('kb://page', pageInfo(page))
        return null
      }
      case 'kb_bounds': {
        var bounded = pageOf(args.kind)
        applyBounds(bounded, args.x, args.y, args.w, args.h)
        return null
      }
      case 'kb_hide': {
        var hidden = pageOf(args.kind)
        if (hidden.frame) hidden.frame.style.display = 'none'
        return null
      }
      case 'kb_hide_all':
        Object.keys(browser.pages).forEach(function (key) {
          var item = browser.pages[key]
          if (item.frame) item.frame.style.display = 'none'
        })
        return null
      case 'kb_reload': {
        var reload = pageOf(args.kind)
        if (!reload.frame) return null
        reload.loading = true
        reload.frame.src = reload.url
        return null
      }
      case 'kb_url':
      case 'kb_current_url': {
        var current = browser.pages[String(args.kind || '')]
        return current ? pageInfo(current).url : null
      }
      case 'kb_open':
      case 'kb_navigate': {
        var target = browser.pages[String(args.kind || 'main')] || createPage(String(args.kind || 'main'))
        return navigatePage(target, args.url)
      }
      case 'kb_back': {
        var back = pageOf(args.kind)
        if (back.index <= 0) return null
        back.index -= 1
        back.url = back.history[back.index]
        back.loading = true
        ensureFrame(back).src = back.url
        emitBrowser('kb://page', pageInfo(back))
        return null
      }
      case 'kb_pages':
        return browser.order
          .map(function (key) {
            return browser.pages[key] ? pageInfo(browser.pages[key]) : null
          })
          .filter(Boolean)
      case 'kb_page_new': {
        var newKind = 'p' + ++browser.sequence
        createPage(newKind)
        browser.active = newKind
        emitBrowser('kb://active', newKind)
        emitBrowser('kb://page', pageInfo(browser.pages[newKind]))
        return newKind
      }
      case 'kb_page_activate': {
        var activated = String(args.kind || args.page || pageOf(args.id || '').kind)
        pageOf(activated)
        browser.active = activated
        emitBrowser('kb://active', activated)
        return null
      }
      case 'kb_page_close': {
        var closing = String(args.kind || args.page || args.id || '')
        var closingPage = browser.pages[closing]
        if (!closingPage) return null
        if (closingPage.frame) closingPage.frame.remove()
        delete browser.pages[closing]
        browser.order = browser.order.filter(function (key) {
          return key !== closing
        })
        if (browser.active === closing) browser.active = browser.order[browser.order.length - 1] || ''
        emitBrowser('kb://active', browser.active)
        return null
      }
      case 'kb_source': {
        var sourced = pageOf(args.kind)
        var sourceDoc = documentOf(sourced)
        return sourceDoc.documentElement ? sourceDoc.documentElement.outerHTML : ''
      }
      case 'kb_read_dom': {
        var read = pageOf(args.kind)
        var doc = documentOf(read)
        return JSON.stringify({
          url: read.url,
          title: doc.title || '',
          text: ((doc.body && doc.body.innerText) || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1_200_000),
          html: doc.documentElement ? doc.documentElement.outerHTML.slice(0, 800_000) : '',
        })
      }
      case 'kb_click': {
        var clickPage = pageOf(args.kind)
        var clickDoc = documentOf(clickPage)
        var candidates = Array.from(clickDoc.querySelectorAll(String(args.selector || 'button, a')))
        var wanted = String(args.text || '').trim()
        var match = wanted ? candidates.find(function (node) { return (node.textContent || '').includes(wanted) }) : candidates[0]
        if (!match) throw new Error('没有找到可点击的元素: ' + args.selector)
        match.click()
        return 'clicked'
      }
      case 'kb_fill': {
        var fillPage = pageOf(args.kind)
        var fillDoc = documentOf(fillPage)
        var input = fillDoc.querySelector(String(args.selector || 'input, textarea'))
        if (!input) throw new Error('没有找到输入框: ' + args.selector)
        input.focus()
        input.value = String(args.value || '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return 'filled'
      }
      case 'kb_snapshot': {
        var snapshotPage = pageOf(args.kind)
        var snapshotDoc = documentOf(snapshotPage)
        var limit = Math.min(60_000, Math.max(500, Number(args.max_chars) || 6000))
        var rows = []
        Array.from(snapshotDoc.querySelectorAll('a,button,input,textarea,select,[role="button"]')).some(function (node) {
          var rect = node.getBoundingClientRect()
          var style = snapshotDoc.defaultView.getComputedStyle(node)
          if (rect.width < 2 || rect.height < 2 || style.display === 'none' || style.visibility === 'hidden') return false
          var label =
            node.getAttribute('aria-label') ||
            node.getAttribute('placeholder') ||
            node.getAttribute('title') ||
            (node.textContent || '').replace(/\s+/g, ' ').trim() ||
            node.tagName
          rows.push(node.tagName.toLowerCase() + ': ' + label.slice(0, 120))
          return rows.join('\n').length >= limit
        })
        return rows.join('\n').slice(0, limit)
      }
      case 'kb_wait_for': {
        var waitPage = pageOf(args.kind)
        var timeout = Math.min(30_000, Math.max(500, Number(args.timeout_ms) || 8000))
        var started = Date.now()
        return new Promise(function (resolve, reject) {
          ;(function poll() {
            try {
              var found = documentOf(waitPage).querySelector(String(args.selector || ''))
              if (found) return resolve('found')
            } catch (error) {
              return reject(error.message)
            }
            if (Date.now() - started >= timeout) return reject('等待元素超时: ' + args.selector)
            setTimeout(poll, 120)
          })()
        })
      }
      case 'kb_assert': {
        var assertPage = pageOf(args.kind)
        var asserted = documentOf(assertPage).querySelector(String(args.selector || ''))
        if (!asserted) throw new Error('断言失败：找不到 ' + args.selector)
        return 'ok'
      }
      case 'kb_network':
        return []
      default:
        throw new Error('未知浏览器命令: ' + cmd)
    }
  }

  window.__TAURI_INTERNALS__ = {
    invoke: invoke,
    transformCallback: transformCallback,
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' },
      windows: [{ label: 'main' }],
      webviews: [{ label: 'main', windowLabel: 'main' }],
    },
    convertFileSrc: function (path) {
      return path
    },
    plugins: {},
  }

  window.__KDOCK_DSH__ = {
    state: function () {
      return connectionState
    },
    onState: function (fn) {
      stateListeners.add(fn)
      return function () {
        stateListeners.delete(fn)
      }
    },
    api: API,
    host: true,
  }

  connectEvents()

  // A light host handshake so the panel can show bridge health without
  // blocking the application boot.
  invoke('dsh_ping', {}).catch(function () {})

  window.addEventListener('message', function (message) {
    var data = message.data
    if (!data || data.__kdockDsh !== true) return
    if (data.type === 'theme') {
      hostTheme = data.dark ? 'dark' : 'light'
      if (!window.localStorage.getItem('kdock_dsh_theme_pinned')) {
        applyEmbeddedTheme(!!data.dark, false)
      }
      dispatch('dsh://theme', { dark: !!data.dark })
    }
    if (data.type === 'panel-visibility') {
      dispatch('dsh://panel-visibility', { visible: !!data.visible })
    }
  })

  // ---------------------------------------------------------------- embedded UI enhancements
  var SUN_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
  var MOON_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>'

  function isZh() {
    var lang = document.documentElement.dataset.lang || window.localStorage.getItem('kdock_lang') || 'zh'
    return String(lang).toLowerCase().indexOf('zh') === 0
  }

  function currentIsLight() {
    var root = document.documentElement
    if (root.dataset.resolvedTheme) return root.dataset.resolvedTheme === 'light'
    if (root.dataset.theme === 'light') return true
    if (root.dataset.theme === 'dark') return false
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
  }

  function updateThemeButton() {
    var btn = document.getElementById('kdock-dsh-theme-btn')
    if (!btn) return
    var light = currentIsLight()
    btn.innerHTML = light ? MOON_SVG : SUN_SVG
    var label = light
      ? isZh()
        ? '切换到暗色主题'
        : 'Switch to dark theme'
      : isZh()
        ? '切换到亮色主题'
        : 'Switch to light theme'
    btn.title = label
    btn.setAttribute('aria-label', label)
  }

  function updateBridgePill(state) {
    var pill = document.getElementById('kdock-dsh-pill')
    if (!pill) return
    pill.setAttribute('data-state', state)
    var text = pill.querySelector('.kdock-dsh-pill-txt')
    if (text) {
      if (state === 'online') text.textContent = 'DSH'
      else if (state === 'connecting') text.textContent = isZh() ? 'DSH 重连中' : 'DSH reconnecting'
      else text.textContent = isZh() ? 'DSH 离线' : 'DSH offline'
    }
    pill.title =
      state === 'online'
        ? isZh()
          ? 'DSH 桥接在线 · 13 个 Agent 工具就绪'
          : 'DSH bridge online · 13 Agent tools ready'
        : isZh()
          ? 'DSH 桥接连接状态：' + state
          : 'DSH bridge status: ' + state
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text)
    } catch (_) {}
    try {
      var area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      area.remove()
      return Promise.resolve()
    } catch (_) {
      return Promise.reject()
    }
  }

  function refreshLocalIp() {
    invoke('net_info')
      .then(function (info) {
        var ip = info && info.primaryIpv4
        if (!ip) return
        var right = document.querySelector('#titlebar .tb-right')
        if (!right) return
        var chip = document.getElementById('kdock-dsh-ip')
        if (!chip) {
          chip = document.createElement('span')
          chip.id = 'kdock-dsh-ip'
          chip.className = 'kdock-dsh-pill kdock-dsh-ip'
          chip.setAttribute('role', 'button')
          chip.tabIndex = 0
          var anchor =
            document.getElementById('ip-location-chip') ||
            document.getElementById('kdock-dsh-diag-btn') ||
            document.getElementById('kdock-dsh-theme-btn') ||
            document.getElementById('tb-settings')
          right.insertBefore(chip, anchor || null)
          chip.addEventListener('click', function () {
            copyText(chip.getAttribute('data-ip') || '').then(function () {
              chip.setAttribute('data-copied', '1')
              setTimeout(function () {
                chip.removeAttribute('data-copied')
              }, 1200)
            }).catch(function () {})
          })
          chip.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' || event.key === ' ') chip.click()
          })
        }
        var lines = []
        ;(info.ipv4 || []).forEach(function (row) {
          lines.push(row.interface + ': ' + row.address)
        })
        if (info.gateways && info.gateways.length) lines.push((isZh() ? '网关: ' : 'Gateway: ') + info.gateways.join(', '))
        if (info.dns && info.dns.length) lines.push((isZh() ? 'DNS: ' : 'DNS: ') + info.dns.join(', '))
        chip.textContent = (isZh() ? '本机 ' : 'Local ') + ip
        chip.setAttribute('data-ip', ip)
        chip.title = (isZh() ? '本机地址（点击复制）' : 'Local addresses (click to copy)') + '\n' + lines.join('\n')
        chip.hidden = false
      })
      .catch(function () {
        /* no network information; leave the chip out */
      })
  }

  var DIAG_STATE_LABELS = {
    ready: ['可用', 'ready'],
    'tool-only': ['工具已装，未发现设备', 'tool-only'],
    'no-device': ['未发现设备', 'no-device'],
    'missing-tool': ['缺少工具', 'missing-tool'],
    'needs-driver': ['缺少驱动', 'needs-driver'],
    'needs-admin': ['需要管理员', 'needs-admin'],
    blocked: ['被拦截', 'blocked'],
    'may-block': ['防火墙可能拦截', 'may-block'],
  }

  function diagStateLabel(state) {
    var pair = DIAG_STATE_LABELS[state] || [state, 'unknown']
    return isZh() ? pair[0] : state
  }

  function closeDiagnostics() {
    var old = document.getElementById('kdock-dsh-diag')
    if (old) old.remove()
  }

  function diagSection(card, title) {
    var section = document.createElement('section')
    section.className = 'kdock-dsh-modal-section'
    var heading = document.createElement('h4')
    heading.textContent = title
    section.appendChild(heading)
    card.appendChild(section)
    return section
  }

  function diagRow(parent, key, value) {
    var row = document.createElement('div')
    row.className = 'kdock-dsh-modal-row'
    var k = document.createElement('span')
    k.className = 'kdock-dsh-modal-key'
    k.textContent = key
    var v = document.createElement('span')
    v.className = 'kdock-dsh-modal-val'
    v.textContent = value
    row.appendChild(k)
    row.appendChild(v)
    parent.appendChild(row)
  }

  function openDiagnostics() {
    if (document.getElementById('kdock-dsh-diag')) return
    var overlay = document.createElement('div')
    overlay.id = 'kdock-dsh-diag'
    overlay.className = 'kdock-dsh-modal'
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) closeDiagnostics()
    })
    var card = document.createElement('div')
    card.className = 'kdock-dsh-modal-card'
    var head = document.createElement('div')
    head.className = 'kdock-dsh-modal-head'
    var titleEl = document.createElement('strong')
    titleEl.textContent = isZh() ? '系统与权限诊断' : 'System & privilege diagnostics'
    var close = document.createElement('button')
    close.type = 'button'
    close.className = 'kdock-dsh-modal-close'
    close.setAttribute('aria-label', isZh() ? '关闭' : 'Close')
    close.textContent = '×'
    close.addEventListener('click', closeDiagnostics)
    head.appendChild(titleEl)
    head.appendChild(close)
    card.appendChild(head)
    var body = document.createElement('div')
    body.className = 'kdock-dsh-modal-body'
    body.textContent = isZh() ? '正在检查权限、驱动与网络…' : 'Checking privileges, drivers and network…'
    card.appendChild(body)
    overlay.appendChild(card)
    document.body.appendChild(overlay)
    var onKey = function (event) {
      if (event.key === 'Escape') {
        closeDiagnostics()
        document.removeEventListener('keydown', onKey)
      }
    }
    document.addEventListener('keydown', onKey)

    invoke('system_diagnose')
      .then(function (data) {
        body.textContent = ''
        var summary = diagSection(card, isZh() ? '权限与网络' : 'Privileges & network')
        diagRow(summary, isZh() ? '运行权限' : 'Privilege', data.elevated ? (isZh() ? '管理员' : 'Administrator') : isZh() ? '标准用户' : 'Standard user')
        diagRow(summary, isZh() ? '本机 IPv4' : 'Local IPv4', data.network?.primaryIpv4 || (isZh() ? '未获取' : 'n/a'))
        diagRow(
          summary,
          isZh() ? '默认网关' : 'Gateway',
          (data.network?.gateways || []).join(', ') || (isZh() ? '未获取' : 'n/a'),
        )
        diagRow(summary, isZh() ? '串口数量' : 'Serial ports', String((data.serialPorts || []).length))

        var caps = diagSection(card, isZh() ? '功能可用性' : 'Capabilities')
        ;(data.capabilities || []).forEach(function (cap) {
          var row = document.createElement('div')
          row.className = 'kdock-dsh-cap'
          row.setAttribute('data-state', cap.state || 'unknown')
          var name = document.createElement('div')
          name.className = 'kdock-dsh-cap-name'
          name.textContent = cap.name
          var badge = document.createElement('span')
          badge.className = 'kdock-dsh-cap-badge'
          badge.textContent =
            diagStateLabel(cap.state) +
            (cap.needsAdmin && cap.state !== 'needs-admin' ? (isZh() ? ' · 需管理员' : ' · admin') : '')
          name.appendChild(badge)
          var detail = document.createElement('div')
          detail.className = 'kdock-dsh-cap-detail'
          detail.textContent = cap.detail || ''
          row.appendChild(name)
          row.appendChild(detail)
          caps.appendChild(row)
        })

        var drivers = diagSection(card, isZh() ? '驱动服务' : 'Driver services')
        if (!(data.services || []).length) {
          diagRow(drivers, '—', isZh() ? '没有相关驱动服务' : 'No related driver services')
        } else {
          ;(data.services || []).forEach(function (service) {
            diagRow(drivers, service.name, service.status + ' / ' + service.startType)
          })
        }

        var devices = diagSection(card, isZh() ? 'USB 设备' : 'USB devices')
        if (!(data.usbDevices || []).length) {
          diagRow(devices, '—', isZh() ? '未发现调试探针或串口设备' : 'No probes or serial devices found')
        } else {
          ;(data.usbDevices || []).forEach(function (device) {
            diagRow(
              devices,
              device.name || device.kind,
              (device.vendor || device.vid || '') + (device.pid ? ' · ' + device.vid + ':' + device.pid : '') + ' · ' + device.status,
            )
          })
        }

        var notes = diagSection(card, isZh() ? '注意' : 'Notes')
        var list = document.createElement('ul')
        list.className = 'kdock-dsh-modal-list'
        var items = [].concat(data.warnings || [], data.notes || [])
        if (!items.length) items.push(isZh() ? '未发现需要处理的问题。' : 'No issues found.')
        items.forEach(function (text) {
          var li = document.createElement('li')
          li.textContent = text
          list.appendChild(li)
        })
        notes.appendChild(list)

        var actions = document.createElement('div')
        actions.className = 'kdock-dsh-modal-actions'
        var copy = document.createElement('button')
        copy.type = 'button'
        copy.className = 'kdock-dsh-btn'
        copy.textContent = isZh() ? '复制完整 JSON' : 'Copy full JSON'
        copy.addEventListener('click', function () {
          copyText(JSON.stringify(data, null, 2)).then(function () {
            copy.textContent = isZh() ? '已复制' : 'Copied'
          }).catch(function () {})
        })
        var close2 = document.createElement('button')
        close2.type = 'button'
        close2.className = 'kdock-dsh-btn primary'
        close2.textContent = isZh() ? '关闭' : 'Close'
        close2.addEventListener('click', closeDiagnostics)
        actions.appendChild(copy)
        actions.appendChild(close2)
        card.appendChild(actions)
      })
      .catch(function (error) {
        body.textContent = (isZh() ? '诊断失败：' : 'Diagnostics failed: ') + String(error && error.message ? error.message : error)
      })
  }

  function pruneDesktopMenuChrome() {
    var roots = document.querySelectorAll('#tb-menu .tb-menu-root')
    roots.forEach(function (root) {
      var btn = root.querySelector('.tb-menu-btn')
      if (!btn) return
      var label = (btn.textContent || '').trim()
      if (label === '窗口' || label === 'Window') {
        root.setAttribute('data-dsh-hidden', '1')
      }
    })
  }

  function mountEmbeddedChrome() {
    var right = document.querySelector('#titlebar .tb-right')
    if (right && !document.getElementById('kdock-dsh-pill')) {
      var pill = document.createElement('span')
      pill.id = 'kdock-dsh-pill'
      pill.className = 'kdock-dsh-pill'
      pill.setAttribute('data-state', connectionState)
      pill.innerHTML = '<span class="kdock-dsh-dot" aria-hidden="true"></span><span class="kdock-dsh-pill-txt">DSH</span>'
      var anchor = document.getElementById('tb-params') || document.getElementById('tb-settings')
      right.insertBefore(pill, anchor || null)
      updateBridgePill(connectionState)
      stateListeners.add(updateBridgePill)
    }

    if (right && !document.getElementById('kdock-dsh-theme-btn')) {
      var btn = document.createElement('button')
      btn.id = 'kdock-dsh-theme-btn'
      btn.type = 'button'
      btn.className = 'kdock-dsh-theme-btn'
      btn.addEventListener('click', function () {
        applyEmbeddedTheme(currentIsLight(), true)
      })
      var settingsBtn = document.getElementById('tb-settings')
      right.insertBefore(btn, settingsBtn || null)
      updateThemeButton()
    }

    if (right && !document.getElementById('kdock-dsh-diag-btn')) {
      var diagBtn = document.createElement('button')
      diagBtn.id = 'kdock-dsh-diag-btn'
      diagBtn.type = 'button'
      diagBtn.className = 'kdock-dsh-theme-btn'
      diagBtn.title = isZh() ? '系统与权限诊断' : 'System & privilege diagnostics'
      diagBtn.setAttribute('aria-label', diagBtn.title)
      diagBtn.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.4-2.9 8.3-7 9.5C7.9 19.3 5 15.4 5 11V6l7-3Z"/><path d="m9.5 12 1.8 1.8 3.4-3.6"/></svg>'
      diagBtn.addEventListener('click', openDiagnostics)
      var themeBtn = document.getElementById('kdock-dsh-theme-btn')
      right.insertBefore(diagBtn, themeBtn || document.getElementById('tb-settings') || null)
    }

    refreshLocalIp()
    setInterval(refreshLocalIp, 60_000)
    window.addEventListener('focus', refreshLocalIp)

    var menu = document.getElementById('tb-menu')
    if (menu) {
      pruneDesktopMenuChrome()
      new MutationObserver(pruneDesktopMenuChrome).observe(menu, { childList: true, subtree: true })
    }

    // Filter desktop-only menu items ("退出 KDock" / "Quit KDock") when dropdowns open
    new MutationObserver(function () {
      document.querySelectorAll('.tb-menu-pop .tb-menu-item').forEach(function (item) {
        var text = (item.textContent || '').trim()
        if (text.indexOf('退出 KDock') === 0 || text.indexOf('Quit KDock') === 0) {
          var prev = item.previousElementSibling
          if (prev && prev.classList.contains('tb-menu-sep')) prev.style.display = 'none'
          item.style.display = 'none'
        }
      })
    }).observe(document.body, { childList: true })

    // Keep the theme toggle icon in sync if the user changes theme inside Theme Studio
    new MutationObserver(function () {
      updateThemeButton()
      updateBridgePill(connectionState)
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-resolved-theme', 'data-lang'],
    })

    // If the user switches to the legacy Agent pane via shortcut, show a helpful DSH notice
    var agentPane = document.querySelector('[data-work="agent"]')
    if (agentPane && !document.getElementById('kdock-dsh-agent-notice')) {
      var notice = document.createElement('div')
      notice.id = 'kdock-dsh-agent-notice'
      notice.className = 'kdock-dsh-agent-notice'
      notice.innerHTML = isZh()
        ? '<strong>已由 DSH Agent 接管</strong>KDock 内置 Agent 在插件版中已由左侧 <b>DSH 会话</b> 替代。直接在 DSH 对话中下达调试指令，Agent 可通过 <code>kdock_link</code>、<code>kdock_flash</code>、<code>kdock_gdb</code>、<code>kdock_scope</code>、<code>kdock_runtime_analyze</code> 等 13 个工具直接操作当前工作台。'
        : '<strong>Powered by DSH Agent</strong>KDock’s built-in Agent is replaced by the main <b>DSH conversation</b>. Ask the DSH Agent directly — it drives this live workbench through thirteen <code>kdock_*</code> tools.'
      agentPane.prepend(notice)
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountEmbeddedChrome, { once: true })
  } else {
    mountEmbeddedChrome()
  }
})()
