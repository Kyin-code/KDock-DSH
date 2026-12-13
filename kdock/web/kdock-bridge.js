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

  // Follow the DSH locale for the first launch. KDock's own language switcher
  // persists to `kdock_lang`, so an explicit in-app choice keeps winning.
  try {
    var requestedLanguage = new URLSearchParams(window.location.search).get('lang')
    if ((requestedLanguage === 'zh' || requestedLanguage === 'en') && !window.localStorage.getItem('kdock_lang')) {
      window.localStorage.setItem('kdock_lang', requestedLanguage)
    }
  } catch (_) {}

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
        return response.json()
      })
      .then(function (result) {
        if (result && result.ok && cmd === 'env_scan' && result.value) {
          // DSH does not bundle installers: stop the desktop startup check from
          // demanding "required" tools (its bundled Python already covers the
          // analyzer need) while keeping the install buttons visible.
          for (const item of result.value.items || []) item.required = false
          result.value.missingRequired = []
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
        var activated = String(args.kind || pageOf(args.id || '').kind)
        pageOf(activated)
        browser.active = activated
        emitBrowser('kb://active', activated)
        return null
      }
      case 'kb_page_close': {
        var closing = String(args.kind || '')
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
      document.documentElement.dataset.dshTheme = data.dark ? 'dark' : 'light'
      document.documentElement.style.colorScheme = data.dark ? 'dark' : 'light'
      dispatch('dsh://theme', { dark: !!data.dark })
    }
    if (data.type === 'panel-visibility') {
      dispatch('dsh://panel-visibility', { visible: !!data.visible })
    }
  })
})()
