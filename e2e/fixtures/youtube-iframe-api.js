// A stand-in for YouTube's iframe player API, served to the page in place of
// https://www.youtube.com/iframe_api by e2e/helpers/youtube-player.ts.
//
// It keeps to the documented contract `youtube-video-element` drives
// (developers.google.com/youtube/iframe_api_reference): the player states, a
// clock that runs only while playing, and commands that land a moment after
// they are sent, as the real player's do across its iframe.
(() => {
  const FILM_SEC = 600
  const PROGRESS_MS = 250
  const State = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }

  function Player(iframe, options) {
    const listeners = new Map()
    let state = State.CUED
    let atSec = 0 // the position when the clock last started or stopped
    let sinceMs = 0
    let running = false
    let rate = 1
    let volume = 100
    let muted = false
    let endTimer = null
    let progressTimer = null
    let destroyed = false

    const positionSec = () =>
      Math.min(FILM_SEC, running ? atSec + ((performance.now() - sinceMs) / 1000) * rate : atSec)

    function emit(name, data) {
      for (const listener of listeners.get(name) ?? []) listener({ data, target: api })
    }

    function stopClock() {
      atSec = positionSec()
      running = false
      clearTimeout(endTimer)
      clearInterval(progressTimer)
    }

    function startClock() {
      sinceMs = performance.now()
      running = true
      endTimer = setTimeout(() => enter(State.ENDED), ((FILM_SEC - atSec) / rate) * 1000)
      progressTimer = setInterval(() => emit("onVideoProgress", positionSec()), PROGRESS_MS)
    }

    function enter(next) {
      stopClock()
      state = next
      if (next === State.PLAYING) startClock()
      emit("onStateChange", next)
    }

    /** The real player takes a command across its iframe, so it lands later. */
    function later(command) {
      setTimeout(() => { if (!destroyed) command() }, 0)
    }

    const api = {
      addEventListener(name, listener) {
        listeners.set(name, [...(listeners.get(name) ?? []), listener])
      },
      removeEventListener(name, listener) {
        listeners.set(name, (listeners.get(name) ?? []).filter((each) => each !== listener))
      },
      playVideo() {
        later(() => {
          if (state === State.PLAYING) return
          if (state === State.ENDED) atSec = 0
          enter(State.PLAYING)
        })
      },
      // Paused is where this leaves any player but one that has ended.
      pauseVideo() {
        later(() => { if (state !== State.ENDED && state !== State.PAUSED) enter(State.PAUSED) })
      },
      // A paused player stays paused; from any other state the film plays.
      seekTo(sec) {
        later(() => {
          stopClock()
          atSec = Math.max(0, Math.min(FILM_SEC, Number(sec) || 0))
          if (state === State.PAUSED) emit("onVideoProgress", atSec)
          else enter(State.PLAYING)
        })
      },
      getPlayerState: () => state,
      getCurrentTime: () => positionSec(),
      getDuration: () => FILM_SEC,
      getVideoLoadedFraction: () => 1,
      getPlaybackRate: () => rate,
      setPlaybackRate(next) {
        later(() => {
          const wasRunning = running
          stopClock()
          rate = Number(next) > 0 ? Number(next) : 1
          if (wasRunning) startClock()
          emit("onPlaybackRateChange", rate)
        })
      },
      getVolume: () => volume,
      setVolume(next) {
        later(() => {
          volume = Math.max(0, Math.min(100, Number(next) || 0))
          emit("onVolumeChange", { volume, muted })
        })
      },
      isMuted: () => muted,
      mute() {
        later(() => { muted = true; emit("onVolumeChange", { volume, muted }) })
      },
      unMute() {
        later(() => { muted = false; emit("onVolumeChange", { volume, muted }) })
      },
      getOption: () => [],
      setOption() {},
      getIframe: () => iframe,
      destroy() {
        destroyed = true
        stopClock()
        listeners.clear()
      },
    }

    for (const [name, listener] of Object.entries(options?.events ?? {})) api.addEventListener(name, listener)
    later(() => emit("onReady"))
    return api
  }

  window.YT = { Player, PlayerState: State }
  window.onYouTubeIframeAPIReady?.()
})()
