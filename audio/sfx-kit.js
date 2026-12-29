/* =========================================================================
   sfx-kit.js — sample-based sound layer for the laser-tag games
   -------------------------------------------------------------------------
   Self-contained, no dependencies, no build step. 27 one-shots + 2 loops,
   all synthesised for this project (CC0, see LICENSES.md).

   Why samples instead of the procedural SFX already in 3d/game.html:
   a rifle shot there is 6 audio nodes plus a reverb send built per shot.
   On an A04e that is real main-thread work at 10 rounds a second. Here a
   shot is one BufferSource through one gain.

   Usage (3D game):
     const SFX = SFXKit.wrap(PROC, { base:'./sfx/' });
     SFX.init();                     // call from the start-screen tap
     SFX.gunshot('rifle', pan, dist) // same signature as PROC

   Usage (duel page, no PROC):
     var SFX = SFXKit.wrap(null, { base:'./sfx/', ambient:false });

   Everything degrades: if the files are missing or undecodable the kit hands
   every call back to the procedural module passed as `proc`.
   ========================================================================= */
(function (global) {
  'use strict';

  /* name : { gain, verb, rate }  gain = mix level, verb = send amount,
     rate = random pitch spread (+/- fraction) so repeats never machine-gun. */
  var SET = {
    shot_rifle:    { gain: 1.00, verb: 0.55, rate: 0.030 },
    shot_shotgun:  { gain: 1.00, verb: 0.62, rate: 0.025 },
    shot_pistol:   { gain: 0.78, verb: 0.45, rate: 0.035 },
    shot_sniper:   { gain: 1.05, verb: 0.70, rate: 0.020 },
    hit_confirm:   { gain: 0.50, verb: 0.06, rate: 0.010 },
    hit_head:      { gain: 0.46, verb: 0.06, rate: 0.010 },
    kill_confirm:  { gain: 0.72, verb: 0.16, rate: 0.010 },
    miss_whiff:    { gain: 0.22, verb: 0.04, rate: 0.060 },
    impact_wall:   { gain: 0.30, verb: 0.20, rate: 0.070 },
    impact_flesh:  { gain: 0.34, verb: 0.05, rate: 0.080 },
    damage_taken:  { gain: 0.80, verb: 0.10, rate: 0.030 },
    shell_drop:    { gain: 0.16, verb: 0.10, rate: 0.100 },
    dry_fire:      { gain: 0.40, verb: 0.06, rate: 0.020 },
    reload_out:    { gain: 0.42, verb: 0.14, rate: 0.020 },
    reload_in:     { gain: 0.48, verb: 0.14, rate: 0.020 },
    bolt:          { gain: 0.45, verb: 0.14, rate: 0.020 },
    radio_blip:    { gain: 0.30, verb: 0.05, rate: 0.010 },
    jump:          { gain: 0.30, verb: 0.10, rate: 0.040 },
    land:          { gain: 0.55, verb: 0.12, rate: 0.040 },
    foot_1:        { gain: 0.34, verb: 0.10, rate: 0.070 },
    foot_2:        { gain: 0.34, verb: 0.10, rate: 0.070 },
    foot_3:        { gain: 0.34, verb: 0.10, rate: 0.070 },
    laser_zap:     { gain: 0.65, verb: 0.30, rate: 0.030 },
    amb_loop:      { gain: 0.30, verb: 0.00, rate: 0.000 },
    heartbeat_loop:{ gain: 0.50, verb: 0.00, rate: 0.000 },
    sting_win:     { gain: 0.80, verb: 0.25, rate: 0.000 },
    sting_lose:    { gain: 0.80, verb: 0.25, rate: 0.000 }
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function rnd(a, b) { return a + Math.random() * (b - a); }

  function Kit(opts) {
    opts = opts || {};
    this.base = opts.base || './sfx/';
    this.exts = opts.exts || ['ogg', 'm4a'];
    this.proc = opts.proc || null;
    this.masterVol = opts.master != null ? opts.master : 0.85;
    this.reverbGain = opts.reverb != null ? opts.reverb : 0.60;
    this.maxVoices = opts.maxVoices || 20;
    this.wantAmbient = opts.ambient !== false;
    this.ctx = null; this.master = null; this.muffleF = null; this.verbSend = null;
    this.buffers = {}; this.voices = 0;
    this.total = 0; this.done = 0; this.failed = 0;
    this.degraded = false; this.loading = false;
    this.ambSrc = null; this.ambGain = null; this.ambWanted = this.wantAmbient;
    this.hbSrc = null;
    this.footIdx = 0;
  }

  /* ------------------------------------------------------------ context */
  Kit.prototype.init = function () {
    if (this.degraded) { if (this.proc) this.proc.init(); return; }
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) { this.degrade(); return; }
    var ctx = this.ctx = new AC();

    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 24; comp.ratio.value = 9;
    comp.attack.value = 0.003; comp.release.value = 0.22;
    this.master = ctx.createGain();
    this.master.gain.value = this.masterVol;
    /* one filter in the master path so a hit can muffle the whole world for a
       beat (the ear under the helmet) without touching every voice */
    this.muffleF = ctx.createBiquadFilter();
    this.muffleF.type = 'lowpass';
    this.muffleF.frequency.value = 22000;
    this.master.connect(this.muffleF); this.muffleF.connect(comp);
    comp.connect(ctx.destination);

    /* the yard: same idea as the procedural build's IR — a few steel slapbacks
       then a decaying diffuse tail. Shorter than the original (1.2 s vs 1.6 s)
       because on a phone every convolution sample costs. */
    if (ctx.createConvolver) {
      var sr = ctx.sampleRate, len = (sr * 1.2) | 0;
      var ir = ctx.createBuffer(2, len, sr);
      var echoes = [0.021, 0.037, 0.058, 0.081, 0.112, 0.147];
      for (var ch = 0; ch < 2; ch++) {
        var b = ir.getChannelData(ch);
        for (var i = 0; i < len; i++) {
          var t = i / sr;
          b[i] = (Math.random() * 2 - 1) * Math.pow(1 - t / 1.2, 3.0) * 0.32;
        }
        for (var k = 0; k < echoes.length; k++) {
          var idx = ((echoes[k] + (ch ? 0.004 : 0)) * sr) | 0;
          var a = 0.60 * Math.pow(0.72, k);
          for (var j = 0; j < 200; j++) {
            if (idx + j < len) b[idx + j] += (Math.random() * 2 - 1) * a * (1 - j / 200);
          }
        }
      }
      var conv = ctx.createConvolver(); conv.buffer = ir;
      var hpF = ctx.createBiquadFilter(); hpF.type = 'highpass'; hpF.frequency.value = 180;
      var lpF = ctx.createBiquadFilter(); lpF.type = 'lowpass'; lpF.frequency.value = 4200;
      var wet = ctx.createGain(); wet.gain.value = this.reverbGain;
      this.verbSend = ctx.createGain(); this.verbSend.gain.value = 1;
      this.verbSend.connect(hpF); hpF.connect(lpF); lpF.connect(conv);
      conv.connect(wet); wet.connect(this.master);
    }
    this.load();
  };

  Kit.prototype.degrade = function () {
    if (this.degraded) return;
    this.degraded = true;
    if (this.proc && this.proc.init) { try { this.proc.init(); } catch (e) {} }
  };

  /* ------------------------------------------------------------ loading */
  Kit.prototype.load = function () {
    if (this.loading || !this.ctx) return;
    this.loading = true;
    var names = Object.keys(SET), i = 0, running = 0, self = this, MAX = 4;
    this.total = names.length;
    function pump() {
      while (running < MAX && i < names.length) {
        var n = names[i++]; running++;
        self.fetchOne(n, function () { running--; self.tick(); pump(); });
      }
    }
    pump();
  };

  Kit.prototype.tick = function () {
    this.done++;
    /* most files failed: this build has no audio assets next to it */
    if (this.failed > this.total * 0.7) this.degrade();
    if (this.done >= this.total && !this.ambSrc && this.ambWanted) this.setAmbient(true);
  };

  Kit.prototype.fetchOne = function (name, done) {
    var self = this, i = 0;
    function attempt() {
      if (i >= self.exts.length) { self.failed++; done(); return; }
      var url = self.base + name + '.' + self.exts[i++];
      var p;
      try { p = fetch(url); } catch (e) { self.failed++; done(); return; }
      p.then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.arrayBuffer();
      }).then(function (ab) {
        return new Promise(function (res, rej) {
          self.ctx.decodeAudioData(ab, res, rej);
        });
      }).then(function (buf) {
        self.buffers[name] = buf;
        if (name === 'amb_loop' && self.ambWanted) self.setAmbient(true);
        done();
      })['catch'](attempt);
    }
    attempt();
  };

  Kit.prototype.ready = function () {
    if (this.degraded) return true;
    return this.done >= this.total && !this.failed;
  };

  /* ------------------------------------------------------------ playback */
  Kit.prototype.play = function (name, o) {
    o = o || {};
    if (this.degraded) return false;
    var def = SET[name], buf = this.buffers[name];
    if (!def || !buf || !this.ctx) return false;
    /* two gates: past maxVoices only priority sounds get through, past the
       hard ceiling nothing does - a phone that stops firing buffers is worse
       than one missing a footstep */
    var hardMax = Math.ceil(this.maxVoices * 1.5);
    if (this.voices >= this.maxVoices && !o.priority) return false;
    if (this.voices >= hardMax) return false;
    var ctx = this.ctx, self = this;
    var src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (o.rate || 1) * (1 + rnd(-1, 1) * (def.rate || 0));
    var g = ctx.createGain();
    g.gain.value = def.gain * (o.vol == null ? 1 : o.vol);
    var node = g;
    var dist = o.dist || 0;
    if (dist > 1) {
      /* air eats the top end with range; cheap and it reads as distance */
      var air = ctx.createBiquadFilter();
      air.type = 'lowpass';
      air.frequency.value = Math.max(1100, 20000 * (1 - Math.min(0.85, dist / 55)));
      node.connect(air); node = air;
    }
    if (o.pan != null && ctx.createStereoPanner) {
      var p = ctx.createStereoPanner();
      p.pan.value = clamp(o.pan, -1, 1);
      node.connect(p); node = p;
    }
    node.connect(this.master);
    var send = def.verb * (o.verb == null ? 1 : o.verb);
    if (send > 0 && this.verbSend) {
      var s = ctx.createGain(); s.gain.value = send;
      node.connect(s); s.connect(this.verbSend);
    }
    src.onended = function () {
      self.voices = Math.max(0, self.voices - 1);
      try { g.disconnect(); } catch (e) {}
    };
    this.voices++;
    src.start(ctx.currentTime + (o.delay || 0));
    return true;
  };

  /* ------------------------------------------------------------ loops */
  Kit.prototype.setAmbient = function (on, gain) {
    this.ambWanted = !!on;
    if (this.degraded || !this.ctx) return;
    var buf = this.buffers['amb_loop'];
    if (on) {
      if (!buf || this.ambSrc) return;
      var ctx = this.ctx;
      var src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      var g = ctx.createGain(); g.gain.value = 0.0001;
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, (gain == null ? 1 : gain) * SET.amb_loop.gain),
        ctx.currentTime + 1.8);
      src.connect(g); g.connect(this.master);
      src.start();
      this.ambSrc = src; this.ambGain = g;
    } else if (this.ambSrc) {
      var now = this.ctx.currentTime;
      this.ambGain.gain.cancelScheduledValues(now);
      this.ambGain.gain.setValueAtTime(Math.max(0.0001, this.ambGain.gain.value), now);
      this.ambGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.8);
      var s0 = this.ambSrc;
      setTimeout(function () { try { s0.stop(); } catch (e) {} }, 900);
      this.ambSrc = null; this.ambGain = null;
    }
  };

  Kit.prototype.setHeartbeat = function (on) {
    if (this.degraded || !this.ctx) return;
    if (!on) {
      if (this.hbSrc) {
        try { this.hbSrc.stop(); } catch (e) {}
        this.hbSrc = null;
      }
      return;
    }
    if (this.hbSrc) return;
    var buf = this.buffers['heartbeat_loop'];
    if (!buf) return;
    var src = this.ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    var g = this.ctx.createGain(); g.gain.value = SET.heartbeat_loop.gain;
    src.connect(g); g.connect(this.master); src.start();
    this.hbSrc = src;
  };

  /* ------------------------------------------------------------ the API
     Same method names and signatures as the procedural SFX module, so the
     game code above it does not change. */
  var API = {
    init: Kit.prototype.init,
    ready: Kit.prototype.ready,
    play: function (name, o) { return Kit.prototype.play.call(this, name, o); },

    gunshot: function (kind, pan, dist) {
      if (this.degraded) return this.proc.gunshot(kind, pan, dist);
      dist = dist || 0;
      var far = clamp(1 - dist / 55, 0.12, 1), vol = far * far;
      var name = SET['shot_' + kind] ? 'shot_' + kind : 'shot_rifle';
      return this.play(name, { pan: pan, dist: dist, vol: vol, delay: dist / 340, priority: true });
    },
    radio: function () {
      if (this.degraded) return this.proc.radio();
      return this.play('radio_blip', { priority: true });
    },
    dryFire: function () {
      if (this.degraded) return this.proc.dryFire();
      return this.play('dry_fire', { priority: true });
    },
    magOut: function () {
      if (this.degraded) return this.proc.magOut();
      return this.play('reload_out');
    },
    magIn: function () {
      if (this.degraded) return this.proc.magIn();
      return this.play('reload_in');
    },
    boltClick: function () {
      if (this.degraded) return this.proc.boltClick();
      return this.play('bolt', { rate: 1.15, vol: 0.8 });
    },
    pumpSound: function (back) {
      if (this.degraded) return this.proc.pumpSound(back);
      return this.play('bolt', { rate: back ? 0.92 : 1.06, vol: 0.7, priority: true });
    },
    boltCycle: function (phase) {
      if (this.degraded) return this.proc.boltCycle(phase);
      return this.play('bolt', { rate: phase === 0 ? 1.0 : 1.12, vol: 0.9, priority: true });
    },
    shellDrop: function (pan) {
      if (this.degraded) return this.proc.shellDrop(pan);
      return this.play('shell_drop', { pan: pan });
    },
    footstep: function (vol, pan) {
      if (this.degraded) return this.proc.footstep(vol, pan);
      var n = ['foot_1', 'foot_2', 'foot_3'][this.footIdx++ % 3];
      return this.play(n, { pan: pan, vol: clamp(vol, 0, 1.5) * 1.15, rate: 1 + rnd(-0.05, 0.05) });
    },
    jumpSound: function () {
      if (this.degraded) return this.proc.jumpSound();
      return this.play('jump');
    },
    landSound: function (f) {
      if (this.degraded) return this.proc.landSound(f);
      return this.play('land', { vol: 0.45 + 0.55 * clamp(f, 0, 1), rate: 1 - 0.08 * clamp(f, 0, 1) });
    },
    impactWall: function (pan, dist) {
      if (this.degraded) return this.proc.impactWall(pan, dist);
      var v = clamp(1 - (dist || 0) / 60, 0.15, 1);
      return this.play('impact_wall', { pan: pan, dist: dist, vol: v });
    },
    impactFlesh: function (pan, dist) {
      if (this.degraded) return this.proc.impactFlesh(pan, dist);
      var v = clamp(1 - (dist || 0) / 60, 0.2, 1);
      return this.play('impact_flesh', { pan: pan, dist: dist, vol: v, priority: true });
    },
    hitBeep: function (head) {
      if (this.degraded) return this.proc.hitBeep(head);
      return this.play(head ? 'hit_head' : 'hit_confirm', { priority: true });
    },
    killChime: function () {
      if (this.degraded) return this.proc.killChime();
      return this.play('kill_confirm', { priority: true });
    },
    enemyDeath: function (pan, dist) {
      if (this.degraded) return this.proc.enemyDeath(pan, dist);
      var v = clamp(1 - (dist || 0) / 50, 0.15, 1);
      var a = this.play('impact_flesh', { pan: pan, dist: dist, vol: v * 0.9, rate: 0.72, priority: true });
      var b = this.play('land', { pan: pan, dist: dist, vol: v * 0.7, rate: 0.85, delay: 0.12 });
      return a || b;
    },
    heartbeat: function () {
      if (this.degraded) return this.proc.heartbeat();
      this.setHeartbeat(true);
    },
    damageTaken: function () {
      if (this.degraded) return this.proc.damageTaken();
      return this.play('damage_taken', { priority: true });
    },
    alarm: function (win) {
      if (this.degraded) return this.proc.alarm(win);
      return this.play(win ? 'sting_win' : 'sting_lose', { priority: true });
    },

    /* extras the sample set adds */
    laserZap: function (pan) {
      if (this.degraded) return false;
      return this.play('laser_zap', { pan: pan, priority: true });
    },
    missWhiff: function (pan) {
      if (this.degraded) return false;
      return this.play('miss_whiff', { pan: pan });
    },
    sting: function (win) {
      if (this.degraded) return false;
      return this.play(win ? 'sting_win' : 'sting_lose', { priority: true });
    },
    ambient: function (on, gain) { this.setAmbient(on, gain); },
    /* duck the top end for a beat: damage, explosions, a near miss */
    muffle: function (ms) {
      if (this.degraded || !this.ctx || !this.muffleF) return false;
      var now = this.ctx.currentTime, f = this.muffleF.frequency;
      var total = Math.max(0.10, (ms || 180) / 1000);
      var down = 0.04, tail = Math.min(0.22, total * 0.5);
      var hold = Math.max(0.01, total - down - tail);
      f.cancelScheduledValues(now);
      f.setValueAtTime(22000, now);
      f.exponentialRampToValueAtTime(850, now + down);
      f.setValueAtTime(850, now + down + hold);
      f.exponentialRampToValueAtTime(22000, now + down + hold + tail);
      return true;
    },
    stopHeartbeat: function () { this.setHeartbeat(false); },

    suspend: function () {
      if (this.degraded) return this.proc.suspend();
      if (this.ctx && this.ctx.state === 'running') this.ctx.suspend();
    },
    resume: function () {
      if (this.degraded) return this.proc.resume();
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    }
  };

  function make(proc, opts) {
    opts = opts || {};
    opts.proc = proc || null;
    var k = new Kit(opts);
    var out = {};
    /* every public method runs with `this` bound to the kit, so state the
       methods touch (buffers, voices, ambient) always lives in one place */
    Object.keys(API).forEach(function (m) {
      out[m] = function () { return API[m].apply(k, arguments); };
    });
    out._kit = k;
    return out;
  }

  global.SFXKit = { wrap: make, SET: SET };
})(typeof window !== 'undefined' ? window : this);
