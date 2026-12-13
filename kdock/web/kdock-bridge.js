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
    return fetch(API + '/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd: cmd, args: args === undefined ? null : args }),
    })
      .then(function (response) {
        return response.json()
      })
      .then(function (result) {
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
